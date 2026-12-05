#!/usr/bin/env node
// agent-spend v3: measure where Claude Code tokens go. Zero dependencies, Node 18+.
// Privacy: reads message ids/models/usage numbers, timestamps, the isCompactSummary flag, tool names,
// tool_result content LENGTHS, agentType from .meta.json, and structural fields (flag booleans, block type names,
// version/entrypoint/cwd). Never prints or stores message text, tool input or output. v3 scope: spend-v3-scope.mjs.
// Not followed by default: ORCA_DEV_USER_DATA_PATH, and transcripts on the WSL side (the \\wsl$ share of the distro's ~/.claude/projects);
// pass those with --root (repeatable).
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PRICES, priceFor, callCost, stats, parseSince, isActive, sum, ratio, summarize } from './spend-stats.mjs';
import { defaultRoots, discover, dedupeRoots } from './transcript-discovery.mjs';
import { readTranscript } from './transcript-reader.mjs';
import {
  COLD_CAUSES, COLD_MIN_SHARE, COLD_MIN_TOKENS, newMatrix, addMatrix, newCold, addCold, placeCompactions, annotateNeighbours,
  transcriptInsights, workflowRuns, mergeTools, topTools, fixedLoadReport,
} from './spend-insights.mjs';
import { render, renderBrief } from './spend-render.mjs';
import { transcriptV3, v3SessionFields, v3Sections } from './spend-v3-collect.mjs';
import { transcriptMeta, dedupeMeta } from './spend-compaction-meta.mjs';
import { parseMultipliers } from './spend-sensitivity.mjs';

export { DEFAULT_PRICES, defaultRoots, discover, stats, parseSince, render, renderBrief };

export async function analyze({ roots: rawRoots, since = '30d', sessions = [], prices = DEFAULT_PRICES, now = Date.now(), readMultipliers = [] }) {
  const sinceMs = parseSince(since, now);
  const roots = dedupeRoots(rawRoots);
  const { transcripts, missing, used } = discover(roots, sessions);
  const seen = new Set();
  const seenTools = new Set(), seenUses = new Set(), seenCompacts = new Set();
  const unreadable = [];
  const unknownModels = new Set();
  const trs = [];
  for (const t of transcripts) {
    let r;
    try { r = await readTranscript(t.file, sinceMs, seenTools, seenUses, seenCompacts); }
    catch (e) { // one vanished or unreadable file must not abort a long scan; only its name and error code are kept
      unreadable.push({ file: path.basename(t.file), code: typeof e?.code === 'string' && /^[A-Z0-9_]{1,24}$/.test(e.code) ? e.code : 'error' });
      continue;
    }
    const raw = r.calls.sort((a, b) => a.ts - b.ts);
    const placed = placeCompactions(raw, r.compactTs);
    annotateNeighbours(raw);
    const calls = [];
    for (const c of raw) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (c.ts < sinceMs) continue;
      if (!priceFor(c.model, prices)) unknownModels.add(c.model);
      c.keep = true;
      calls.push(c);
    }
    const synth = [];
    for (const s of r.synthetic) {
      if (s.ts < sinceMs) continue;
      if (s.key !== null) { if (seen.has('syn:' + s.key)) continue; seen.add('syn:' + s.key); }
      synth.push(s);
    }
    const ins = transcriptInsights({ raw, calls, placed, prices, tools: r.tools });
    const v3 = transcriptV3({ kind: t.kind, runId: t.runId, raw, calls, placed, synth, so: r.structuredOutput, prices });
    const cmeta = transcriptMeta(raw, r.boundaries);
    trs.push({ ...t, calls, st: stats(calls, r.compactions, prices, synth.length), ins, v3, cmeta });
  }
  dedupeMeta(trs);
  const all = trs.flatMap((t) => t.calls);
  const total = stats(all, sum(trs, (t) => t.st.compactions), prices, sum(trs, (t) => t.st.syntheticLines));
  const shareMap = new Map(); // a Map: model names come from transcripts and may be '__proto__'
  for (const c of all) {
    const e = shareMap.get(c.model) || shareMap.set(c.model, { calls: 0, tokens: 0, cost: 0 }).get(c.model);
    e.calls++; e.tokens += c.context; e.cost += callCost(c, prices);
  }
  for (const e of shareMap.values()) { e.tokenShare = ratio(e.tokens, total.tokensRead); e.costShare = ratio(e.cost, total.weightedCost); }
  const modelShares = Object.fromEntries(shareMap);
  const last24 = all.filter((c) => c.ts >= now - 86400000);
  const hours = new Map();
  for (const c of all) { const h = Math.floor(c.ts / 3600000) * 3600000; hours.set(h, (hours.get(h) || 0) + c.context); }
  let busiest = null;
  for (const [h, tk] of hours) if (!busiest || tk > busiest.tokens) busiest = { start: new Date(h).toISOString(), tokens: tk };

  const workflows = workflowRuns(trs);
  const wfBySession = new Map();
  for (const w of workflows.runs) {
    const k = w.project + '/' + w.sessionId;
    const e = wfBySession.get(k) || wfBySession.set(k, { runs: 0, cost: 0 }).get(k);
    e.runs++; e.cost += w.weightedCost;
  }
  const subInWindow = (t) => isActive(t) || t.ins.tools.size;
  const subsBySession = new Map();
  for (const t of trs) if (t.kind === 'sub' && subInWindow(t)) {
    const k = t.project + '/' + t.sessionId;
    (subsBySession.get(k) || subsBySession.set(k, []).get(k)).push(t);
  }
  const mainSessions = trs.filter((t) => t.kind === 'main' && isActive(t)).map((t) => {
    const k = t.project + '/' + t.sessionId;
    const subs = subsBySession.get(k) || [];
    const subCost = sum(subs, (s) => s.st.weightedCost);
    const wf = wfBySession.get(k) || { runs: 0, cost: 0 };
    return {
      project: t.project, sessionId: t.sessionId, file: path.basename(t.file), ...t.st,
      subagentTranscripts: subs.length, subagentCost: subCost, subagentCostShare: ratio(subCost, subCost + t.st.weightedCost),
      workflowRuns: wf.runs, workflowCost: wf.cost, workflowCostShare: ratio(wf.cost, subCost + t.st.weightedCost),
      compactionTriggers: t.ins.matrix, postCompactionStart: summarize(t.ins.postCompactionStarts), fixedLoad: t.ins.fixedLoad,
      ...v3SessionFields(t),
    };
  }).sort((a, b) => b.weightedCost - a.weightedCost);
  workflows.costShareOfMachine = ratio(workflows.cost, total.weightedCost);

  const types = new Map();
  // Window scope: a subagent type row counts only transcripts with calls, compactions, synthetic lines or tool results in the window.
  for (const t of trs) if (t.kind === 'sub' && subInWindow(t)) (types.get(t.agentType) || types.set(t.agentType, []).get(t.agentType)).push(t);
  const byType = [...types.entries()].map(([type, ts]) => {
    const st = stats(ts.flatMap((t) => t.calls), 0, prices);
    return { agentType: type, transcripts: ts.length, calls: st.calls, tokensRead: st.tokensRead, medianContext: st.medianContext, over200kCostShare: st.over200k.costShare, weightedCost: st.weightedCost, shareOfMachineCost: ratio(st.weightedCost, total.weightedCost), ts };
  }).sort((a, b) => b.weightedCost - a.weightedCost);

  const machineMatrix = newMatrix();
  const coldMain = newCold(), coldMachine = newCold(), mainTools = new Map();
  for (const t of trs) {
    addMatrix(machineMatrix, t.ins.matrix);
    addCold(coldMachine, t.ins.cold);
    if (t.kind === 'main') { addCold(coldMain, t.ins.cold); mergeTools(mainTools, t.ins.tools); }
  }
  // Top 5 agent types by tool output bytes (types with no tool results are left out).
  const toolByType = byType.map((b) => {
    const m = new Map();
    for (const t of b.ts) mergeTools(m, t.ins.tools);
    return { agentType: b.agentType, ...topTools(m, 5) };
  }).filter((x) => x.totalBytes > 0).sort((a, b) => b.totalBytes - a.totalBytes).slice(0, 5);
  const coldByType = byType.map((b) => {
    const c = newCold();
    for (const t of b.ts) addCold(c, t.ins.cold);
    return { agentType: b.agentType, causes: c };
  }).filter((x) => COLD_CAUSES.some((k) => x.causes[k].calls));
  for (const b of byType) delete b.ts;

  const mainCost = sum(trs.filter((t) => t.kind === 'main'), (t) => t.st.weightedCost);
  const subCost = sum(trs.filter((t) => t.kind === 'sub'), (t) => t.st.weightedCost);
  const mainTok = sum(trs.filter((t) => t.kind === 'main'), (t) => t.st.tokensRead);
  const subTok = sum(trs.filter((t) => t.kind === 'sub'), (t) => t.st.tokensRead);
  return {
    label: 'weighted cost is a list-price estimate (relative, not a bill)',
    generated: new Date(now).toISOString(), since: new Date(sinceMs).toISOString(),
    rootsScanned: used, rootsMissing: missing, transcriptsScanned: trs.length,
    unknownModels: [...unknownModels].sort(),
    unreadableTranscripts: unreadable.length, unreadableCodes: Object.fromEntries(unreadableCodes(unreadable)), unreadable,
    machine: { ...total, modelShares, last24h: { calls: last24.length, tokensRead: sum(last24, (c) => c.context), output: sum(last24, (c) => c.output), weightedCost: sum(last24, (c) => callCost(c, prices)) }, busiestHour: busiest },
    mainSessions, byAgentType: byType,
    spendSplit: { main: { cost: mainCost, costShare: ratio(mainCost, mainCost + subCost), tokensRead: mainTok, tokenShare: ratio(mainTok, mainTok + subTok) }, subagents: { cost: subCost, costShare: ratio(subCost, mainCost + subCost), tokensRead: subTok, tokenShare: ratio(subTok, mainTok + subTok) } },
    workflows,
    fixedLoad: fixedLoadReport(trs),
    compactionTriggers: machineMatrix,
    toolOutput: { note: 'length of tool_result content (string length), attributed by tool name', main: topTools(mainTools, 10), byAgentType: toolByType },
    coldRewrites: { rule: `cache-creation >= ${COLD_MIN_SHARE * 100}% of context and >= ${COLD_MIN_TOKENS} tokens`, main: coldMain, machine: coldMachine, byAgentType: coldByType },
    ...v3Sections({ trs, prices, roots, used, workflows, machineCost: total.weightedCost, readMultipliers }),
  };
}

function unreadableCodes(list) {
  const m = new Map();
  for (const u of list) m.set(u.code, (m.get(u.code) || 0) + 1);
  return m;
}

function parseArgs(argv) {
  const a = { roots: [], sessions: [], since: '30d', json: null, prices: null, brief: false, readMultipliers: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error('missing value for ' + k); return argv[++i]; };
    if (k === '--root') a.roots.push(v());
    else if (k === '--since') a.since = v();
    else if (k === '--session') a.sessions.push(v());
    else if (k === '--json') a.json = v();
    else if (k === '--prices') a.prices = v();
    else if (k === '--brief') a.brief = true;
    else if (k === '--read-multipliers') a.readMultipliers = parseMultipliers(v());
    else throw new Error('unknown flag: ' + k);
  }
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const prices = a.prices ? JSON.parse(fs.readFileSync(a.prices, 'utf8')) : DEFAULT_PRICES;
  const roots = a.roots.length ? a.roots : defaultRoots();
  const r = await analyze({ roots, since: a.since, sessions: a.sessions, prices, readMultipliers: a.readMultipliers });
  if (a.json) fs.writeFileSync(a.json, JSON.stringify(r, null, 2));
  console.log(a.brief ? renderBrief(r) : render(r));
}

const entry = path.basename(process.argv[1] || '');
if (entry.startsWith('agent-spend') && !entry.endsWith('.test.mjs')) {
  main().catch((e) => { console.error('agent-spend: ' + e.message); process.exit(1); });
}

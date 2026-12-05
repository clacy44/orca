#!/usr/bin/env node
// agent-spend: measure where Claude Code tokens go. Zero dependencies, Node 18+.
// Privacy: parses only message.id, message.model, message.usage.*, timestamp,
// the isCompactSummary flag, and agentType from .meta.json. Never stores message text.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

export const DEFAULT_PRICES = {
  fable: { input: 8, output: 40, cacheRead: 0.025 },
  opus: { input: 4, output: 20, cacheRead: 0.05 },
  sonnet: { input: 2, output: 10, cacheRead: 0.05 },
  haiku: { input: 1, output: 5, cacheRead: 0.1 },
};
const MIN = 60000;

function listDir(d) {
  try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return null; }
}

export function defaultRoots(home = os.homedir(), platform = process.platform, env = process.env) {
  const roots = [path.join(home, '.claude', 'projects')];
  let lanes;
  if (platform === 'win32') lanes = path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'orca', 'claude-lanes');
  else if (platform === 'darwin') lanes = path.join(home, 'Library', 'Application Support', 'orca', 'claude-lanes');
  else lanes = path.join(home, '.config', 'orca', 'claude-lanes');
  const ents = listDir(lanes);
  if (ents) { for (const e of ents) if (e.isDirectory()) roots.push(path.join(lanes, e.name, 'projects')); }
  else roots.push(path.join(lanes, '*', 'projects'));
  return roots;
}

function walkSub(dir, out) {
  const ents = listDir(dir);
  if (!ents) return;
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSub(p, out);
    else if (e.isFile() && e.name.startsWith('agent-') && e.name.endsWith('.jsonl')) out.push(p);
  }
}

function readAgentType(jsonlPath) {
  const meta = jsonlPath.slice(0, -'.jsonl'.length) + '.meta.json';
  try {
    const t = JSON.parse(fs.readFileSync(meta, 'utf8')).agentType;
    return typeof t === 'string' && t ? t : 'unknown';
  } catch { return 'unknown'; }
}

export function discover(roots, sessions) {
  const transcripts = [];
  const missing = [];
  const used = [];
  const want = sessions && sessions.length ? new Set(sessions) : null;
  for (const root of roots) {
    const projects = listDir(root);
    if (!projects) { missing.push(root); continue; }
    used.push(root);
    for (const pr of projects) {
      if (!pr.isDirectory()) continue;
      const pdir = path.join(root, pr.name);
      for (const e of listDir(pdir) || []) {
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          const sid = e.name.slice(0, -6);
          if (want && !want.has(sid)) continue;
          transcripts.push({ file: path.join(pdir, e.name), kind: 'main', project: pr.name, sessionId: sid, agentType: null });
        } else if (e.isDirectory()) {
          if (want && !want.has(e.name)) continue;
          const subRoot = path.join(pdir, e.name, 'subagents');
          const files = [];
          walkSub(subRoot, files);
          for (const f of files.sort()) {
            const rel = path.relative(subRoot, f).split(path.sep);
            const wf = rel.length > 1 && rel[0] === 'workflows';
            const t = readAgentType(f);
            transcripts.push({ file: f, kind: 'sub', project: pr.name, sessionId: e.name, agentType: wf ? 'workflow:' + t : t });
          }
        }
      }
    }
  }
  transcripts.sort((a, b) => (a.kind === b.kind ? (a.file < b.file ? -1 : 1) : a.kind === 'main' ? -1 : 1));
  return { transcripts, missing, used };
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);

async function readTranscript(file, sinceMs) {
  const byId = new Map();
  let compactions = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const hasUsage = line.includes('"usage"');
    const hasCompact = line.includes('isCompactSummary');
    if (!hasUsage && !hasCompact) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    const m = o.message;
    const u = m && typeof m === 'object' ? m.usage : null;
    if (u && typeof u === 'object') {
      if (typeof m.id !== 'string' || isNaN(ts)) continue;
      const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
      const total = num(u.cache_creation_input_tokens);
      let w5 = total, w1 = 0;
      if (cc && (cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null)) {
        w5 = num(cc.ephemeral_5m_input_tokens); w1 = num(cc.ephemeral_1h_input_tokens);
      }
      const input = num(u.input_tokens), cr = num(u.cache_read_input_tokens);
      byId.set(m.id, { id: m.id, model: typeof m.model === 'string' ? m.model : 'unknown', ts, input, output: num(u.output_tokens), cacheRead: cr, w5, w1, context: input + total + cr });
    } else if (o.isCompactSummary === true) {
      if (isNaN(ts) || ts >= sinceMs) compactions++;
    }
  }
  return { calls: [...byId.values()], compactions };
}

function priceFor(model, prices) {
  const lm = String(model).toLowerCase();
  for (const k of Object.keys(prices)) if (lm.includes(k)) return prices[k];
  return null;
}

function callCost(c, prices) {
  const p = priceFor(c.model, prices);
  if (!p) return 0;
  const cr = p.cacheRead ?? 0;
  return (c.input * p.input + c.output * p.output + c.cacheRead * p.input * cr + c.w5 * p.input * 1.25 + c.w1 * p.input * 2) / 1e6;
}

function pct(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const ratio = (a, b) => (b ? a / b : 0);

export function stats(calls, compactions, prices) {
  const cs = [...calls].sort((a, b) => a.ts - b.ts);
  const ctx = cs.map((c) => c.context).sort((a, b) => a - b);
  const costs = cs.map((c) => callCost(c, prices));
  const cost = sum(costs, (x) => x);
  const tokens = sum(cs, (c) => c.context);
  const output = sum(cs, (c) => c.output);
  const over = (lim) => {
    let n = 0, cc = 0;
    cs.forEach((c, i) => { if (c.context > lim) { n++; cc += costs[i]; } });
    return { callShare: ratio(n, cs.length), costShare: ratio(cc, cost) };
  };
  let g1 = 0, g2 = 0;
  for (let i = 1; i < cs.length; i++) {
    const gap = cs[i].ts - cs[i - 1].ts;
    if (gap > 60 * MIN) g2++; else if (gap >= 5 * MIN) g1++;
  }
  const mix = {};
  for (const c of cs) mix[c.model] = (mix[c.model] || 0) + 1;
  const first = cs.length ? cs[0].ts : null, last = cs.length ? cs[cs.length - 1].ts : null;
  const topModel = Object.entries(mix).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    calls: cs.length, tokensRead: tokens, output,
    cacheRead: sum(cs, (c) => c.cacheRead), cacheWrite5m: sum(cs, (c) => c.w5), cacheWrite1h: sum(cs, (c) => c.w1),
    uncachedInput: sum(cs, (c) => c.input), weightedCost: cost,
    medianContext: pct(ctx, 0.5), p90Context: pct(ctx, 0.9), maxContext: ctx.length ? ctx[ctx.length - 1] : 0,
    over100k: over(100000), over200k: over(200000),
    compactions,
    first: first === null ? null : new Date(first).toISOString(),
    last: last === null ? null : new Date(last).toISOString(),
    lifetimeMinutes: first === null ? 0 : (last - first) / MIN,
    idleGaps5to60: g1, idleGapsOver60: g2,
    modelMix: mix, topModel,
    rereadRatio: ratio(tokens, output),
  };
}

export function parseSince(s, now) {
  const m = /^(\d+)d$/.exec(s);
  if (m) return now - Number(m[1]) * 86400000;
  const t = Date.parse(s);
  if (isNaN(t)) throw new Error('bad --since value: ' + s);
  return t;
}

export async function analyze({ roots, since = '30d', sessions = [], prices = DEFAULT_PRICES, now = Date.now() }) {
  const sinceMs = parseSince(since, now);
  const { transcripts, missing, used } = discover(roots, sessions);
  const seen = new Set();
  const unknownModels = new Set();
  const trs = [];
  for (const t of transcripts) {
    const r = await readTranscript(t.file, sinceMs);
    const calls = [];
    for (const c of r.calls) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (c.ts < sinceMs) continue;
      if (!priceFor(c.model, prices)) unknownModels.add(c.model);
      calls.push(c);
    }
    trs.push({ ...t, calls, st: stats(calls, r.compactions, prices) });
  }
  const all = trs.flatMap((t) => t.calls);
  const total = stats(all, sum(trs, (t) => t.st.compactions), prices);
  const modelShares = {};
  for (const c of all) {
    const e = (modelShares[c.model] ||= { calls: 0, tokens: 0, cost: 0 });
    e.calls++; e.tokens += c.context; e.cost += callCost(c, prices);
  }
  for (const e of Object.values(modelShares)) { e.tokenShare = ratio(e.tokens, total.tokensRead); e.costShare = ratio(e.cost, total.weightedCost); }
  const last24 = all.filter((c) => c.ts >= now - 86400000);
  const hours = new Map();
  for (const c of all) { const h = Math.floor(c.ts / 3600000) * 3600000; hours.set(h, (hours.get(h) || 0) + c.context); }
  let busiest = null;
  for (const [h, tk] of hours) if (!busiest || tk > busiest.tokens) busiest = { start: new Date(h).toISOString(), tokens: tk };

  const subsBySession = new Map();
  for (const t of trs) if (t.kind === 'sub') {
    const k = t.project + '/' + t.sessionId;
    (subsBySession.get(k) || subsBySession.set(k, []).get(k)).push(t);
  }
  const mainSessions = trs.filter((t) => t.kind === 'main' && (t.st.calls || t.st.compactions)).map((t) => {
    const subs = subsBySession.get(t.project + '/' + t.sessionId) || [];
    const subCost = sum(subs, (s) => s.st.weightedCost);
    return { project: t.project, sessionId: t.sessionId, file: path.basename(t.file), ...t.st, subagentTranscripts: subs.length, subagentCost: subCost, subagentCostShare: ratio(subCost, subCost + t.st.weightedCost) };
  }).sort((a, b) => b.weightedCost - a.weightedCost);

  const types = new Map();
  for (const t of trs) if (t.kind === 'sub') (types.get(t.agentType) || types.set(t.agentType, []).get(t.agentType)).push(t);
  const byType = [...types.entries()].map(([type, ts]) => {
    const calls = ts.flatMap((t) => t.calls);
    const st = stats(calls, 0, prices);
    return { agentType: type, transcripts: ts.length, calls: st.calls, tokensRead: st.tokensRead, medianContext: st.medianContext, over200kCostShare: st.over200k.costShare, weightedCost: st.weightedCost, shareOfMachineCost: ratio(st.weightedCost, total.weightedCost) };
  }).sort((a, b) => b.weightedCost - a.weightedCost);

  const mainCost = sum(trs.filter((t) => t.kind === 'main'), (t) => t.st.weightedCost);
  const subCost = sum(trs.filter((t) => t.kind === 'sub'), (t) => t.st.weightedCost);
  const mainTok = sum(trs.filter((t) => t.kind === 'main'), (t) => t.st.tokensRead);
  const subTok = sum(trs.filter((t) => t.kind === 'sub'), (t) => t.st.tokensRead);
  return {
    label: 'weighted cost is a list-price estimate (relative, not a bill)',
    generated: new Date(now).toISOString(), since: new Date(sinceMs).toISOString(),
    rootsScanned: used, rootsMissing: missing, transcriptsScanned: trs.length,
    unknownModels: [...unknownModels].sort(),
    machine: { ...total, modelShares, last24h: { calls: last24.length, tokensRead: sum(last24, (c) => c.context), output: sum(last24, (c) => c.output), weightedCost: sum(last24, (c) => callCost(c, prices)) }, busiestHour: busiest },
    mainSessions, byAgentType: byType,
    spendSplit: { main: { cost: mainCost, costShare: ratio(mainCost, mainCost + subCost), tokensRead: mainTok, tokenShare: ratio(mainTok, mainTok + subTok) }, subagents: { cost: subCost, costShare: ratio(subCost, mainCost + subCost), tokensRead: subTok, tokenShare: ratio(subTok, mainTok + subTok) } },
  };
}

const fmtN = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));
const fmtP = (x) => (x * 100).toFixed(1) + '%';
const fmtC = (x) => '$' + x.toFixed(2);

function table(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => (i === 0 ? String(c).padEnd(w[i]) : String(c).padStart(w[i]))).join('  ');
  return [line(head), w.map((x) => '-'.repeat(x)).join('  '), ...rows.map(line)].join('\n');
}

export function render(r) {
  const m = r.machine, o = [];
  o.push(`agent-spend  window since ${r.since}  (${r.label})`);
  o.push(`roots scanned: ${r.rootsScanned.length ? r.rootsScanned.join(', ') : '(none)'}`);
  if (r.rootsMissing.length) o.push(`roots missing (skipped): ${r.rootsMissing.join(', ')}`);
  if (r.unknownModels.length) o.push(`unknown model families (cost 0): ${r.unknownModels.join(', ')}`);
  o.push(`transcripts: ${r.transcriptsScanned}`, '');
  o.push('A. MACHINE TOTALS');
  o.push(`calls ${m.calls}  tokens read ${fmtN(m.tokensRead)}  output ${fmtN(m.output)}  cache read ${fmtN(m.cacheRead)}  cache write 5m ${fmtN(m.cacheWrite5m)} 1h ${fmtN(m.cacheWrite1h)}  list-price estimate ${fmtC(m.weightedCost)}`);
  o.push(`last 24h: calls ${m.last24h.calls}  tokens ${fmtN(m.last24h.tokensRead)}  output ${fmtN(m.last24h.output)}  list-price estimate ${fmtC(m.last24h.weightedCost)}`);
  o.push(`busiest clock hour (UTC): ${m.busiestHour ? m.busiestHour.start + '  ' + fmtN(m.busiestHour.tokens) + ' tokens' : 'n/a'}`);
  o.push(table(['model', 'calls', 'tokens', 'token%', 'cost', 'cost%'], Object.entries(m.modelShares).sort((a, b) => b[1].cost - a[1].cost).map(([k, e]) => [k, e.calls, fmtN(e.tokens), fmtP(e.tokenShare), fmtC(e.cost), fmtP(e.costShare)])));
  o.push('', 'B. MAIN SESSIONS (chairs)');
  o.push(table(['project', 'session', 'first', 'last', 'calls', 'read', 'output', 'med ctx', 'p90 ctx', 'cost>200k', 'compact', 're-read', 'top model', 'sub cost%'],
    r.mainSessions.map((s) => [s.project, s.sessionId.slice(0, 8), (s.first || '').slice(0, 10), (s.last || '').slice(0, 10), s.calls, fmtN(s.tokensRead), fmtN(s.output), fmtN(s.medianContext), fmtN(s.p90Context), fmtP(s.over200k.costShare), s.compactions, s.rereadRatio.toFixed(1), s.topModel || '-', fmtP(s.subagentCostShare)])));
  o.push('', 'C. BY SUBAGENT TYPE (machine-wide)');
  o.push(table(['type', 'transcripts', 'calls', 'read', 'med ctx', 'cost>200k', 'cost', 'of machine'],
    r.byAgentType.map((t) => [t.agentType, t.transcripts, t.calls, fmtN(t.tokensRead), fmtN(t.medianContext), fmtP(t.over200kCostShare), fmtC(t.weightedCost), fmtP(t.shareOfMachineCost)])));
  o.push('', 'D. SPEND SPLIT');
  const s = r.spendSplit;
  o.push(table(['', 'cost', 'cost%', 'tokens read', 'token%'], [['main sessions', fmtC(s.main.cost), fmtP(s.main.costShare), fmtN(s.main.tokensRead), fmtP(s.main.tokenShare)], ['subagents', fmtC(s.subagents.cost), fmtP(s.subagents.costShare), fmtN(s.subagents.tokensRead), fmtP(s.subagents.tokenShare)]]));
  return o.join('\n');
}

export function renderBrief(r, limit = 2500) {
  const m = r.machine, sp = r.spendSplit;
  const head = [];
  const shares = Object.entries(m.modelShares).sort((a, b) => b[1].cost - a[1].cost).map(([k, e]) => `${k} ${fmtP(e.costShare)}`).join(', ');
  head.push(`window ${r.since.slice(0, 10)}..${r.generated.slice(0, 10)}  calls ${m.calls}  read ${fmtN(m.tokensRead)}  out ${fmtN(m.output)}  re-read ${m.rereadRatio.toFixed(1)}  est ${fmtC(m.weightedCost)} (list-price estimate)`);
  head.push(`cost by model: ${shares || '-'}`);
  head.push(`last24h ${fmtN(m.last24h.tokensRead)}  busiest hour ${m.busiestHour ? m.busiestHour.start.slice(0, 13) + 'Z ' + fmtN(m.busiestHour.tokens) : 'n/a'}`);
  head.push(`split: main ${fmtP(sp.main.costShare)} cost / ${fmtP(sp.main.tokenShare)} tokens; subagents ${fmtP(sp.subagents.costShare)} cost / ${fmtP(sp.subagents.tokenShare)} tokens`);
  const sess = r.mainSessions.slice(0, 8).map((s) => {
    const days = s.first ? ((Date.parse(s.last) - Date.parse(s.first)) / 86400000).toFixed(1) : '0';
    return `${s.project.slice(0, 28)} ${s.sessionId.slice(0, 8)} ${days}d ${fmtN(s.tokensRead)} med ${fmtN(s.medianContext)} p90 ${fmtN(s.p90Context)} >200k ${fmtP(s.over200k.costShare)} cmp ${s.compactions} rr ${s.rereadRatio.toFixed(1)}`;
  });
  const types = r.byAgentType.slice(0, 6).map((t) => `${t.agentType} n=${t.transcripts} calls ${t.calls} read ${fmtN(t.tokensRead)} med ${fmtN(t.medianContext)} ${fmtC(t.weightedCost)} ${fmtP(t.shareOfMachineCost)}`);
  const rows = [...(sess.length ? ['top sessions:'] : []), ...sess, ...(types.length ? ['top subagent types:'] : []), ...types];
  let out = head.join('\n');
  for (const row of rows) {
    if ((out + '\n' + row).length > limit) break;
    out += '\n' + row;
  }
  return out.slice(0, limit);
}

function parseArgs(argv) {
  const a = { roots: [], sessions: [], since: '30d', json: null, prices: null, brief: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error('missing value for ' + k); return argv[++i]; };
    if (k === '--root') a.roots.push(v());
    else if (k === '--since') a.since = v();
    else if (k === '--session') a.sessions.push(v());
    else if (k === '--json') a.json = v();
    else if (k === '--prices') a.prices = v();
    else if (k === '--brief') a.brief = true;
    else throw new Error('unknown flag: ' + k);
  }
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const prices = a.prices ? JSON.parse(fs.readFileSync(a.prices, 'utf8')) : DEFAULT_PRICES;
  const roots = a.roots.length ? a.roots : defaultRoots();
  const r = await analyze({ roots, since: a.since, sessions: a.sessions, prices });
  if (a.json) fs.writeFileSync(a.json, JSON.stringify(r, null, 2));
  console.log(a.brief ? renderBrief(r) : render(r));
}

const entry = path.basename(process.argv[1] || '');
if (entry.startsWith('agent-spend') && !entry.endsWith('.test.mjs')) {
  main().catch((e) => { console.error('agent-spend: ' + e.message); process.exit(1); });
}

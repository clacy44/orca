// Text and brief renderers for agent-spend reports.
import { COLD_CAUSES } from './spend-insights.mjs';
import { fmtN, fmtP, fmtC, short, table } from './spend-format.mjs';
import { renderV3, v3BriefLines } from './spend-render-v3.mjs';

export const BRIEF_LIMIT = 2899; // --brief must stay under 2,900 characters

// One line, only when some transcript could not be read: count and error codes (never a path or content).
const unreadableLine = (r) => (r.unreadableTranscripts ? `unreadable transcripts: ${r.unreadableTranscripts} (${Object.entries(r.unreadableCodes).map(([k, n]) => `${k}: ${n}`).join(', ')})` : null);

const matrixRows = (mx) => mx.rows.map((label, i) => [label, ...mx.counts[i]]);
const matrixInline = (mx) => mx.rows.map((label, i) => `${label} ${mx.counts[i].join('/')}`).join('  ');

export function render(r) {
  const m = r.machine, o = [];
  o.push(`agent-spend  window since ${r.since}  (${r.label})`);
  o.push(`roots scanned: ${r.rootsScanned.length ? r.rootsScanned.join(', ') : '(none)'}`);
  if (r.rootsMissing.length) o.push(`roots missing (skipped): ${r.rootsMissing.join(', ')}`);
  if (r.unknownModels.length) o.push(`unknown model families (cost 0): ${r.unknownModels.join(', ')}`);
  o.push(`transcripts: ${r.transcriptsScanned}`);
  if (unreadableLine(r)) o.push(unreadableLine(r));
  o.push('');
  o.push('A. MACHINE TOTALS');
  o.push(`calls ${m.calls}  tokens read ${fmtN(m.tokensRead)}  output ${fmtN(m.output)}  cache read ${fmtN(m.cacheRead)}  cache write 5m ${fmtN(m.cacheWrite5m)} 1h ${fmtN(m.cacheWrite1h)}  list-price estimate ${fmtC(m.weightedCost)}`);
  o.push(`synthetic lines (not calls, excluded from every figure): ${m.syntheticLines}`);
  o.push(`last 24h: calls ${m.last24h.calls}  tokens ${fmtN(m.last24h.tokensRead)}  output ${fmtN(m.last24h.output)}  list-price estimate ${fmtC(m.last24h.weightedCost)}`);
  o.push(`busiest clock hour (UTC): ${m.busiestHour ? m.busiestHour.start + '  ' + fmtN(m.busiestHour.tokens) + ' tokens' : 'n/a'}`);
  o.push(table(['model', 'calls', 'tokens', 'token%', 'cost', 'cost%'], Object.entries(m.modelShares).sort((a, b) => b[1].cost - a[1].cost).map(([k, e]) => [k, e.calls, fmtN(e.tokens), fmtP(e.tokenShare), fmtC(e.cost), fmtP(e.costShare)])));
  o.push('', 'B. MAIN SESSIONS (chairs)');
  o.push(table(['project', 'session', 'first', 'last', 'calls', 'synth', 'read', 'output', 'med ctx', 'p90 ctx', 'cost>200k', 'compact', 're-read', 'top model', 'sub cost%', 'wf runs', 'wf cost', 'wf%tree'],
    r.mainSessions.map((s) => [s.project, s.sessionId.slice(0, 8), (s.first || '').slice(0, 10), (s.last || '').slice(0, 10), s.calls, s.syntheticLines, fmtN(s.tokensRead), fmtN(s.output), fmtN(s.medianContext), fmtN(s.p90Context), fmtP(s.over200k.costShare), s.compactions, s.rereadRatio.toFixed(1), s.topModel || '-', fmtP(s.subagentCostShare), s.workflowRuns, fmtC(s.workflowCost), fmtP(s.workflowCostShare)])));
  o.push('', 'C. BY SUBAGENT TYPE (machine-wide)');
  o.push(table(['type', 'transcripts', 'calls', 'read', 'med ctx', 'cost>200k', 'cost', 'of machine'],
    r.byAgentType.map((t) => [t.agentType, t.transcripts, t.calls, fmtN(t.tokensRead), fmtN(t.medianContext), fmtP(t.over200kCostShare), fmtC(t.weightedCost), fmtP(t.shareOfMachineCost)])));
  o.push('', 'D. SPEND SPLIT');
  const s = r.spendSplit;
  o.push(table(['', 'cost', 'cost%', 'tokens read', 'token%'], [['main sessions', fmtC(s.main.cost), fmtP(s.main.costShare), fmtN(s.main.tokensRead), fmtP(s.main.tokenShare)], ['subagents', fmtC(s.subagents.cost), fmtP(s.subagents.costShare), fmtN(s.subagents.tokensRead), fmtP(s.subagents.tokenShare)]]));

  const w = r.workflows;
  o.push('', 'E. WORKFLOW RUNS');
  o.push(`runs ${w.runCount}  cost ${fmtC(w.cost)} (${fmtP(w.costShareOfMachine)} of machine)  per-run cost median ${fmtC(w.medianRunCost)}  p90 ${fmtC(w.p90RunCost)}  (top 10 by cost)`);
  o.push(table(['project', 'session', 'run', 'agents', 'calls', 'read', 'output', 'cost', 'med ctx', 'p90 ctx'],
    w.top10.map((x) => [short(x.project, 28), x.sessionId.slice(0, 8), short(x.runId, 14), x.agents, x.calls, fmtN(x.tokensRead), fmtN(x.output), fmtC(x.weightedCost), fmtN(x.medianContext), fmtN(x.p90Context)])));

  const f = r.fixedLoad;
  o.push('', 'F. FIXED LOAD (context of each transcript\'s first real call)');
  const frow = (label, x) => [label, x.n, fmtN(x.median), fmtN(x.p90)];
  o.push(table(['group', 'n', 'median', 'p90'], [frow('main sessions', f.main), ...f.byAgentType.map((x) => frow(x.agentType, x)),
    frow('post-compaction start (main)', f.postCompactionStart.main), frow('post-compaction start (all)', f.postCompactionStart.all)]));

  o.push('', 'G. COMPACTION TRIGGERS (context of last call before the summary x idle gap before it)');
  o.push('machine-wide (all transcripts):');
  o.push(table(['pre ctx \\ gap', ...r.compactionTriggers.cols], matrixRows(r.compactionTriggers)));
  o.push('per main session (cells are gap <5m / 5-45m / >=45m):');
  for (const x of r.mainSessions) if (x.compactionTriggers.total) o.push(`${short(x.project, 28)} ${x.sessionId.slice(0, 8)}  ${matrixInline(x.compactionTriggers)}`);

  const t = r.toolOutput;
  o.push('', 'H. TOOL OUTPUT (tool_result content length by tool)');
  o.push(`main sessions, top 10 of ${fmtN(t.main.totalBytes)}:`);
  o.push(table(['tool', 'results', 'bytes', 'share'], t.main.top.map((x) => [x.tool, x.results, fmtN(x.bytes), fmtP(x.share)])));
  for (const b of t.byAgentType) {
    o.push(`${b.agentType} (top 5 of ${fmtN(b.totalBytes)}):`);
    o.push(table(['tool', 'results', 'bytes', 'share'], b.top.map((x) => [x.tool, x.results, fmtN(x.bytes), fmtP(x.share)])));
  }

  const cw = r.coldRewrites;
  o.push('', `I. COLD REWRITES (${cw.rule})`);
  const crow = (k, e) => [k, e.calls, fmtN(e.tokens), fmtC(e.cost), fmtC(e.writeCost)];
  o.push('main sessions (cost = whole call; write = its cache-write part):');
  o.push(table(['cause', 'calls', 'cache-write tokens', 'cost', 'write cost'], COLD_CAUSES.map((k) => crow(k, cw.main[k]))));
  o.push('per agent type (cache-write tokens / cost):');
  o.push(table(['type', ...COLD_CAUSES], cw.byAgentType.map((b) => [b.agentType, ...COLD_CAUSES.map((k) => `${fmtN(b.causes[k].tokens)} ${fmtC(b.causes[k].cost)}`)])));
  o.push(...renderV3(r));
  return o.join('\n');
}

export function renderBrief(r, limit = BRIEF_LIMIT) {
  const m = r.machine, sp = r.spendSplit, w = r.workflows;
  const head = [];
  const shares = Object.entries(m.modelShares).sort((a, b) => b[1].cost - a[1].cost).map(([k, e]) => `${k} ${fmtP(e.costShare)}`).join(', ');
  head.push(`window ${r.since.slice(0, 10)}..${r.generated.slice(0, 10)}  calls ${m.calls}  read ${fmtN(m.tokensRead)}  out ${fmtN(m.output)}  re-read ${m.rereadRatio.toFixed(1)}  est ${fmtC(m.weightedCost)} (list-price estimate)`);
  if (unreadableLine(r)) head.push(unreadableLine(r));
  head.push(`cost by model: ${shares || '-'}`);
  head.push(`last24h ${fmtN(m.last24h.tokensRead)}  busiest hour ${m.busiestHour ? m.busiestHour.start.slice(0, 13) + 'Z ' + fmtN(m.busiestHour.tokens) : 'n/a'}`);
  head.push(`split: main ${fmtP(sp.main.costShare)} cost / ${fmtP(sp.main.tokenShare)} tokens; subagents ${fmtP(sp.subagents.costShare)} cost / ${fmtP(sp.subagents.tokenShare)} tokens`);
  head.push(...v3BriefLines(r));
  head.push(`synthetic lines excluded ${m.syntheticLines}; workflow ${fmtP(w.costShareOfMachine)} of cost (${w.runCount} runs, ${fmtC(w.cost)}, med ${fmtC(w.medianRunCost)} p90 ${fmtC(w.p90RunCost)})`);
  head.push(`compaction trigger, pre-ctx rows, idle <5m/5-45m/>=45m (n=${r.compactionTriggers.total}): ${matrixInline(r.compactionTriggers)}`);
  const tools = r.toolOutput.main.top.slice(0, 5).map((x) => `${short(x.tool, 22)} ${fmtN(x.bytes)}`);
  head.push(`chair tool output: ${tools.join(', ') || '-'}`);
  const cold = COLD_CAUSES.map((k) => [k, r.coldRewrites.main[k]]).filter(([, e]) => e.calls).sort((a, b) => b[1].tokens - a[1].tokens).slice(0, 3)
    .map(([k, e]) => `${k} ${fmtN(e.tokens)} ${fmtC(e.cost)}`);
  head.push(`cold rewrites (chairs, tokens $): ${cold.join(', ') || 'none'}`);
  const runs = w.top10.slice(0, 5).map((x) => `${x.sessionId.slice(0, 8)}/${short(x.runId, 10)} ${x.agents}ag ${x.calls}c ${fmtC(x.weightedCost)} p90 ${fmtN(x.p90Context)}`);
  const sess = r.mainSessions.slice(0, 8).map((s) => {
    const days = s.first ? ((Date.parse(s.last) - Date.parse(s.first)) / 86400000).toFixed(1) : '0';
    return `${s.project.slice(0, 28)} ${s.sessionId.slice(0, 8)} ${days}d ${fmtN(s.tokensRead)} med ${fmtN(s.medianContext)} p90 ${fmtN(s.p90Context)} >200k ${fmtP(s.over200k.costShare)} cmp ${s.compactions} rr ${s.rereadRatio.toFixed(1)}`;
  });
  const types = r.byAgentType.slice(0, 6).map((t) => `${t.agentType} n=${t.transcripts} calls ${t.calls} read ${fmtN(t.tokensRead)} med ${fmtN(t.medianContext)} ${fmtC(t.weightedCost)} ${fmtP(t.shareOfMachineCost)}`);
  const rows = [...(runs.length ? ['top runs:'] : []), ...runs, ...(sess.length ? ['top sessions:'] : []), ...sess, ...(types.length ? ['top subagent types:'] : []), ...types];
  let out = head[0];
  for (const row of [...head.slice(1), ...rows]) {
    if ((out + '\n' + row).length > limit) break;
    out += '\n' + row;
  }
  return out.slice(0, limit);
}

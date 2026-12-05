// Text sections J-R and the two --brief lines for meter v3. Reads only the report object, so it also renders from --json.
import { COLD_CAUSES } from './spend-insights.mjs';
import { AFTER_CATEGORIES } from './spend-synthetic-lines.mjs';
import { metaSection, metaBriefLine } from './spend-render-meta.mjs';
import { fmtN, fmtP, fmtC, short, table } from './spend-format.mjs';

const topKey = (o) => Object.entries(o).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
const ROW_CAP = 40;
const lastSeg = (p) => p.split(/[\\/]+/).filter(Boolean).slice(-2).join('/');

function censusSection(r) {
  const c = r.census, o = ['', 'J. IDENTITY CENSUS (main sessions; roots; lanes delta)'];
  o.push(table(['root', 'home', 'chairs', 'subagents', 'calls', 'read', 'cost', 'cost%'],
    c.roots.map((e) => [short(e.root, 52), e.isHome ? 'yes' : '', e.mainSessions, e.subTranscripts, e.calls, fmtN(e.tokensRead), fmtC(e.weightedCost), fmtP(e.costShare)])));
  const d = c.lanesDelta;
  o.push(`lanes delta (every root except the first): ${d.roots} roots  chairs ${d.mainSessions}  subagents ${d.subTranscripts}  calls ${d.calls}  read ${fmtN(d.tokensRead)}  cost ${fmtC(d.weightedCost)} (${fmtP(d.costShare)} of machine, ${fmtP(d.tokenShare)} of tokens)`);
  o.push('Claude Code versions across chairs (first day, last day):');
  o.push(table(['version', 'chairs', 'lines', 'first day', 'last day'], c.versions.map((v) => [v.version, v.chairs, v.lines, v.firstDay, v.lastDay])));
  o.push(`entrypoints (lines): ${Object.entries(c.entrypoints).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}`);
  o.push('per chair:');
  o.push(table(['project', 'session', 'root', 'cwd (+more)', 'entry', 'models', 'versions (days)'],
    r.mainSessions.map((s) => [short(s.project, 28), s.sessionId.slice(0, 8), short(lastSeg(s.root), 22),
      s.census.cwds.length ? short(s.census.cwds[0].cwd, 30) + (s.census.cwdDistinct > 1 ? ` +${s.census.cwdDistinct - 1}` : '') : '-',
      Object.keys(s.census.entrypoints).join('/') || '-', Object.keys(s.census.models).map((m) => short(m, 18)).join(',') || '-',
      s.census.versionSpans.map((v) => `${v.version} ${v.firstDay.slice(5)}${v.lastDay === v.firstDay ? '' : '..' + v.lastDay.slice(5)}`).join('; ') || '-'])));
  return o;
}

function writesSection(r) {
  const w = r.chairWrites, o = ['', 'K. CHAIR WRITES (growth vs rewrite by cause, 5m vs 1h; main sessions)'];
  o.push('growth = write covered by new context since the previous call; rewrite = the rest (context written again). Cost is the cache-write part only; 5m/1h split follows each call\'s own ratio.');
  const row = (k, b) => [k, b.calls, fmtN(b.tokens), fmtN(b.w5), fmtN(b.w1), fmtC(b.cost5), fmtC(b.cost1), fmtC(b.cost)];
  o.push(table(['write', 'calls', 'tokens', '5m tokens', '1h tokens', '5m cost', '1h cost', 'cost'], [row('growth', w.growth), ...COLD_CAUSES.map((k) => row('rewrite: ' + k, w.rewrite[k]))]));
  o.push(`growth ${fmtP(w.growthShare)} / rewrite ${fmtP(w.rewriteShare)} of ${fmtN(w.totalWriteTokens)} write tokens; write cost 5m ${fmtC(w.writeCost5m)} 1h ${fmtC(w.writeCost1h)}`);
  o.push(`TTL replay (warm if the gap is within the TTL, same model, no compaction; ${w.replay.calls} calls): cheaper TTL ${w.cheaperTtl ?? 'n/a'}`);
  o.push(table(['', 'cost', 'write tokens', 'cold calls'], [['actual', fmtC(w.replay.actual.cost), '-', '-'], ['all 5m (x1.25)', fmtC(w.replay.ttl5m.cost), fmtN(w.replay.ttl5m.writeTokens), w.replay.ttl5m.coldCalls], ['all 1h (x2)', fmtC(w.replay.ttl1h.cost), fmtN(w.replay.ttl1h.writeTokens), w.replay.ttl1h.coldCalls]]));
  o.push('per chair (write tokens: growth% / rewrite%; replay cost 5m / 1h):');
  o.push(table(['project', 'session', 'write tokens', 'growth%', 'rewrite%', '1h share', 'replay 5m', 'replay 1h', 'cheaper'],
    r.mainSessions.filter((s) => s.writes.totalWriteTokens).map((s) => [short(s.project, 28), s.sessionId.slice(0, 8), fmtN(s.writes.totalWriteTokens), fmtP(s.writes.growthShare), fmtP(s.writes.rewriteShare),
      fmtP(s.cacheWrite1h / ((s.cacheWrite5m + s.cacheWrite1h) || 1)), fmtC(s.writes.replay.ttl5m.cost), fmtC(s.writes.replay.ttl1h.cost), s.writes.cheaperTtl])));
  return o;
}

function anatomySection(r) {
  const a = r.compactionAnatomy, o = ['', 'L. COMPACTION ANATOMY (context before the summary, first context after it, version that day)'];
  o.push(`compactions ${a.compactions}  with both sides ${a.withBothSides} (no call before ${a.withoutPreCall}, none after ${a.withoutPostCall})  pre median ${fmtN(a.medianPre)} p90 ${fmtN(a.p90Pre)}  post median ${fmtN(a.medianPost)} p90 ${fmtN(a.p90Post)}  post/pre ${a.medianPostOverPre.toFixed(2)}`);
  o.push(table(['version', 'n', 'pre median', 'post median', 'post/pre'], a.byVersion.map((v) => [v.version, v.n, fmtN(v.medianPre), fmtN(v.medianPost), v.medianPostOverPre.toFixed(2)])));
  const rows = [];
  for (const s of r.mainSessions) for (const e of s.compactionAnatomy) rows.push([short(s.project, 28), s.sessionId.slice(0, 8), e.ts.slice(0, 16), e.preContext === null ? '-' : fmtN(e.preContext), e.postContext === null ? '-' : fmtN(e.postContext), e.version ?? '-', e.versionsThatDay.join('/') || '-']);
  o.push(`per chair (first ${ROW_CAP} of ${rows.length}; all in --json):`);
  o.push(table(['project', 'session', 'at (UTC)', 'pre ctx', 'post ctx', 'version', 'versions that day'], rows.slice(0, ROW_CAP)));
  o.push(...metaSection(r));
  return o;
}

function syntheticSection(r) {
  const s = r.syntheticActivity, o = ['', 'M. SYNTHETIC LINES (main sessions; structural fields only, never text)'];
  o.push(`lines ${s.total}  bursts ${s.bursts}  with requestId ${s.withRequestId}  by class: ${Object.entries(s.byClass).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}  by line type: ${Object.entries(s.byType).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}`);
  o.push('first real call after each synthetic burst or idle gap (steady = no burst, gap under 5m):');
  o.push(table(['after', 'calls', 'cost', 'mean', 'median', 'p90', 'write tokens', 'cold'], AFTER_CATEGORIES.map((k) => { const e = s.firstCallAfter[k]; return [k, e.calls, fmtC(e.cost), fmtC(e.meanCost), fmtC(e.medianCost), fmtC(e.p90Cost), fmtN(e.writeTokens), e.coldCalls]; })));
  const b = s.firstCallAfter['after-synthetic-burst'].byGap;
  o.push(`after-synthetic-burst by idle gap before it: ${Object.entries(b).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  const rows = [];
  for (const m of r.mainSessions) for (const [day, cls] of Object.entries(m.syntheticActivity.byDay).sort()) rows.push([short(m.project, 28), m.sessionId.slice(0, 8), day, Object.entries(cls).map(([k, n]) => `${k} ${n}`).join(', ')]);
  o.push(`per chair per day (first ${ROW_CAP} of ${rows.length}; all in --json):`);
  o.push(table(['project', 'session', 'day', 'lines by class'], rows.slice(0, ROW_CAP)));
  return o;
}

function peaksSection(r) {
  const p = r.peaks, o = ['', 'N. PEAKS AND RUNAWAYS'];
  o.push('top 10 clock hours (UTC) by tokens read:');
  o.push(table(['hour', 'tokens', 'cost', 'calls', 'active transcripts', 'active subagents'], p.topHours.map((h) => [h.start.slice(0, 13) + 'Z', fmtN(h.tokens), fmtC(h.cost), h.calls, h.activeTranscripts, h.activeSubagents])));
  o.push(`peak concurrent subagents ${p.peakConcurrentSubagents.peak} at ${p.peakConcurrentSubagents.at ?? 'n/a'} (${p.peakConcurrentSubagents.note}); workflow agents only ${p.peakConcurrentWorkflowAgents.peak} at ${p.peakConcurrentWorkflowAgents.at ?? 'n/a'}`);
  const d = p.runDistribution;
  o.push(table(['per run', 'n', 'p50', 'p90', 'p99', 'max'], [['agents', d.agentsPerRun.n, d.agentsPerRun.p50, d.agentsPerRun.p90, d.agentsPerRun.p99, d.agentsPerRun.max], ['cost', d.costPerRun.n, fmtC(d.costPerRun.p50), fmtC(d.costPerRun.p90), fmtC(d.costPerRun.p99), fmtC(d.costPerRun.max)], ['calls', d.callsPerRun.n, d.callsPerRun.p50, d.callsPerRun.p90, d.callsPerRun.p99, d.callsPerRun.max]]));
  o.push('top 20 runs by cost:');
  o.push(table(['project', 'session', 'run', 'agents', 'calls', 'read', 'cost', 'of machine', 'p90 ctx'], p.topRuns.map((x) => [short(x.project, 28), x.sessionId.slice(0, 8), short(x.runId, 14), x.agents, x.calls, fmtN(x.tokensRead), fmtC(x.weightedCost), fmtP(x.costShareOfMachine), fmtN(x.p90Context)])));
  return o;
}

function thinkingSection(r) {
  const t = r.thinking, o = ['', `O. THINKING AGAINST VISIBLE OUTPUT (${t.field})`];
  const line = (label, x) => x.status === 'present'
    ? `${label}: present on ${x.callsWithThinkingField} of ${x.callsInspected} calls  thinking ${fmtN(x.thinkingTokens)}  visible ${fmtN(x.visibleTokens)}  thinking share of output ${fmtP(x.thinkingShareOfOutput)}`
    : `${label}: absent (0 of ${x.callsInspected} calls carry the field; thinking blocks seen on ${x.callsWithThinkingBlocks} calls)`;
  o.push(line('all', t), line('main sessions', t.main), line('subagents', t.subagents));
  return o;
}

function siblingSection(r) {
  const c = r.siblingCache, o = ['', `P. SIBLING CACHE SHARING (workflow agents' first call reading >= ${c.threshold * 100}% of context from cache; ${c.runs} runs)`];
  const row = (k, x) => [k, x.n, x.hits, fmtP(x.share), fmtP(x.medianCacheShare)];
  o.push(table(['first calls', 'n', 'hits', 'share', 'median cache share'], [row('all', c.allFirstCalls), row('run leaders (earliest per run)', c.runLeaders), row('followers', c.followers)]));
  return o;
}

function structuredSection(r) {
  const s = r.structuredOutput, o = ['', `Q. STRUCTUREDOUTPUT RETRIES (${s.tool} tool_use blocks per agent; tool names only)`];
  o.push(`agents ${s.agents}  with the tool ${s.agentsWithStructuredOutput}  blocks ${s.blocks}  retries (blocks beyond the first per agent) ${s.retries}  chairs: ${s.chairs.transcripts} transcripts, ${s.chairs.blocks} blocks`);
  o.push(`blocks per agent: ${Object.entries(s.histogram).map(([k, n]) => `${k}: ${n}`).join('  ')}`);
  o.push(table(['agent type', 'agents', 'with tool', 'blocks', 'retries', 'max'], s.byAgentType.map((x) => [x.agentType, x.agents, x.withStructuredOutput, x.blocks, x.retries, x.maxPerAgent])));
  return o;
}

function sensitivitySection(r) {
  const s = r.priceSensitivity, o = ['', 'R. PRICE SENSITIVITY (--read-multipliers scale each family\'s cache-read factor)'];
  if (!s.rows.length) { o.push('not requested: pass --read-multipliers 0.5,1,2'); return o; }
  for (const x of s.rows) {
    o.push(`x${x.multiplier}: cost ${fmtC(x.cost)}  cache reads ${fmtP(x.cacheReadShare)} of cost  main ${fmtP(x.mainShare)}  subagents ${fmtP(x.subagentShare)}`);
    o.push('  models: ' + x.models.map((m) => `${m.model} ${fmtP(m.share)}`).join(', '));
    o.push('  seats: ' + x.seats.slice(0, 8).map((m) => `${short(m.seat, 24)} ${fmtP(m.share)}`).join(', '));
  }
  return o;
}

export function renderV3(r) {
  const o = [...censusSection(r), ...writesSection(r), ...anatomySection(r), ...syntheticSection(r), ...peaksSection(r), ...thinkingSection(r), ...siblingSection(r), ...structuredSection(r), ...sensitivitySection(r)];
  o.push('', 'NOT MEASURABLE FROM TRANSCRIPTS');
  for (const x of r.notMeasurable) o.push('- ' + x);
  return o;
}

const semverCmp = (a, b) => a.localeCompare(b, 'en', { numeric: true });

// One compact census line and one peaks line for --brief.
export function v3BriefLines(r) {
  const c = r.census, a = r.compactionAnatomy, p = r.peaks, h = p.topHours[0];
  const vers = c.versions.map((v) => v.version).sort(semverCmp);
  const ent = topKey(c.entrypoints);
  const entTotal = Object.values(c.entrypoints).reduce((s, n) => s + n, 0);
  const range = vers.length ? short(vers[0], 12) + (vers.length > 1 ? '..' + short(vers[vers.length - 1], 12) + ` (${vers.length})` : '') : '-';
  const census = `census: ${c.roots.length} roots (lanes ${fmtP(c.lanesDelta.costShare)} of cost), ${c.chairs} chairs, ver ${range}, entry ${ent ? ent[0] + ' ' + fmtP(ent[1] / entTotal) : '-'}, compactions ${a.compactions} pre med ${fmtN(a.medianPre)} post med ${fmtN(a.medianPost)}`;
  const d = p.runDistribution;
  const peaks = `peaks: top hour ${h ? h.start.slice(0, 13) + 'Z ' + fmtC(h.cost) + ' ' + fmtN(h.tokens) + ' ' + h.activeTranscripts + 'tr' : 'n/a'}; max concurrent subagents ${p.peakConcurrentSubagents.peak}; runs p99 ${d.agentsPerRun.p99} agents ${fmtC(d.costPerRun.p99)}, max ${fmtC(d.costPerRun.max)}`;
  return [census, ...(r.compactionMeta ? [metaBriefLine(r.compactionMeta)] : []), peaks];
}

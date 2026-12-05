// Section L (compaction meta part) and its --brief line. Reads only the report object, so it also renders from --json.
// A group with no values prints "-", never a measured zero.
import { fmtN, short, table } from './spend-format.mjs';

const head = ['n', 'auto', 'manual', 'pre med', 'pre p90', 'post med', 'post p90', 'kept med', 'kept p90', 'first med', 'first p90', 'reinj med', 'reinj p90'];
const med = (x, f = fmtN) => (x.n ? f(x.median) : '-');
const p90 = (x, f = fmtN) => (x.n ? f(x.p90) : '-');
const id = (v) => String(v);
const cells = (g) => [g.n, g.auto, g.manual, med(g.preTokens), p90(g.preTokens), med(g.postTokens), p90(g.postTokens),
  med(g.preserved, id), p90(g.preserved, id), med(g.firstContext), p90(g.firstContext), med(g.reinjected), p90(g.reinjected)];
const block = (label, rows) => table([label, ...head], rows);

export function metaSection(r) {
  const m = r.compactionMeta;
  if (!m) return [];
  const o = ['', 'compaction meta recorded by Claude Code (compact_boundary lines; kept = preserved message count; first = first call context after; reinj = reinjected (system prompt, tools, instructions and re-attachments) = first - postTokens)'];
  o.push(`boundaries ${m.n}  with a postTokens value ${m.postTokens.n}  joined to a later call ${m.firstContext.n}  with reinjected ${m.reinjected.n}  duration median ${med(m.durationMs, (v) => fmtN(v) + 'ms')}  all-uuids median ${med(m.allUuids, id)}  discovered tools median ${med(m.discoveredTools, id)}`);
  o.push(block('trigger', m.byTrigger.map((g) => [g.trigger, ...cells(g)])));
  o.push(block('version', m.byVersion.map((g) => [g.version, ...cells(g)])));
  o.push(`per main session (top ${m.mainSessions.length} of ${m.mainSessionsTotal} by compaction count):`);
  o.push(block('session', m.mainSessions.map((g) => [short(g.project, 20) + ' ' + g.sessionId.slice(0, 8), ...cells(g)])));
  o.push('per subagent type (top 6 by compaction count):');
  o.push(block('agent type', m.byAgentType.map((g) => [short(g.agentType, 24), ...cells(g)])));
  return o;
}

export const metaBriefLine = (m) => `compaction meta: n ${m.n} (auto ${m.auto} manual ${m.manual}) post med ${med(m.postTokens)} preserved med ${med(m.preserved, id)} reinjected med ${med(m.reinjected)}`;

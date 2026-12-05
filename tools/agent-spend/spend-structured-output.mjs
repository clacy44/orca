// v3 item 8: StructuredOutput tool_use blocks per agent (tool name only; a count above 1 means retries).
import { isActive, sum } from './spend-stats.mjs';

export function structuredOutputReport(trs) {
  // Window scope: a subagent counts if it has activity in the window or a StructuredOutput block in it.
  const subs = trs.filter((t) => t.kind === 'sub' && (isActive(t) || t.v3.so > 0));
  const hist = { 0: 0, 1: 0, 2: 0, 3: 0, '4+': 0 };
  for (const t of subs) hist[t.v3.so >= 4 ? '4+' : t.v3.so]++;
  const types = new Map();
  for (const t of subs) (types.get(t.agentType) || types.set(t.agentType, []).get(t.agentType)).push(t.v3.so);
  const byAgentType = [...types.entries()].map(([agentType, v]) => ({
    agentType, agents: v.length, withStructuredOutput: v.filter((n) => n > 0).length, blocks: sum(v, (n) => n),
    retries: sum(v, (n) => Math.max(0, n - 1)), maxPerAgent: Math.max(0, ...v),
  })).filter((x) => x.blocks > 0).sort((a, b) => b.retries - a.retries || b.blocks - a.blocks || (a.agentType < b.agentType ? -1 : 1));
  const top = subs.filter((t) => t.v3.so > 0).sort((a, b) => b.v3.so - a.v3.so || (a.file < b.file ? -1 : 1)).slice(0, 20)
    .map((t) => ({ project: t.project, sessionId: t.sessionId, runId: t.runId, agentType: t.agentType, blocks: t.v3.so }));
  const mains = trs.filter((t) => t.kind === 'main' && t.v3.so > 0);
  return {
    tool: 'StructuredOutput', agents: subs.length, agentsWithStructuredOutput: subs.filter((t) => t.v3.so > 0).length,
    blocks: sum(subs, (t) => t.v3.so), retries: sum(subs, (t) => Math.max(0, t.v3.so - 1)), histogram: hist,
    byAgentType, topAgents: top, chairs: { transcripts: mains.length, blocks: sum(mains, (t) => t.v3.so) },
  };
}

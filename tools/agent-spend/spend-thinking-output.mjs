// v3 item 6: thinking tokens against visible output. Reports "absent" with a count when usage carries no thinking tokens.
import { ratio } from './spend-stats.mjs';

const zero = () => ({ callsInspected: 0, callsWithThinkingField: 0, callsWithThinkingBlocks: 0, thinkingTokens: 0, outputOnCallsWithField: 0 });

export function thinkingReport(trs) {
  const by = { main: zero(), sub: zero() };
  for (const t of trs) {
    const a = by[t.kind];
    for (const c of t.calls) {
      a.callsInspected++;
      if (c.hasThinking) a.callsWithThinkingBlocks++;
      if (c.think !== null) { a.callsWithThinkingField++; a.thinkingTokens += c.think; a.outputOnCallsWithField += c.output; }
    }
  }
  const fin = (a) => ({ ...a, status: a.callsWithThinkingField ? 'present' : 'absent', visibleTokens: Math.max(0, a.outputOnCallsWithField - a.thinkingTokens), thinkingShareOfOutput: ratio(a.thinkingTokens, a.outputOnCallsWithField) });
  const all = zero();
  for (const k of Object.keys(all)) all[k] = by.main[k] + by.sub[k];
  return { field: 'usage.output_tokens_details.thinking_tokens', ...fin(all), main: fin(by.main), subagents: fin(by.sub) };
}

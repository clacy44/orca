// v3 item 4: synthetic lines per main session per day (structural classes only), and the first real call after each
// synthetic burst or idle gap. A burst is one or more synthetic lines with no real call between them.
import { MIN, callCost, dayOf, pct, sum } from './spend-stats.mjs';
import { isColdRewrite } from './spend-insights.mjs';

export const AFTER_CATEGORIES = ['after-synthetic-burst', 'after-gap>=60m', 'after-gap 5-60m', 'steady'];
const GAP_BUCKETS = ['<5m', '5-60m', '>=60m'];
const gapBucket = (ms) => (ms >= 60 * MIN ? 2 : ms >= 5 * MIN ? 1 : 0);
const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

// raw: every real call, time-sorted with neighbour facts; synth: counted synthetic lines.
export function transcriptSynthetic(raw, synth, prices) {
  const byDay = {}, byClass = {}, byType = {};
  let withRequestId = 0;
  for (const s of synth) {
    bump(byDay[dayOf(s.ts)] ||= {}, s.cls); bump(byClass, s.cls); bump(byType, s.ltype);
    if (s.hasReq) withRequestId++;
  }
  const sorted = [...synth].sort((a, b) => a.ts - b.ts);
  const events = [];
  let si = 0, burst = false, bursts = 0;
  for (const c of raw) {
    while (si < sorted.length && sorted[si].ts <= c.ts) { if (!burst) bursts++; burst = true; si++; }
    if (c.keep && !c.first) {
      const gap = c.ts - c.prevTs;
      const cat = burst ? 0 : gap >= 60 * MIN ? 1 : gap >= 5 * MIN ? 2 : 3;
      events.push({ cat, gap: gapBucket(gap), cost: callCost(c, prices), cw: c.cw, cold: isColdRewrite(c) });
    }
    burst = false;
  }
  if (si < sorted.length) bursts++; // synthetic lines after the last real call (or with none at all), e.g. a session that ends on API errors
  return { byDay, byClass, byType, withRequestId, bursts, events };
}

export function summarizeAfter(events) {
  const out = {};
  AFTER_CATEGORIES.forEach((name, i) => {
    const list = events.filter((e) => e.cat === i);
    const costs = list.map((e) => e.cost).sort((a, b) => a - b);
    out[name] = { calls: list.length, cost: sum(list, (e) => e.cost), meanCost: list.length ? sum(list, (e) => e.cost) / list.length : 0, medianCost: pct(costs, 0.5), p90Cost: pct(costs, 0.9), writeTokens: sum(list, (e) => e.cw), coldCalls: list.filter((e) => e.cold).length };
    if (i === 0) out[name].byGap = Object.fromEntries(GAP_BUCKETS.map((g, k) => [g, list.filter((e) => e.gap === k).length]));
  });
  return out;
}

export function syntheticRollup(mains) {
  const byClass = {}, byType = {};
  let total = 0, withRequestId = 0, bursts = 0;
  const events = [];
  for (const t of mains) {
    const s = t.v3.synthetic;
    for (const [k, n] of Object.entries(s.byClass)) { byClass[k] = (byClass[k] || 0) + n; total += n; }
    for (const [k, n] of Object.entries(s.byType)) byType[k] = (byType[k] || 0) + n;
    withRequestId += s.withRequestId; bursts += s.bursts;
    for (const e of s.events) events.push(e);
  }
  return { total, byClass, byType, withRequestId, bursts, firstCallAfter: summarizeAfter(events) };
}

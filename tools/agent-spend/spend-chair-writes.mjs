// v3 item 2: chair cache-write decomposition (growth vs rewrite by cause, 5m vs 1h) and a TTL replay of 5m against 1h.
import { MIN, priceFor, callCost } from './spend-stats.mjs';
import { COLD_CAUSES, coldCause } from './spend-insights.mjs';

const newBucket = () => ({ calls: 0, tokens: 0, w5: 0, w1: 0, cost5: 0, cost1: 0, cost: 0 });
const BUCKET_FIELDS = Object.keys(newBucket());
export const newWrites = () => ({
  growth: newBucket(), rewrite: Object.fromEntries(COLD_CAUSES.map((k) => [k, newBucket()])),
  replay: { calls: 0, actual: { cost: 0 }, ttl5m: { cost: 0, writeTokens: 0, coldCalls: 0 }, ttl1h: { cost: 0, writeTokens: 0, coldCalls: 0 } },
});

// A call's cache write is split by tokens; the 5m/1h share inside each part follows the call's own w5:w1 ratio.
function addPart(b, c, part, p) {
  if (part <= 0 || !c.cw) return;
  const f = part / c.cw;
  b.calls++; b.tokens += part; b.w5 += c.w5 * f; b.w1 += c.w1 * f;
  if (!p) return;
  const k5 = (c.w5 * f * p.input * 1.25) / 1e6, k1 = (c.w1 * f * p.input * 2) / 1e6;
  b.cost5 += k5; b.cost1 += k1; b.cost += k5 + k1;
}

// Cache warm if the gap since the previous call is within the TTL, the same model, and no compaction or restart.
function replayCall(c, ttl, p) {
  const cacheable = c.cw + c.cacheRead;
  const cold = c.first || c.afterCompact || c.model !== c.prevModel || c.ts - c.prevTs > ttl;
  const read = cold ? 0 : Math.min(c.prevCache, cacheable);
  const write = cacheable - read;
  const cost = p ? (c.input * p.input + c.output * p.output + read * p.input * (p.cacheRead ?? 0) + write * p.input * (ttl === 5 * MIN ? 1.25 : 2)) / 1e6 : 0;
  return { cost, write, cold };
}

export function chairWrites(calls, prices) {
  const w = newWrites();
  for (const c of calls) {
    const p = priceFor(c.model, prices);
    const growth = c.first || c.afterCompact ? 0 : Math.min(c.cw, Math.max(0, c.context - c.prevCtx));
    addPart(w.growth, c, growth, p);
    addPart(w.rewrite[coldCause(c)], c, c.cw - growth, p);
    w.replay.calls++;
    w.replay.actual.cost += callCost(c, prices);
    for (const [key, ttl] of [['ttl5m', 5 * MIN], ['ttl1h', 60 * MIN]]) {
      const r = replayCall(c, ttl, p);
      w.replay[key].cost += r.cost; w.replay[key].writeTokens += r.write; if (r.cold) w.replay[key].coldCalls++;
    }
  }
  return w;
}

export function addWrites(into, from) {
  for (const f of BUCKET_FIELDS) {
    into.growth[f] += from.growth[f];
    for (const k of COLD_CAUSES) into.rewrite[k][f] += from.rewrite[k][f];
  }
  into.replay.calls += from.replay.calls; into.replay.actual.cost += from.replay.actual.cost;
  for (const k of ['ttl5m', 'ttl1h']) for (const f of ['cost', 'writeTokens', 'coldCalls']) into.replay[k][f] += from.replay[k][f];
}

// Adds shares and the cheaper TTL so the report and JSON carry them.
export function finishWrites(w) {
  const rewriteTokens = COLD_CAUSES.reduce((s, k) => s + w.rewrite[k].tokens, 0);
  const total = w.growth.tokens + rewriteTokens;
  const cost1 = w.growth.cost1 + COLD_CAUSES.reduce((s, k) => s + w.rewrite[k].cost1, 0);
  const cost5 = w.growth.cost5 + COLD_CAUSES.reduce((s, k) => s + w.rewrite[k].cost5, 0);
  return {
    ...w, totalWriteTokens: total, growthShare: total ? w.growth.tokens / total : 0, rewriteShare: total ? rewriteTokens / total : 0,
    writeCost5m: cost5, writeCost1h: cost1,
    cheaperTtl: w.replay.calls ? (w.replay.ttl1h.cost < w.replay.ttl5m.cost ? '1h' : w.replay.ttl1h.cost > w.replay.ttl5m.cost ? '5m' : 'tie') : null,
  };
}

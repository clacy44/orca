// Pricing and per-call statistics for agent-spend. Pure functions over parsed call records.
export const DEFAULT_PRICES = {
  fable: { input: 8, output: 40, cacheRead: 0.025 },
  opus: { input: 4, output: 20, cacheRead: 0.05 },
  sonnet: { input: 2, output: 10, cacheRead: 0.05 },
  haiku: { input: 1, output: 5, cacheRead: 0.1 },
};
export const MIN = 60000;
export const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10); // UTC day

export const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
export const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
export const ratio = (a, b) => (b ? a / b : 0);

export function priceFor(model, prices) {
  const lm = String(model).toLowerCase();
  for (const k of Object.keys(prices)) if (lm.includes(k)) return prices[k];
  return null;
}

export function callCost(c, prices) {
  const p = priceFor(c.model, prices);
  if (!p) return 0;
  const cr = p.cacheRead ?? 0;
  return (c.input * p.input + c.output * p.output + c.cacheRead * p.input * cr + c.w5 * p.input * 1.25 + c.w1 * p.input * 2) / 1e6;
}

// Cost of the cache-write part of a call alone.
export function writeCost(c, prices) {
  const p = priceFor(c.model, prices);
  return p ? (c.w5 * p.input * 1.25 + c.w1 * p.input * 2) / 1e6 : 0;
}

export function pct(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

// { n, median, p90 } over a list of numbers.
export function summarize(values) {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, median: pct(s, 0.5), p90: pct(s, 0.9) };
}

export function stats(calls, compactions, prices, syntheticLines = 0) {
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
  const mix = new Map(); // a Map: model names come from transcripts and may be '__proto__'
  for (const c of cs) mix.set(c.model, (mix.get(c.model) || 0) + 1);
  const first = cs.length ? cs[0].ts : null, last = cs.length ? cs[cs.length - 1].ts : null;
  const topModel = [...mix.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    calls: cs.length, tokensRead: tokens, output,
    cacheRead: sum(cs, (c) => c.cacheRead), cacheWrite5m: sum(cs, (c) => c.w5), cacheWrite1h: sum(cs, (c) => c.w1),
    uncachedInput: sum(cs, (c) => c.input), weightedCost: cost,
    medianContext: pct(ctx, 0.5), p90Context: pct(ctx, 0.9), maxContext: ctx.length ? ctx[ctx.length - 1] : 0,
    over100k: over(100000), over200k: over(200000),
    compactions, syntheticLines,
    first: first === null ? null : new Date(first).toISOString(),
    last: last === null ? null : new Date(last).toISOString(),
    lifetimeMinutes: first === null ? 0 : (last - first) / MIN,
    idleGaps5to60: g1, idleGapsOver60: g2,
    modelMix: Object.fromEntries(mix), topModel,
    rereadRatio: ratio(tokens, output),
  };
}

// Only Nd or an ISO date/time is accepted: Date.parse alone takes bare numbers ('7' is July 2001), a likely typo for 7d.
const ISO_SINCE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
export function parseSince(s, now) {
  const m = /^(\d+)d$/.exec(s);
  if (m) return now - Number(m[1]) * 86400000;
  const t = ISO_SINCE.test(String(s)) ? Date.parse(s) : NaN;
  if (isNaN(t)) throw new Error('bad --since value: ' + s);
  return t;
}

// A transcript counts for this report only if something in it falls inside the --since window.
export const isActive = (t) => !!(t.st.calls || t.st.compactions || t.st.syntheticLines);

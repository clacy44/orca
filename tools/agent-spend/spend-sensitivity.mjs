// v3 item 9: recompute seat and model cost shares at other cache-read factors (multipliers on each family's factor).
import { callCost, priceFor, ratio, sum } from './spend-stats.mjs';

export function scalePrices(prices, m) {
  return Object.fromEntries(Object.entries(prices).map(([k, p]) => [k, { ...p, cacheRead: (p.cacheRead ?? 0) * m }]));
}

export function parseMultipliers(s) {
  const v = s.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  if (!v.length || v.some((x) => !isFinite(x) || x < 0)) throw new Error('bad --read-multipliers value: ' + s);
  return v;
}

export function priceSensitivity(trs, prices, multipliers) {
  const rows = multipliers.map((m) => {
    const sp = scalePrices(prices, m);
    const models = new Map(), seats = new Map();
    let cost = 0, readCost = 0;
    for (const t of trs) {
      const seat = t.kind === 'main' ? 'main sessions' : t.agentType;
      for (const c of t.calls) {
        const x = callCost(c, sp), p = priceFor(c.model, sp);
        cost += x; if (p) readCost += (c.cacheRead * p.input * (p.cacheRead ?? 0)) / 1e6;
        models.set(c.model, (models.get(c.model) || 0) + x);
        seats.set(seat, (seats.get(seat) || 0) + x);
      }
    }
    const list = (map) => [...map.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const main = seats.get('main sessions') || 0;
    return {
      multiplier: m, cost, cacheReadCost: readCost, cacheReadShare: ratio(readCost, cost),
      mainShare: ratio(main, cost), subagentShare: ratio(cost - main, cost),
      models: list(models).map(([model, c]) => ({ model, cost: c, share: ratio(c, cost) })),
      seats: list(seats).map(([seat, c]) => ({ seat, cost: c, share: ratio(c, cost) })),
    };
  });
  return { note: 'multiplier scales each model family\'s cache-read factor; 1 reproduces the base estimate', multipliers, rows, totalCalls: sum(trs, (t) => t.calls.length) };
}

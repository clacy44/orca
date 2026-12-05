// v3 item 5: peak hours, peak concurrent subagents, and run runaways.
import { callCost, pct, sum, ratio } from './spend-stats.mjs';

const HOUR = 3600000;

function topHours(trs, prices, n) {
  const hours = new Map();
  trs.forEach((t, i) => {
    for (const c of t.calls) {
      const h = Math.floor(c.ts / HOUR) * HOUR;
      const e = hours.get(h) || hours.set(h, { tokens: 0, cost: 0, calls: 0, all: new Set(), subs: new Set() }).get(h);
      e.tokens += c.context; e.cost += callCost(c, prices); e.calls++; e.all.add(i);
      if (t.kind === 'sub') e.subs.add(i);
    }
  });
  return [...hours.entries()].map(([h, e]) => ({ start: new Date(h).toISOString(), tokens: e.tokens, cost: e.cost, calls: e.calls, activeTranscripts: e.all.size, activeSubagents: e.subs.size }))
    .sort((a, b) => b.tokens - a.tokens || (a.start < b.start ? -1 : 1)).slice(0, n);
}

// Span = first to last call of the transcript (end of the last call is unknown). Starts sort before ends at equal ts.
function concurrency(trs, keep) {
  const ev = [];
  for (const t of trs) if (t.kind === 'sub' && t.calls.length && keep(t)) ev.push([t.calls[0].ts, 0], [t.calls[t.calls.length - 1].ts, 1]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, peak = 0, at = null;
  for (const [ts, end] of ev) {
    if (end) cur--;
    else if (++cur > peak) { peak = cur; at = ts; }
  }
  return { peak, at: at === null ? null : new Date(at).toISOString() };
}

const dist = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, p50: pct(s, 0.5), p90: pct(s, 0.9), p99: pct(s, 0.99), max: s.length ? s[s.length - 1] : 0 };
};

export function peakReport(trs, prices, workflows, machineCost) {
  const runs = workflows.runs;
  return {
    topHours: topHours(trs, prices, 10),
    peakConcurrentSubagents: { ...concurrency(trs, () => true), note: 'transcripts whose first-to-last call spans overlap' },
    peakConcurrentWorkflowAgents: concurrency(trs, (t) => !!t.runId),
    runDistribution: { agentsPerRun: dist(runs.map((r) => r.agents)), costPerRun: dist(runs.map((r) => r.weightedCost)), callsPerRun: dist(runs.map((r) => r.calls)) },
    topRuns: runs.slice(0, 20).map((r) => ({ ...r, costShareOfMachine: ratio(r.weightedCost, machineCost) })),
    runsTotalCost: sum(runs, (r) => r.weightedCost),
  };
}

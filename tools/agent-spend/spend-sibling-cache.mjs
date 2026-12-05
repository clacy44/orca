// v3 item 7: how much of each workflow agent's first call is read from cache (siblings share the run's prefix).
import { pct, ratio } from './spend-stats.mjs';

export const SIBLING_THRESHOLD = 0.5;

export function firstCallFacts(raw) {
  const c = raw[0];
  return c && c.keep ? { ts: c.ts, context: c.context, cacheRead: c.cacheRead } : null;
}

const share = (list) => {
  const hits = list.filter((x) => x.ratio >= SIBLING_THRESHOLD).length;
  const sorted = list.map((x) => x.ratio).sort((a, b) => a - b);
  return { n: list.length, hits, share: ratio(hits, list.length), medianCacheShare: pct(sorted, 0.5) };
};

export function siblingCacheReport(trs) {
  const runs = new Map();
  for (const t of trs) {
    if (t.kind !== 'sub' || !t.runId || !t.v3.first) continue;
    const f = t.v3.first, k = t.project + '/' + t.sessionId + '/' + t.runId;
    (runs.get(k) || runs.set(k, []).get(k)).push({ ts: f.ts, ratio: ratio(f.cacheRead, f.context) });
  }
  const all = [], leaders = [], followers = [];
  for (const list of runs.values()) {
    list.sort((a, b) => a.ts - b.ts);
    list.forEach((x, i) => { all.push(x); (i === 0 ? leaders : followers).push(x); });
  }
  return { threshold: SIBLING_THRESHOLD, runs: runs.size, allFirstCalls: share(all), runLeaders: share(leaders), followers: share(followers) };
}

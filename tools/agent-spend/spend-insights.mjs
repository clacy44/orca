// v2 analyses: compaction triggers, cold rewrites, fixed load, workflow runs, tool output.
import { MIN, callCost, writeCost, pct, sum, ratio, summarize } from './spend-stats.mjs';

export const CTX_BUCKETS = ['<250k', '250-450k', '450-800k', '>=800k'];
export const GAP_BUCKETS = ['<5m', '5-45m', '>=45m'];
export const COLD_CAUSES = ['session-start', 'post-compaction', 'gap>=60m', 'gap 5-60m', 'model-switch', 'other'];
export const COLD_MIN_TOKENS = 50000;
export const COLD_MIN_SHARE = 0.5;

const ctxBucket = (n) => (n < 250000 ? 0 : n < 450000 ? 1 : n < 800000 ? 2 : 3);
const gapBucket = (ms) => (ms < 5 * MIN ? 0 : ms < 45 * MIN ? 1 : 2);

export const newMatrix = () => ({ rows: CTX_BUCKETS, cols: GAP_BUCKETS, counts: CTX_BUCKETS.map(() => GAP_BUCKETS.map(() => 0)), total: 0 });
export function addMatrix(into, from) {
  from.counts.forEach((r, i) => r.forEach((n, j) => { into.counts[i][j] += n; }));
  into.total += from.total;
}

// Locates each summary line among time-sorted real calls; marks the first call after it.
export function placeCompactions(calls, compactTs) {
  return compactTs.map((ts) => {
    let lo = 0, hi = calls.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (calls[mid].ts > ts) hi = mid; else lo = mid + 1; }
    const post = lo < calls.length ? calls[lo] : null;
    if (post) post.afterCompact = true;
    return { ts, pre: lo > 0 ? calls[lo - 1] : null, post };
  });
}

// Neighbour facts for cold-rewrite classification, taken before --since/dedupe filtering drops calls.
export function annotateNeighbours(calls) {
  calls.forEach((c, i) => {
    c.first = i === 0;
    c.prevTs = i ? calls[i - 1].ts : null;
    c.prevModel = i ? calls[i - 1].model : null;
    c.prevCtx = i ? calls[i - 1].context : 0;
    c.prevCache = i ? calls[i - 1].cw + calls[i - 1].cacheRead : 0;
  });
}

export const isColdRewrite = (c) => c.cw >= COLD_MIN_TOKENS && c.cw >= COLD_MIN_SHARE * c.context;

export function coldCause(c) {
  if (c.first) return 'session-start';
  if (c.afterCompact) return 'post-compaction';
  const gap = c.ts - c.prevTs;
  if (gap >= 60 * MIN) return 'gap>=60m';
  if (gap >= 5 * MIN) return 'gap 5-60m';
  if (c.model !== c.prevModel) return 'model-switch';
  return 'other';
}

export const newCold = () => Object.fromEntries(COLD_CAUSES.map((k) => [k, { calls: 0, tokens: 0, cost: 0, writeCost: 0 }]));
export function addCold(into, from) {
  for (const k of COLD_CAUSES) for (const f of ['calls', 'tokens', 'cost', 'writeCost']) into[k][f] += from[k][f];
}

// Per-transcript facts. `calls` are the retained calls (c.keep set); `raw` is every real call, time-sorted.
export function transcriptInsights({ raw, calls, placed, prices, tools }) {
  const matrix = newMatrix();
  for (const p of placed) {
    if (!p.pre) continue;
    matrix.counts[ctxBucket(p.pre.context)][gapBucket(p.ts - p.pre.ts)]++;
    matrix.total++;
  }
  const posts = new Set();
  for (const p of placed) if (p.post && p.post.keep) posts.add(p.post);
  const cold = newCold();
  for (const c of calls) {
    if (!isColdRewrite(c)) continue;
    const e = cold[coldCause(c)];
    e.calls++; e.tokens += c.cw; e.cost += callCost(c, prices); e.writeCost += writeCost(c, prices);
  }
  return {
    fixedLoad: raw.length && raw[0].keep ? raw[0].context : null,
    postCompactionStarts: [...posts].map((c) => c.context),
    matrix, cold, tools,
  };
}

export function workflowRuns(trs) {
  const runs = new Map();
  for (const t of trs) {
    if (t.kind !== 'sub' || !t.runId || !t.st.calls) continue;
    const k = t.project + '/' + t.sessionId + '/' + t.runId;
    (runs.get(k) || runs.set(k, { project: t.project, sessionId: t.sessionId, runId: t.runId, ts: [] }).get(k)).ts.push(t);
  }
  const list = [...runs.values()].map((r) => {
    const calls = r.ts.flatMap((t) => t.calls);
    const ctx = calls.map((c) => c.context).sort((a, b) => a - b);
    return {
      project: r.project, sessionId: r.sessionId, runId: r.runId, agents: r.ts.length, calls: calls.length,
      tokensRead: sum(calls, (c) => c.context), output: sum(calls, (c) => c.output),
      weightedCost: sum(r.ts, (t) => t.st.weightedCost), medianContext: pct(ctx, 0.5), p90Context: pct(ctx, 0.9),
    };
  }).sort((a, b) => b.weightedCost - a.weightedCost);
  const costs = list.map((r) => r.weightedCost).sort((a, b) => a - b);
  return { runCount: list.length, cost: sum(list, (r) => r.weightedCost), medianRunCost: pct(costs, 0.5), p90RunCost: pct(costs, 0.9), top10: list.slice(0, 10), runs: list };
}

export function mergeTools(into, tools) {
  for (const [name, e] of tools) {
    const x = into.get(name) || into.set(name, { bytes: 0, results: 0 }).get(name);
    x.bytes += e.bytes; x.results += e.results;
  }
}

export function topTools(map, n) {
  const total = sum([...map.values()], (e) => e.bytes);
  const top = [...map.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, n)
    .map(([tool, e]) => ({ tool, bytes: e.bytes, results: e.results, share: ratio(e.bytes, total) }));
  return { totalBytes: total, top };
}

export function fixedLoadReport(trs) {
  const groups = new Map();
  const main = [];
  const posts = [], mainPosts = [];
  for (const t of trs) {
    if (t.ins.fixedLoad !== null) {
      if (t.kind === 'main') main.push(t.ins.fixedLoad);
      else (groups.get(t.agentType) || groups.set(t.agentType, []).get(t.agentType)).push(t.ins.fixedLoad);
    }
    for (const x of t.ins.postCompactionStarts) { posts.push(x); if (t.kind === 'main') mainPosts.push(x); }
  }
  return {
    note: 'context of each transcript\'s first real call',
    main: summarize(main),
    byAgentType: [...groups.entries()].map(([agentType, v]) => ({ agentType, ...summarize(v) })).sort((a, b) => b.n - a.n || (a.agentType < b.agentType ? -1 : 1)),
    postCompactionStart: { main: summarize(mainPosts), all: summarize(posts) },
  };
}

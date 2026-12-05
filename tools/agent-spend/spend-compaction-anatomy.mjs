// v3 item 3: compaction anatomy per chair: context before the summary, first context after it, and the version that day.
import { MIN, dayOf, summarize, ratio } from './spend-stats.mjs';

// raw: every real call, time-sorted; placed: compactions located among them (spend-insights placeCompactions).
export function transcriptAnatomy(raw, placed) {
  const dayVersions = new Map();
  for (const c of raw) if (c.ver) (dayVersions.get(dayOf(c.ts)) || dayVersions.set(dayOf(c.ts), new Set()).get(dayOf(c.ts))).add(c.ver);
  return placed.map((p) => {
    const day = dayOf(p.ts);
    return {
      ts: new Date(p.ts).toISOString(), day,
      preContext: p.pre ? p.pre.context : null, postContext: p.post ? p.post.context : null,
      idleBeforeMinutes: p.pre ? (p.ts - p.pre.ts) / MIN : null,
      version: p.post?.ver ?? p.pre?.ver ?? null, versionsThatDay: [...(dayVersions.get(day) || [])].sort(),
    };
  });
}

// entries: every chair's anatomy entries. Medians use only compactions with a call on both sides.
export function anatomySummary(entries) {
  const both = entries.filter((e) => e.preContext !== null && e.postContext !== null);
  const group = (list) => {
    const pre = summarize(list.map((e) => e.preContext)), post = summarize(list.map((e) => e.postContext));
    return { n: list.length, medianPre: pre.median, p90Pre: pre.p90, medianPost: post.median, p90Post: post.p90, medianPostOverPre: ratio(post.median, pre.median) };
  };
  const byVersion = new Map();
  for (const e of both) (byVersion.get(e.version ?? '(absent)') || byVersion.set(e.version ?? '(absent)', []).get(e.version ?? '(absent)')).push(e);
  return {
    compactions: entries.length, withBothSides: both.length, withoutPreCall: entries.filter((e) => e.preContext === null).length,
    withoutPostCall: entries.filter((e) => e.postContext === null).length, ...group(both),
    byVersion: [...byVersion.entries()].map(([version, list]) => ({ version, ...group(list) })).sort((a, b) => b.n - a.n || (a.version < b.version ? -1 : 1)),
  };
}

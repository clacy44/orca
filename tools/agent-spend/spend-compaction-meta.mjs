// v4: what Claude Code itself records about each compaction (the compact_boundary system line), joined to the first real call after it.
// Privacy: numbers, enums, counts and array lengths only. No uuid, message text or tool name is kept.
import { summarize } from './spend-stats.mjs';

const numOrNull = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const lenOrNull = (v) => (Array.isArray(v) ? v.length : null);

export const isBoundary = (o) => o.type === 'system' && o.subtype === 'compact_boundary';

// o: parsed boundary line; ts: its timestamp (ms or NaN); ver: version already reduced to an enum string or null.
// Missing fields (older Claude Code versions) stay null.
export function parseBoundary(o, ts, ver) {
  const m = o.compactMetadata && typeof o.compactMetadata === 'object' ? o.compactMetadata : {};
  const pm = m.preservedMessages && typeof m.preservedMessages === 'object' ? m.preservedMessages : {};
  return {
    ts, ver,
    trigger: m.trigger === 'auto' || m.trigger === 'manual' ? m.trigger : 'other',
    preTokens: numOrNull(m.preTokens), postTokens: numOrNull(m.postTokens), durationMs: numOrNull(m.durationMs),
    preserved: lenOrNull(pm.uuids), allUuids: lenOrNull(pm.allUuids), tools: lenOrNull(m.preCompactDiscoveredTools),
  };
}

// raw: every real call of the transcript, time-sorted. Joins each boundary to the first call strictly after it.
export function transcriptMeta(raw, boundaries) {
  return boundaries.map((b) => {
    let lo = 0, hi = raw.length;
    if (!isNaN(b.ts)) while (lo < hi) { const mid = (lo + hi) >> 1; if (raw[mid].ts > b.ts) hi = mid; else lo = mid + 1; }
    else lo = raw.length;
    const post = lo < raw.length ? raw[lo] : null, pre = lo > 0 ? raw[lo - 1] : null;
    const first = post ? post.context : null;
    return { ...b, version: b.ver ?? post?.ver ?? pre?.ver ?? '(absent)', firstContext: first, reinjected: first !== null && b.postTokens !== null ? first - b.postTokens : null };
  });
}

const sm = (list, f) => summarize(list.map(f).filter((v) => v !== null));
export function groupMeta(list) {
  const f = (k) => { const s = sm(list, (e) => e[k]); return { n: s.n, median: s.median, p90: s.p90 }; };
  return {
    n: list.length, auto: list.filter((e) => e.trigger === 'auto').length, manual: list.filter((e) => e.trigger === 'manual').length,
    preTokens: f('preTokens'), postTokens: f('postTokens'), durationMs: f('durationMs'), preserved: f('preserved'), allUuids: f('allUuids'),
    discoveredTools: f('tools'), firstContext: f('firstContext'), reinjected: f('reinjected'),
  };
}

function groupBy(entries, keyOf) {
  const m = new Map();
  for (const e of entries) { const k = keyOf(e); (m.get(k) || m.set(k, []).get(k)).push(e); }
  return m;
}
const byCountThenKey = (a, b) => b.n - a.n || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

// Dedupes boundaries across (and within) transcripts after the join, by uuid OR timestamp key. When two copies match, the one
// joined to a later call wins; the first copy wins otherwise. Strips the keys, so none reach the output.
export function dedupeMeta(trs) {
  const seen = new Map();
  for (const t of trs) {
    const kept = [];
    for (const e of t.cmeta || []) {
      const hit = e.keys.map((k) => seen.get(k)).find(Boolean);
      let rec = hit;
      if (!hit || (hit.e.firstContext === null && e.firstContext !== null)) {
        if (hit) hit.e.dropped = true;
        rec = { e };
        kept.push(e);
      }
      for (const k of [...e.keys, ...(hit ? hit.e.keys : [])]) seen.set(k, rec);
    }
    t.cmeta = kept;
  }
  for (const t of trs) { t.cmeta = (t.cmeta || []).filter((e) => !e.dropped); for (const e of t.cmeta) delete e.keys; }
}

// trs: transcript records, each with .cmeta (entries). Main sessions top 10 by compaction count, agent types top 6.
export function compactionMetaReport(trs) {
  const all = trs.flatMap((t) => t.cmeta || []);
  const rows = (map, nameKey) => [...map.entries()].map(([key, list]) => ({ [nameKey]: key, key, ...groupMeta(list) })).sort(byCountThenKey).map(({ key, ...x }) => x);
  const sessions = new Map(), types = new Map();
  for (const t of trs) {
    if (!t.cmeta || !t.cmeta.length) continue;
    if (t.kind === 'main') sessions.set(t.project + '/' + t.sessionId, t.cmeta);
    else if (t.kind === 'sub') (types.get(t.agentType) || types.set(t.agentType, []).get(t.agentType)).push(...t.cmeta);
  }
  const sessionRows = [...sessions.entries()].map(([k, list]) => { const i = k.lastIndexOf('/'); return { project: k.slice(0, i), sessionId: k.slice(i + 1), key: k, ...groupMeta(list) }; }).sort(byCountThenKey).map(({ key, ...x }) => x);
  return {
    note: 'from Claude Code compact_boundary lines; reinjected = first call context after the boundary minus postTokens; counts and lengths only',
    ...groupMeta(all),
    byTrigger: rows(groupBy(all, (e) => e.trigger), 'trigger'),
    byVersion: rows(groupBy(all, (e) => e.version), 'version'),
    mainSessions: sessionRows.slice(0, 10), mainSessionsTotal: sessionRows.length,
    byAgentType: rows(types, 'agentType').slice(0, 6),
  };
}

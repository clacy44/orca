// v3 item 1: identity census per main session, and totals per transcript root (the lanes delta).
import { dayOf, isActive, ratio, sum } from './spend-stats.mjs';

const ABSENT = '(absent)';
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const bumpMap = (m, k, n = 1) => { m.set(k, (m.get(k) || 0) + n); };

// calls: retained real calls; synth: counted synthetic lines. Both carry ver, entry and cwd.
export function transcriptCensus(calls, synth) {
  const versionsByDay = {}, entrypoints = {}, models = new Map(), cwdN = new Map(); // models and cwds come from data: Maps
  for (const c of [...calls, ...synth]) {
    bump(versionsByDay[dayOf(c.ts)] ||= {}, c.ver ?? ABSENT);
    bump(entrypoints, c.entry ?? ABSENT);
    if (c.cwd) bumpMap(cwdN, c.cwd);
  }
  for (const c of calls) bumpMap(models, c.model);
  const spans = new Map();
  for (const [day, vs] of Object.entries(versionsByDay)) {
    for (const [version, n] of Object.entries(vs)) {
      const e = spans.get(version) || spans.set(version, { version, firstDay: day, lastDay: day, lines: 0 }).get(version);
      if (day < e.firstDay) e.firstDay = day;
      if (day > e.lastDay) e.lastDay = day;
      e.lines += n;
    }
  }
  const cwds = [...cwdN.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([cwd, lines]) => ({ cwd, lines }));
  const versionSpans = [...spans.values()].sort((a, b) => (a.firstDay < b.firstDay ? -1 : a.firstDay > b.firstDay ? 1 : a.version < b.version ? -1 : 1));
  return { cwds: cwds.slice(0, 5), cwdDistinct: cwds.length, entrypoints, models: Object.fromEntries(models), versionsByDay, versionSpans };
}

// Totals per scanned root. The home root is roots[0]; every other root is a lane, and lanesDelta is what the lanes add.
export function rootTotals(trs, roots, used) {
  const rows = new Map(used.map((root) => [root, { root, isHome: root === roots[0], mainSessions: 0, subTranscripts: 0, calls: 0, tokensRead: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, weightedCost: 0 }]));
  for (const t of trs) {
    const e = rows.get(t.root);
    if (!e || !isActive(t)) continue;
    if (t.kind === 'main') e.mainSessions++; else e.subTranscripts++;
    e.calls += t.st.calls; e.tokensRead += t.st.tokensRead; e.output += t.st.output;
    e.cacheWrite5m += t.st.cacheWrite5m; e.cacheWrite1h += t.st.cacheWrite1h; e.weightedCost += t.st.weightedCost;
  }
  const list = [...rows.values()];
  const cost = sum(list, (e) => e.weightedCost), tokens = sum(list, (e) => e.tokensRead);
  for (const e of list) { e.costShare = ratio(e.weightedCost, cost); e.tokenShare = ratio(e.tokensRead, tokens); }
  const lanes = list.filter((e) => !e.isHome);
  const lanesDelta = {
    roots: lanes.length, mainSessions: sum(lanes, (e) => e.mainSessions), subTranscripts: sum(lanes, (e) => e.subTranscripts),
    calls: sum(lanes, (e) => e.calls), tokensRead: sum(lanes, (e) => e.tokensRead), weightedCost: sum(lanes, (e) => e.weightedCost),
    costShare: ratio(sum(lanes, (e) => e.weightedCost), cost), tokenShare: ratio(sum(lanes, (e) => e.tokensRead), tokens),
  };
  return { home: roots[0] ?? null, roots: list, lanesDelta };
}

// Machine rollup over main-session censuses: chairs per version, entrypoint and model.
export function censusRollup(mains) {
  const versions = new Map(), entrypoints = {}, models = new Map();
  for (const t of mains) {
    for (const s of t.v3.census.versionSpans) {
      const e = versions.get(s.version) || versions.set(s.version, { version: s.version, chairs: 0, lines: 0, firstDay: s.firstDay, lastDay: s.lastDay }).get(s.version);
      e.chairs++; e.lines += s.lines;
      if (s.firstDay < e.firstDay) e.firstDay = s.firstDay;
      if (s.lastDay > e.lastDay) e.lastDay = s.lastDay;
    }
    for (const [k, n] of Object.entries(t.v3.census.entrypoints)) bump(entrypoints, k, n);
    for (const [k, n] of Object.entries(t.v3.census.models)) bumpMap(models, k, n);
  }
  return { chairs: mains.length, versions: [...versions.values()].sort((a, b) => (a.firstDay < b.firstDay ? -1 : a.firstDay > b.firstDay ? 1 : a.version < b.version ? -1 : 1)), entrypoints, models: Object.fromEntries(models) };
}

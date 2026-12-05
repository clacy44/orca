// Gathers the v3 facts: one record per transcript, then the machine-level sections and per-chair fields.
import { transcriptCensus, rootTotals, censusRollup } from './spend-census.mjs';
import { chairWrites, newWrites, addWrites, finishWrites } from './spend-chair-writes.mjs';
import { transcriptAnatomy, anatomySummary } from './spend-compaction-anatomy.mjs';
import { transcriptSynthetic, syntheticRollup, summarizeAfter } from './spend-synthetic-lines.mjs';
import { peakReport } from './spend-peaks.mjs';
import { thinkingReport } from './spend-thinking-output.mjs';
import { firstCallFacts, siblingCacheReport } from './spend-sibling-cache.mjs';
import { structuredOutputReport } from './spend-structured-output.mjs';
import { compactionMetaReport } from './spend-compaction-meta.mjs';
import { priceSensitivity } from './spend-sensitivity.mjs';
import { isActive } from './spend-stats.mjs';
import { METER_VERSION, V3_ITEMS, NOT_MEASURABLE } from './spend-v3-scope.mjs';

// raw: every real call (time-sorted, neighbour facts set); calls: retained; synth: counted synthetic lines.
export function transcriptV3({ kind, runId, raw, calls, placed, synth, so, prices }) {
  const v = { so };
  if (kind === 'main') {
    v.census = transcriptCensus(calls, synth);
    v.writes = chairWrites(calls, prices);
    v.anatomy = transcriptAnatomy(raw, placed);
    v.synthetic = transcriptSynthetic(raw, synth, prices);
  } else if (runId) v.first = firstCallFacts(raw);
  return v;
}

// Fields merged into a mainSessions row.
export function v3SessionFields(t) {
  const { events, ...syn } = t.v3.synthetic;
  return { root: t.root, census: t.v3.census, writes: finishWrites(t.v3.writes), compactionAnatomy: t.v3.anatomy, syntheticActivity: { ...syn, firstCallAfter: summarizeAfter(events) } };
}

export function v3Sections({ trs, prices, roots, used, workflows, machineCost, readMultipliers }) {
  const mains = trs.filter((t) => t.kind === 'main' && isActive(t)); // only chairs with activity in the --since window
  const writes = newWrites();
  for (const t of mains) addWrites(writes, t.v3.writes);
  return {
    meterVersion: METER_VERSION, scope: V3_ITEMS, notMeasurable: NOT_MEASURABLE,
    census: { ...rootTotals(trs, roots, used), ...censusRollup(mains) },
    chairWrites: finishWrites(writes),
    compactionAnatomy: anatomySummary(mains.flatMap((t) => t.v3.anatomy)),
    compactionMeta: compactionMetaReport(trs),
    syntheticActivity: syntheticRollup(mains),
    peaks: peakReport(trs, prices, workflows, machineCost),
    thinking: thinkingReport(trs),
    siblingCache: siblingCacheReport(trs),
    structuredOutput: structuredOutputReport(trs),
    priceSensitivity: priceSensitivity(trs, prices, readMultipliers),
  };
}

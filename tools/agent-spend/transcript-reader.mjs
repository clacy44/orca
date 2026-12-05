// Streams one transcript. Privacy: reads ids, model, usage numbers, timestamps, tool names, tool_result content
// LENGTHS, and structural fields (top-level flag booleans, content block type names, version/entrypoint/cwd).
// Message text, tool input and tool output are never kept.
import fs from 'node:fs';
import readline from 'node:readline';
import { num } from './spend-stats.mjs';
import { isBoundary, parseBoundary } from './spend-compaction-meta.mjs';

// JS string length (UTF-16 units), not encoded bytes: cheap and proportional.
export function resultLength(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const p of content) {
    if (typeof p === 'string') n += p.length;
    else if (p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string') n += p.text.length;
  }
  return n;
}

// Fixed-shape strings only: anything else is reported as '(other)'. '_' is excluded so no key can be '__proto__'.
const ENUM = /^[A-Za-z0-9.+-]{1,40}$/;
const enumOrNull = (v) => (typeof v === 'string' ? (ENUM.test(v) ? v : '(other)') : null);
const LINE_TYPES = new Set(['assistant', 'user', 'system']);
export const SYNTHETIC_CLASSES = ['api-error', 'virtual', 'meta', 'transcript-only', 'synthetic-model', 'zero-usage'];

// Synthetic-line class from top-level boolean flags and the model marker only, never from content.
function syntheticClass(o, model) {
  if (o.isApiErrorMessage === true) return 'api-error';
  if (o.isVirtual === true) return 'virtual';
  if (o.isMeta === true) return 'meta';
  if (o.isVisibleInTranscriptOnly === true) return 'transcript-only';
  return model === '<synthetic>' ? 'synthetic-model' : 'zero-usage';
}

function usageRecord(m, u, ts, o) {
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  const total = num(u.cache_creation_input_tokens);
  let w5 = total, w1 = 0;
  if (cc && (cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null)) {
    w5 = num(cc.ephemeral_5m_input_tokens); w1 = num(cc.ephemeral_1h_input_tokens);
  }
  const input = num(u.input_tokens), cr = num(u.cache_read_input_tokens), output = num(u.output_tokens);
  const model = typeof m.model === 'string' ? m.model : 'unknown';
  const synthetic = model === '<synthetic>' || (input === 0 && output === 0 && cr === 0 && total === 0);
  const td = u.output_tokens_details && typeof u.output_tokens_details === 'object' ? u.output_tokens_details.thinking_tokens : null;
  return {
    id: m.id, model, ts, input, output, cacheRead: cr, w5, w1, cw: total, context: input + total + cr, synthetic,
    ver: enumOrNull(o.version), entry: enumOrNull(o.entrypoint), cwd: typeof o.cwd === 'string' ? o.cwd.slice(0, 200) : null,
    think: typeof td === 'number' && isFinite(td) ? td : null, hasThinking: false,
    cls: synthetic ? syntheticClass(o, model) : null, ltype: LINE_TYPES.has(o.type) ? o.type : 'other', hasReq: typeof o.requestId === 'string',
  };
}

// seenToolIds / seenUseIds / seenCompacts are shared across transcripts so resumed copies do not double-count tool output,
// retries or compaction summaries. A summary line is the same line when its uuid or its timestamp was already seen
// (INFERRED: a resumed copy keeps the original line's uuid and timestamp, the same assumption the message-id dedupe makes).
// If the file cannot be read to the end, everything this call added to the shared sets is removed again before the error
// is rethrown, so a skipped file leaves no trace in later files' dedupe.
export async function readTranscript(file, sinceMs, seenToolIds = new Set(), seenUseIds = new Set(), seenCompacts = new Set()) {
  const added = [];
  const track = (set, key) => { set.add(key); added.push([set, key]); };
  try {
    return await readInto(file, sinceMs, seenToolIds, seenUseIds, seenCompacts, track);
  } catch (e) {
    for (const [set, key] of added) set.delete(key);
    throw e;
  }
}

async function readInto(file, sinceMs, seenToolIds, seenUseIds, seenCompacts, track) {
  const byId = new Map();
  const synthNoId = [];
  const idName = new Map();
  const tools = new Map();
  const compactTs = [], boundaries = [];
  const thinkIds = new Set();
  let compactions = 0, structuredOutput = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const hasUsage = line.includes('"usage"');
    const hasCompact = line.includes('isCompactSummary');
    const hasTool = line.includes('tool_result') || line.includes('tool_use');
    const hasBoundary = line.includes('compact_boundary');
    if (!hasUsage && !hasCompact && !hasTool && !hasBoundary) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    if (hasBoundary && isBoundary(o)) {
      // Not deduped here: analyze() dedupes after the join to the next call, so a resumed copy cannot steal the boundary
      // from the copy that has the call after it. keys: uuid and timestamp, the same OR rule the summary lines use.
      if (isNaN(ts) || ts >= sinceMs) {
        const keys = [];
        if (typeof o.uuid === 'string') keys.push('b:' + o.uuid);
        if (typeof o.timestamp === 'string') keys.push('bt:' + o.timestamp);
        boundaries.push({ ...parseBoundary(o, ts, enumOrNull(o.version)), keys });
      }
      continue;
    }
    const m = o.message;
    const u = m && typeof m === 'object' ? m.usage : null;
    if (u && typeof u === 'object') {
      if (!isNaN(ts)) {
        if (typeof m.id === 'string') byId.set(m.id, usageRecord(m, u, ts, o));
        else { const r = usageRecord(m, u, ts, o); if (r.synthetic) synthNoId.push(r); }
      }
    } else if (o.isCompactSummary === true) {
      if (isNaN(ts) || ts >= sinceMs) {
        const ukey = typeof o.uuid === 'string' ? 'u:' + o.uuid : null;
        const tkey = typeof o.timestamp === 'string' ? 't:' + o.timestamp : null;
        if (!((ukey && seenCompacts.has(ukey)) || (tkey && seenCompacts.has(tkey)))) {
          if (ukey) track(seenCompacts, ukey);
          if (tkey) track(seenCompacts, tkey);
          compactions++;
          if (!isNaN(ts)) compactTs.push(ts);
        }
      }
    }
    if (!(hasTool || hasUsage) || !m || typeof m !== 'object' || !Array.isArray(m.content)) continue;
    for (const it of m.content) {
      if (!it || typeof it !== 'object') continue;
      if (it.type === 'thinking' || it.type === 'redacted_thinking') {
        if (typeof m.id === 'string') thinkIds.add(m.id);
      } else if (it.type === 'tool_use') {
        if (typeof it.id === 'string' && typeof it.name === 'string') {
          idName.set(it.id, it.name.slice(0, 80));
          if (it.name === 'StructuredOutput' && !(ts < sinceMs) && !seenUseIds.has(it.id)) { track(seenUseIds, it.id); structuredOutput++; }
        }
      } else if (it.type === 'tool_result') {
        if (!isNaN(ts) && ts < sinceMs) continue;
        const tid = typeof it.tool_use_id === 'string' ? it.tool_use_id : null;
        if (tid) { if (seenToolIds.has(tid)) continue; track(seenToolIds, tid); }
        const name = (tid && idName.get(tid)) || '(unmapped)';
        const e = tools.get(name) || tools.set(name, { bytes: 0, results: 0 }).get(name);
        e.bytes += resultLength(it.content); e.results++;
      }
    }
  }
  const synthInfo = (r, key) => ({ key, ts: r.ts, cls: r.cls, ltype: r.ltype, hasReq: r.hasReq, ver: r.ver, entry: r.entry, cwd: r.cwd });
  const calls = [], synthetic = synthNoId.map((r) => synthInfo(r, null));
  for (const r of byId.values()) {
    if (r.synthetic) synthetic.push(synthInfo(r, r.id));
    else { r.hasThinking = thinkIds.has(r.id); calls.push(r); }
  }
  compactTs.sort((a, b) => a - b);
  return { calls, synthetic, compactions, compactTs, boundaries, tools, structuredOutput };
}

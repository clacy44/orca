// Gate-1 repair tests: cross-file compaction dedupe, window-scoped counts, duplicate roots, unreadable files,
// --since strictness, trailing synthetic bursts, and keys that come from data ('__proto__').
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { analyze, defaultRoots, parseSince, render, renderBrief } from './agent-spend.mjs';
import { NOW, SID, ts, U, write, main, sub, call, synthetic } from './spend-test-fixtures.mjs';
import { fixtureDir } from './spend-v3-fixtures.mjs';

const S = 'claude-sonnet-4';
const SID2 = '22222222-2222-2222-2222-222222222222';
const sumLine = (t, uuid) => JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: t, ...(uuid ? { uuid } : {}), message: { role: 'user', content: 'x' } });
const sumOf = (r, f) => r.mainSessions.reduce((s, x) => s + x[f], 0);

async function twoCopies(dir, line2) {
  write(main(dir, SID), [call('a', S, U(10, 1), ts(0)), sumLine(ts(5), 'u-1'), call('b', S, U(10, 1), ts(10))]);
  write(main(dir, SID2), [call('a', S, U(10, 1), ts(0)), line2, call('b', S, U(10, 1), ts(10))]);
  return analyze({ roots: [dir], now: NOW });
}

for (const [name, line2] of [['same uuid and timestamp', sumLine(ts(5), 'u-1')], ['same timestamp, different uuid', sumLine(ts(5), 'u-2')], ['same uuid, no usable timestamp match', sumLine(ts(6), 'u-1')]]) {
  test(`resumed copies: a compaction summary is counted once (${name})`, async () => {
    const r = await twoCopies(fixtureDir('repair-compact-' + name.replace(/\W+/g, '-')), line2);
    assert.equal(r.machine.calls, 2);
    assert.equal(r.machine.compactions, 1);
    assert.equal(r.compactionTriggers.total, 1);
    assert.equal(r.compactionAnatomy.compactions, 1);
    assert.equal(sumOf(r, 'compactions'), 1);
    assert.equal(r.fixedLoad.postCompactionStart.all.n, 1);
    assert.equal(r.census.chairs, 1, 'the copy owns no calls and no compaction, so it is not a chair');
  });
}

test('distinct compaction summaries (different uuid and timestamp) are both counted', async () => {
  const r = await twoCopies(fixtureDir('repair-compact-distinct'), sumLine(ts(7), 'u-9'));
  assert.equal(r.machine.compactions, 2);
});

test('window scope: old sessions and their subagents are not counted as chairs, transcripts or StructuredOutput agents', async () => {
  const dir = fixtureDir('repair-window');
  write(main(dir, SID), [call('n1', S, U(10, 1), ts(0))]);
  const old = (i) => `${String(i).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
  for (let i = 0; i < 5; i++) {
    write(main(dir, old(i)), [call('o' + i, S, U(10, 1), ts(0, '2026-01-10T10:00:00Z'))]);
    sub(dir, ['agent-1.jsonl'], [call('os' + i, S, U(10, 1), ts(0, '2026-01-10T10:00:00Z'))], 'Explore', old(i));
  }
  sub(dir, ['agent-1.jsonl'], [call('osc', S, U(10, 1), ts(0, '2026-01-10T10:00:00Z'))], 'Explore', SID); // old subagent of the active chair
  const r = await analyze({ roots: [dir], since: '7d', now: NOW });
  assert.equal(r.mainSessions.length, 1);
  assert.equal(r.census.chairs, 1);
  assert.equal(r.census.roots[0].mainSessions, 1);
  assert.equal(r.census.roots[0].subTranscripts, 0);
  assert.equal(r.mainSessions[0].subagentTranscripts, 0);
  assert.equal(r.structuredOutput.agents, 0);
  assert.deepEqual(r.structuredOutput.histogram, { 0: 0, 1: 0, 2: 0, 3: 0, '4+': 0 });
  assert.ok(r.byAgentType.every((t) => t.transcripts === 0), 'no old subagent type is counted');
  assert.ok(!/6 chairs/.test(renderBrief(r)));
});

test('window scope: a subagent with only an in-window StructuredOutput block is still counted as an agent', async () => {
  const dir = fixtureDir('repair-window-so');
  write(main(dir, SID), [call('n1', S, U(10, 1), ts(0))]);
  const so = JSON.stringify({ type: 'assistant', timestamp: ts(1), message: { id: 'so1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'StructuredOutput', input: {} }] } });
  sub(dir, ['agent-1.jsonl'], [call('os', S, U(10, 1), ts(0, '2026-01-10T10:00:00Z')), so], 'Plan', SID);
  const r = await analyze({ roots: [dir], since: '7d', now: NOW });
  assert.equal(r.structuredOutput.agents, 1);
  assert.deepEqual(r.structuredOutput.histogram, { 0: 0, 1: 1, 2: 0, 3: 0, '4+': 0 });
});

test('defaultRoots: duplicate roots collapse (lane CLAUDE_CONFIG_DIR, win32 case and trailing separator)', () => {
  const home = fixtureDir('repair-roots');
  const laneDir = path.join(home, '.config', 'orca', 'claude-lanes', 'L1');
  fs.mkdirSync(path.join(laneDir, 'projects'), { recursive: true });
  const roots = defaultRoots(home, 'linux', { CLAUDE_CONFIG_DIR: laneDir });
  assert.equal(new Set(roots).size, roots.length);
  assert.equal(roots.filter((r) => r === path.join(laneDir, 'projects')).length, 1);
  assert.equal(defaultRoots(home, 'linux', { CLAUDE_CONFIG_DIR: path.join(home, '.claude') + '/' })[0], path.join(home, '.claude', 'projects'));
  const win = defaultRoots('C:\\Users\\dev', 'win32', { CLAUDE_CONFIG_DIR: 'c:\\users\\dev\\.claude\\' });
  assert.equal(win.length, 2);
  assert.equal(win[0], 'C:\\Users\\dev\\.claude\\projects');
});

test('analyze: caller-supplied duplicate --root values are scanned once', async () => {
  const dir = fixtureDir('repair-dup-root');
  write(main(dir), [call('a', S, U(10, 1), ts(0)), sumLine(ts(1), 'u-1')]);
  const r = await analyze({ roots: [dir, dir + '/', dir + '/.'], now: NOW });
  assert.equal(r.transcriptsScanned, 1);
  assert.equal(r.machine.compactions, 1);
  assert.equal(r.census.chairs, 1);
  assert.equal(r.rootsScanned.length, 1);
});

test('an unreadable transcript is skipped and reported, not fatal', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, async () => {
  const dir = fixtureDir('repair-unreadable');
  write(main(dir, SID), [call('a', S, U(10, 1), ts(0))]);
  const bad = main(dir, SID2);
  write(bad, [call('b', S, U(10, 1), ts(1)), sumLine(ts(2), 'u-bad')]);
  fs.chmodSync(bad, 0);
  try {
    const r = await analyze({ roots: [dir], now: NOW });
    assert.equal(r.machine.calls, 1);
    assert.equal(r.machine.compactions, 0);
    assert.equal(r.unreadable.length, 1);
    assert.equal(r.unreadableTranscripts, 1);
    assert.deepEqual(r.unreadableCodes, { EACCES: 1 });
    assert.equal(r.unreadable[0].file, path.basename(bad));
    assert.ok(render(r).includes('unreadable transcripts: 1 (EACCES: 1)'));
    assert.ok(renderBrief(r).includes('unreadable transcripts: 1 (EACCES: 1)'));
  } finally { fs.chmodSync(bad, 0o644); }
});

test('--since accepts Nd and ISO dates only; a bare number is rejected', () => {
  assert.throws(() => parseSince('7', NOW), /bad --since value/);
  assert.throws(() => parseSince('0', NOW), /bad --since value/);
  assert.throws(() => parseSince('yesterday', NOW), /bad --since value/);
  assert.throws(() => parseSince('2026-13-45', NOW), /bad --since value/);
  assert.equal(parseSince('7d', NOW), NOW - 7 * 86400000);
  assert.equal(parseSince('2026-06-01', NOW), Date.parse('2026-06-01'));
  assert.equal(parseSince('2026-06-01T10:00:00Z', NOW), Date.parse('2026-06-01T10:00:00Z'));
  assert.equal(parseSince('2026-06-01T10:00:00+02:00', NOW), Date.parse('2026-06-01T10:00:00+02:00'));
});

test('bursts: synthetic lines after the last real call, or with no real call at all, are a burst', async () => {
  const a = fixtureDir('repair-burst-trailing');
  write(main(a), [call('c', S, U(10, 1), ts(0)), synthetic('s1', ts(1)), synthetic('s2', ts(2))]);
  const ra = await analyze({ roots: [a], now: NOW });
  assert.equal(ra.syntheticActivity.bursts, 1);
  assert.equal(ra.syntheticActivity.total, 2);
  const b = fixtureDir('repair-burst-only');
  write(main(b), [synthetic('s1', ts(1)), synthetic('s2', ts(2))]);
  const rb = await analyze({ roots: [b], now: NOW });
  assert.equal(rb.syntheticActivity.bursts, 1);
  const c = fixtureDir('repair-burst-mid-and-end');
  write(main(c), [call('c0', S, U(10, 1), ts(0)), synthetic('s1', ts(1)), call('c1', S, U(10, 1), ts(2)), synthetic('s2', ts(3))]);
  const rc = await analyze({ roots: [c], now: NOW });
  assert.equal(rc.syntheticActivity.bursts, 2);
});

test("data-derived keys: a model or cwd named '__proto__' is counted and does not touch Object.prototype", async () => {
  const dir = fixtureDir('repair-proto');
  const line = (id, model, t, extra) => JSON.stringify({ type: 'assistant', timestamp: t, ...extra, message: { id, model, role: 'assistant', content: [], usage: U(100, 10) } });
  write(main(dir), [line('p1', '__proto__', ts(0), { cwd: '__proto__' }), line('p2', S, ts(1), {})]);
  const r = await analyze({ roots: [dir], now: NOW });
  assert.equal(({}).calls, undefined);
  assert.equal(Object.getPrototypeOf(r.machine.modelShares), Object.prototype);
  assert.ok(Object.prototype.hasOwnProperty.call(r.machine.modelShares, '__proto__'));
  const shares = Object.values(r.machine.modelShares).reduce((s, e) => s + e.tokenShare, 0);
  assert.ok(Math.abs(shares - 1) < 1e-9, 'token shares sum to 1');
  assert.equal(r.machine.modelShares['__proto__'].calls, 1);
  assert.equal(r.mainSessions[0].census.cwds[0].cwd, '__proto__');
  assert.equal(r.mainSessions[0].census.models['__proto__'], 1);
  assert.equal(r.mainSessions[0].modelMix['__proto__'], 1);
  assert.doesNotThrow(() => render(r));
});

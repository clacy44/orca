// v3 tests, items 1 and 3: identity census (roots, versions per day) and compaction anatomy.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { analyze } from './agent-spend.mjs';
import { NOW, SECRET, SID, ts, U, write, main, sub, summary, call } from './spend-test-fixtures.mjs';
import { fixtureDir, callV3 } from './spend-v3-fixtures.mjs';

const S = 'claude-sonnet-4', O = 'claude-opus-4';
const D2 = '2026-06-09T10:00:00Z';
const SID2 = '22222222-2222-2222-2222-222222222222';

test('census: project, cwd, versions per day, entrypoint, models, root, and per-root totals with the lanes delta', async () => {
  const dir = fixtureDir('census');
  const home = path.join(dir, 'home', 'projects'), lane = path.join(dir, 'lane', 'projects');
  write(main(home), [
    callV3('a1', O, U(1000, 10), ts(0, D2), { version: '2.1.309', cwd: '/work/alpha', entrypoint: 'cli' }),
    callV3('a2', S, U(1000, 10), ts(5, D2), { version: '2.1.309', cwd: '/work/alpha', entrypoint: 'cli' }),
    callV3('a3', O, U(1000, 10), ts(0), { version: '2.1.310', cwd: '/work/beta', entrypoint: 'cli' }),
    callV3('a4', O, U(1000, 10), ts(1), { version: 'not a version!', entrypoint: 'cli' }),
    callV3('a5', O, U(1000, 10), ts(2), {}), // no version, entrypoint or cwd at all
  ]);
  write(main(lane, SID2), [callV3('b1', S, U(500, 5), ts(0), { version: '2.1.310', cwd: '/work/lane', entrypoint: 'sdk-cli' })]);
  sub(lane, ['agent-1.jsonl'], [call('s1', S, U(100, 1), ts(1))], 'Explore', SID2);
  const r = await analyze({ roots: [home, lane], now: NOW });
  const a = r.mainSessions.find((s) => s.sessionId === SID), b = r.mainSessions.find((s) => s.sessionId === SID2);
  assert.equal(a.root, home);
  assert.equal(b.root, lane);
  assert.deepEqual(a.census.versionsByDay, { '2026-06-09': { '2.1.309': 2 }, '2026-06-10': { '2.1.310': 1, '(other)': 1, '(absent)': 1 } });
  assert.deepEqual(a.census.versionSpans.map((v) => [v.version, v.firstDay, v.lastDay, v.lines]), [['2.1.309', '2026-06-09', '2026-06-09', 2], ['(absent)', '2026-06-10', '2026-06-10', 1], ['(other)', '2026-06-10', '2026-06-10', 1], ['2.1.310', '2026-06-10', '2026-06-10', 1]]);
  assert.deepEqual(a.census.cwds, [{ cwd: '/work/alpha', lines: 2 }, { cwd: '/work/beta', lines: 1 }]);
  assert.equal(a.census.cwdDistinct, 2);
  assert.deepEqual(a.census.entrypoints, { cli: 4, '(absent)': 1 });
  assert.deepEqual(a.census.models, { [O]: 4, [S]: 1 });
  assert.deepEqual(b.census.entrypoints, { 'sdk-cli': 1 });
  const [h, l] = r.census.roots;
  assert.equal(h.root, home); assert.equal(h.isHome, true);
  assert.equal(l.root, lane); assert.equal(l.isHome, false);
  assert.equal(h.mainSessions, 1); assert.equal(l.mainSessions, 1); assert.equal(l.subTranscripts, 1);
  assert.equal(h.calls + l.calls, r.machine.calls);
  assert.ok(Math.abs(h.weightedCost + l.weightedCost - r.machine.weightedCost) < 1e-9);
  assert.equal(r.census.lanesDelta.roots, 1);
  assert.equal(r.census.lanesDelta.calls, l.calls);
  assert.ok(Math.abs(r.census.lanesDelta.costShare - l.weightedCost / r.machine.weightedCost) < 1e-9);
  assert.equal(r.census.chairs, 2);
  assert.deepEqual(r.census.entrypoints, { cli: 4, '(absent)': 1, 'sdk-cli': 1 });
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('compaction anatomy: pre context, first context after, the version on that day', async () => {
  const dir = fixtureDir('anatomy');
  const ctx = (n) => U(1, 1, n - 1);
  write(main(dir), [
    callV3('c0', S, ctx(400000), ts(0), { version: '2.1.309' }),
    callV3('c1', S, ctx(420000), ts(10), { version: '2.1.309' }),
    summary(ts(14)),
    callV3('c2', S, ctx(60000), ts(15), { version: '2.1.310' }), // upgraded the same day
    callV3('c3', S, ctx(90000), ts(30), { version: '2.1.310' }),
    summary(ts(1500)),                                            // next UTC day
    callV3('c4', S, ctx(50000), ts(1501), { version: '2.1.310' }),
    summary(ts(1600)),                                            // no call after it
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  const an = r.mainSessions[0].compactionAnatomy;
  assert.equal(an.length, 3);
  assert.deepEqual([an[0].preContext, an[0].postContext, an[0].idleBeforeMinutes, an[0].version, an[0].day], [420000, 60000, 4, '2.1.310', '2026-06-10']);
  assert.deepEqual(an[0].versionsThatDay, ['2.1.309', '2.1.310']);
  assert.deepEqual([an[1].preContext, an[1].postContext, an[1].day], [90000, 50000, '2026-06-11']);
  assert.deepEqual(an[1].versionsThatDay, ['2.1.310']);
  assert.deepEqual([an[2].preContext, an[2].postContext], [50000, null]);
  const s = r.compactionAnatomy;
  assert.equal(s.compactions, 3);
  assert.equal(s.withBothSides, 2);
  assert.equal(s.withoutPostCall, 1);
  assert.equal(s.medianPre, 90000);
  assert.equal(s.medianPost, 50000);
  assert.deepEqual(s.byVersion.map((v) => [v.version, v.n]), [['2.1.310', 2]]);
  assert.equal(r.fixedLoad.postCompactionStart.main.n, 2); // v2 figure is untouched
});

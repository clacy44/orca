// v4 tests: compact_boundary parsing, dedupe, the join to the first call after, privacy, --brief budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderBrief, render } from './agent-spend.mjs';
import { SECRET, ts, U, write, run, main, sub, summary, buildRichFixture } from './spend-test-fixtures.mjs';
import { callV3 } from './spend-v3-fixtures.mjs';

const ROOT = process.env.METER_V4_FIXTURES || '/tmp/claude-1000/meter-v4-fixtures';
function fixtureDir(name) {
  let base = ROOT;
  try { fs.mkdirSync(base, { recursive: true }); } catch { base = path.join(os.tmpdir(), 'meter-v4-fixtures'); }
  const d = path.join(base, name);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const S = 'claude-sonnet-4';
const ctx = (n) => U(1, 1, n - 1);
const UUID_MARK = 'UUID_MARKER_c41d7e';
const boundary = (t, meta, extra = {}) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: t, uuid: UUID_MARK + '-b-' + t, content: SECRET, compactMetadata: meta, ...extra });
const full = (o = {}) => ({
  trigger: 'auto', preTokens: 190000, postTokens: 20000, cumulativeDroppedTokens: 5, durationMs: 4000,
  preCompactDiscoveredTools: ['a' + SECRET, 'b', 'c'], preCompactArtifactReadVersions: [SECRET],
  preservedSegment: { headUuid: UUID_MARK + 'h', anchorUuid: UUID_MARK + 'a', tailUuid: UUID_MARK + 't' },
  preservedMessages: { anchorUuid: UUID_MARK + 'n', uuids: [UUID_MARK + '1', UUID_MARK + '2'], allUuids: [UUID_MARK + '1', UUID_MARK + '2', UUID_MARK + '3', UUID_MARK + '4'] }, ...o,
});

test('compact_boundary: all fields parsed, missing fields tolerated, join and reinjected arithmetic', async () => {
  const dir = fixtureDir('parse');
  write(main(dir), [
    callV3('c0', S, ctx(190000), ts(0), { version: '2.1.310' }),
    boundary(ts(1), full()), summary(ts(1)),
    callV3('c1', S, ctx(221000), ts(2), { version: '2.1.310' }),
    boundary(ts(10), { trigger: 'manual', postTokens: 30000 }, { version: '2.1.309' }), // older version: most fields absent
    callV3('c2', S, ctx(50000), ts(11), { version: '2.1.311' }),
    boundary(ts(20), { trigger: SECRET }),                                                 // unknown trigger, no call after
    boundary(ts(30), undefined),                                                           // no metadata object at all
  ]);
  const r = await run(dir);
  const m = r.compactionMeta;
  assert.equal(m.n, 4);
  assert.equal(m.auto, 1); assert.equal(m.manual, 1);
  assert.deepEqual(m.byTrigger.map((g) => [g.trigger, g.n]), [['other', 2], ['auto', 1], ['manual', 1]]);
  const auto = m.byTrigger.find((g) => g.trigger === 'auto');
  assert.deepEqual([auto.preTokens.median, auto.postTokens.median, auto.durationMs.median, auto.preserved.median, auto.allUuids.median, auto.discoveredTools.median], [190000, 20000, 4000, 2, 4, 3]);
  assert.equal(auto.firstContext.median, 221000);
  assert.equal(auto.reinjected.median, 201000);
  const man = m.byTrigger.find((g) => g.trigger === 'manual');
  assert.equal(man.preTokens.n, 0); assert.equal(man.preserved.n, 0); assert.equal(man.reinjected.median, 20000);
  assert.equal(m.firstContext.n, 2);   // the last two boundaries have no call after
  assert.equal(m.reinjected.n, 2);
  assert.deepEqual(m.byVersion.map((g) => [g.version, g.n]).sort(), [['2.1.309', 1], ['2.1.310', 1], ['2.1.311', 2]]);
  assert.equal(m.byVersion.find((g) => g.version === '2.1.309').reinjected.median, 20000);
  assert.equal(m.mainSessions.length, 1);
  assert.equal(m.mainSessions[0].n, 4);
});

test('compact_boundary: deduplicated across files by uuid; per session and per agent type', async () => {
  const dir = fixtureDir('dedupe');
  const b = boundary(ts(1), full());
  write(main(dir), [callV3('a', S, ctx(100000), ts(0)), b, callV3('b', S, ctx(40000), ts(2))]);
  write(main(dir, '22222222-2222-2222-2222-222222222222'), [callV3('a', S, ctx(100000), ts(0)), b, callV3('b', S, ctx(40000), ts(2)), boundary(ts(5), full({ trigger: 'manual' })), callV3('d', S, ctx(60000), ts(6))]);
  sub(dir, ['agent-1.jsonl'], [callV3('s1', S, ctx(10000), ts(0)), boundary(ts(3), full({ postTokens: 5000 }), { uuid: UUID_MARK + '-sub' }), callV3('s2', S, ctx(12000), ts(4))], 'Explore');
  const m = (await run(dir)).compactionMeta;
  assert.equal(m.n, 3); // shared boundary counted once
  assert.equal(m.mainSessions.reduce((s, g) => s + g.n, 0), 2);
  assert.deepEqual(m.byAgentType.map((g) => [g.agentType, g.n, g.reinjected.median]), [['Explore', 1, 7000]]);
});

test('compact_boundary: no uuid, text or tool name in --json, full text or --brief', async () => {
  const dir = fixtureDir('privacy');
  write(main(dir), [callV3('a', S, ctx(100000), ts(0)), boundary(ts(1), full()), summary(ts(1)), callV3('b', S, ctx(40000), ts(2))]);
  const r = await run(dir);
  for (const out of [JSON.stringify(r), render(r), renderBrief(r)]) {
    assert.ok(!out.includes(SECRET)); assert.ok(!out.includes(UUID_MARK));
  }
  assert.ok(render(r).includes('compaction meta recorded by Claude Code'));
});

test('--brief carries one compaction meta line and stays under 2,900 chars', async () => {
  const dir = fixtureDir('brief');
  buildRichFixture(dir, 20);
  for (let i = 0; i < 20; i++) {
    const f = main(dir, `${String(i).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`, '-home-ubuntu-some-very-long-project-directory-name-' + i);
    fs.appendFileSync(f, boundary(ts(400 + i), full()) + '\n' + callV3('q' + i, S, ctx(30000), ts(401 + i)) + '\n');
  }
  const r = await run(dir);
  const b = renderBrief(r);
  assert.ok(b.length < 2900, 'len ' + b.length);
  const line = b.split('\n').filter((l) => l.startsWith('compaction meta: '));
  assert.equal(line.length, 1);
  assert.equal(line[0], 'compaction meta: n 20 (auto 20 manual 0) post med 20.0k preserved med 2 reinjected med 10.0k');
  assert.ok(b.includes('top runs:'));
  console.log('# fixture brief line: ' + line[0]);
});

test('join is strictly after: a call at the same instant as the boundary does not join', async () => {
  const dir = fixtureDir('same-instant');
  write(main(dir), [callV3('a', S, ctx(100000), ts(0)), boundary(ts(1), full()), callV3('same', S, ctx(77000), ts(1)), callV3('b', S, ctx(40000), ts(2))]);
  const m = (await run(dir)).compactionMeta;
  assert.equal(m.firstContext.median, 40000);
  assert.equal(m.reinjected.median, 20000);
});

test('resumed copy: the boundary stays with the copy that has a call after it, whichever file is read first', async () => {
  const dir = fixtureDir('resumed');
  const b = boundary(ts(1), full());
  // 11111... is read first and holds the boundary as its last line; 22222... holds the same boundary and the call after it.
  write(main(dir), [callV3('a', S, ctx(100000), ts(0)), b]);
  write(main(dir, '22222222-2222-2222-2222-222222222222'), [callV3('a', S, ctx(100000), ts(0)), b, callV3('b', S, ctx(40000), ts(2))]);
  const m = (await run(dir)).compactionMeta;
  assert.equal(m.n, 1);
  assert.equal(m.firstContext.n, 1);
  assert.equal(m.reinjected.median, 20000);
  assert.equal(m.mainSessions.length, 1);
  assert.ok(!JSON.stringify(m).includes(UUID_MARK));
  // same timestamp with a different uuid is the same compaction (uuid OR timestamp rule)
  write(main(dir, '33333333-3333-3333-3333-333333333333'), [boundary(ts(1), full(), { uuid: 'other' })]);
  assert.equal((await run(dir)).compactionMeta.n, 1);
});

test('empty groups print "-", negative values print through fmtN', async () => {
  const dir = fixtureDir('empty');
  write(main(dir), [callV3('a', S, ctx(100000), ts(0)), boundary(ts(1), { trigger: 'manual' }), callV3('b', S, ctx(40000), ts(2)), boundary(ts(5), { postTokens: 45000 }), callV3('c', S, ctx(40000), ts(6))]);
  const r = await run(dir);
  assert.ok(renderBrief(r).includes('compaction meta: n 2 (auto 0 manual 1) post med 45.0k preserved med - reinjected med -5.0k'));
  const m = JSON.stringify(r.compactionMeta);
  assert.ok(m.includes('-5000'));
  assert.ok(render(r).includes('-5.0k'));
  const lone = fixtureDir('empty2');
  write(main(lone), [callV3('a', S, ctx(100000), ts(0)), boundary(ts(1), { trigger: 'auto' })]);
  assert.ok(renderBrief(await run(lone)).includes('post med - preserved med - reinjected med -'));
});

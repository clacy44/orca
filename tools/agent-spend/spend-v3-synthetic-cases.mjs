// v3 test, item 4: synthetic lines per main session per day (structural classes) and the first call after a burst or gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, render } from './agent-spend.mjs';
import { NOW, SECRET, ts, U, write, main, call } from './spend-test-fixtures.mjs';
import { fixtureDir, callV3 } from './spend-v3-fixtures.mjs';

const S = 'claude-sonnet-4';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const syn = (id, t, top = {}, model = '<synthetic>') => callV3(id, model, U(0, 0), t, { weirdKey: SECRET, ...top });

test('synthetic lines are classified by flags and model marker only, per session and per day', async () => {
  const dir = fixtureDir('synthetic-classes');
  write(main(dir), [
    call('r1', S, U(10, 1), ts(0)),
    syn('s1', ts(1), { isApiErrorMessage: true, requestId: 'req_x' }),
    syn('s2', ts(2)),
    syn('s3', ts(3), { isMeta: true }, S),
    syn('s4', ts(4), {}, S),
    syn('s5', ts(5), { isVirtual: true, type: 'user' }),
    syn('s6', ts(1500), { isVisibleInTranscriptOnly: true }),
    syn('s7', ts(1501), { isApiErrorMessage: true, isMeta: true }), // the API-error flag wins
    syn('s7', ts(1501), { isApiErrorMessage: true, isMeta: true }), // streamed duplicate counts once
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  const s = r.mainSessions[0];
  assert.equal(s.syntheticLines, 7);
  assert.deepEqual(s.syntheticActivity.byDay, {
    '2026-06-10': { 'api-error': 1, 'synthetic-model': 1, meta: 1, 'zero-usage': 1, virtual: 1 },
    '2026-06-11': { 'transcript-only': 1, 'api-error': 1 },
  });
  assert.deepEqual(r.syntheticActivity.byClass, { 'api-error': 2, 'synthetic-model': 1, meta: 1, 'zero-usage': 1, virtual: 1, 'transcript-only': 1 });
  assert.deepEqual(r.syntheticActivity.byType, { assistant: 6, user: 1 });
  assert.equal(r.syntheticActivity.withRequestId, 1);
  assert.equal(r.syntheticActivity.total, 7);
  assert.equal(r.machine.calls, 1);
  assert.ok(!JSON.stringify(r).includes(SECRET) && !render(r).includes(SECRET), 'unknown keys and text are never copied');
});

test('first real call after a synthetic burst or an idle gap is costed apart from steady calls', async () => {
  const dir = fixtureDir('synthetic-after');
  const cw = (n) => U(0, 0, 0, n);
  write(main(dir), [
    call('c0', S, cw(10000), ts(0)),                    // first call: not an event
    call('c1', S, cw(1000), ts(1)),                     // steady
    syn('b1', ts(3)), syn('b2', ts(3.5)),               // one burst of two
    call('c2', S, cw(60000), ts(4)),                    // after-synthetic-burst (gap 3m), cold rewrite
    call('c3', S, cw(2000), ts(70)),                    // 66m gap: after-gap>=60m
    call('c4', S, cw(3000), ts(80)),                    // 10m gap: after-gap 5-60m
    syn('b3', ts(82)),
    call('c5', S, cw(4000), ts(200)),                   // burst beats the 118m gap
    call('c6', S, cw(1000), ts(201)),                   // steady
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  const f = r.syntheticActivity.firstCallAfter;
  assert.equal(r.syntheticActivity.bursts, 2);
  assert.equal(f['after-synthetic-burst'].calls, 2);
  near(f['after-synthetic-burst'].cost, (60000 + 4000) * 2 * 1.25 / 1e6);
  assert.equal(f['after-synthetic-burst'].writeTokens, 64000);
  assert.equal(f['after-synthetic-burst'].coldCalls, 1);
  assert.deepEqual(f['after-synthetic-burst'].byGap, { '<5m': 1, '5-60m': 0, '>=60m': 1 });
  assert.equal(f['after-gap>=60m'].calls, 1);
  near(f['after-gap>=60m'].medianCost, 2000 * 2 * 1.25 / 1e6);
  assert.equal(f['after-gap 5-60m'].calls, 1);
  assert.equal(f.steady.calls, 2);
  near(f.steady.meanCost, (1000 + 1000) / 2 * 2 * 1.25 / 1e6);
  assert.deepEqual(r.mainSessions[0].syntheticActivity.firstCallAfter, f);
  assert.equal(r.mainSessions[0].syntheticActivity.events, undefined, 'per-call events stay internal');
  assert.ok(render(r).includes('M. SYNTHETIC LINES'));
});

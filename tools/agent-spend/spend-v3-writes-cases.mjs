// v3 test, item 2: chair write decomposition (growth vs rewrite by cause, 5m vs 1h) and the TTL replay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from './agent-spend.mjs';
import { NOW, ts, U, write, main, summary, call } from './spend-test-fixtures.mjs';
import { fixtureDir } from './spend-v3-fixtures.mjs';

const S = 'claude-sonnet-4';
const SID2 = '22222222-2222-2222-2222-222222222222';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('chair writes: growth against rewrite by cause, split into 5m and 1h', async () => {
  const dir = fixtureDir('writes');
  write(main(dir), [
    call('a', S, U(10, 1, 0, 100000), ts(0)),                                   // first call: all session-start rewrite (5m)
    call('b', S, U(10, 1, 100000, 5000), ts(1)),                                // context grew 5000: all growth
    call('c', S, U(10, 1, 100000, 20000), ts(2)),                               // grew 15000: 15000 growth, 5000 rewrite (other)
    call('d', S, U(10, 1, 0, 120000, { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 120000 }), ts(92)), // 90m idle, flat context: 1h rewrite
    summary(ts(93)),
    call('e', S, U(10, 1, 0, 40000), ts(94)),                                   // first call after the summary: rewrite
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  const w = r.chairWrites;
  assert.equal(w.growth.tokens, 20000);
  assert.equal(w.growth.w5, 20000);
  assert.equal(w.growth.w1, 0);
  const rw = w.rewrite;
  assert.equal(rw['session-start'].tokens, 100000);
  assert.equal(rw.other.tokens, 5000);
  assert.equal(rw['gap>=60m'].tokens, 120000);
  assert.equal(rw['gap>=60m'].w1, 120000);
  near(rw['gap>=60m'].cost1, 120000 * 2 * 2 / 1e6);
  assert.equal(rw['gap>=60m'].cost5, 0);
  assert.equal(rw['post-compaction'].tokens, 40000);
  near(rw['session-start'].cost5, 100000 * 2 * 1.25 / 1e6);
  assert.equal(w.totalWriteTokens, 285000);
  near(w.growthShare + w.rewriteShare, 1);
  // the decomposition covers every cache-write token the meter counted
  assert.equal(w.totalWriteTokens, r.machine.cacheWrite5m + r.machine.cacheWrite1h);
  near(w.writeCost5m + w.writeCost1h, w.growth.cost + Object.values(rw).reduce((s, b) => s + b.cost, 0));
  assert.equal(r.mainSessions[0].writes.totalWriteTokens, 285000);
});

test('chair writes: a mixed 5m/1h call is apportioned by its own ratio; subagents are left out', async () => {
  const dir = fixtureDir('writes-mixed');
  write(main(dir), [
    call('a', S, U(0, 0, 0, 100000, { ephemeral_5m_input_tokens: 25000, ephemeral_1h_input_tokens: 75000 }), ts(0)),
    call('b', S, U(0, 0, 100000, 40000, { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 30000 }), ts(1)), // grew 40000, all growth
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  assert.equal(r.chairWrites.growth.tokens, 40000);
  assert.equal(r.chairWrites.growth.w5, 10000);
  assert.equal(r.chairWrites.growth.w1, 30000);
  assert.equal(r.chairWrites.rewrite['session-start'].w1, 75000);
  assert.equal(r.chairWrites.rewrite['session-start'].w5, 25000);
});

test('TTL replay: 10-minute rhythm favours 1h, 2-minute rhythm favours 5m', async () => {
  const dir = fixtureDir('replay');
  const seq = (gap) => [call('x1', S, U(0, 0, 0, 100000), ts(0)), call('x2', S, U(0, 0, 100000, 0), ts(gap)), call('x3', S, U(0, 0, 100000, 0), ts(2 * gap))];
  write(main(dir), seq(10));
  write(main(dir, SID2), seq(2).map((l) => l.replace(/"x(\d)"/g, '"y$1"')));
  const r = await analyze({ roots: [dir], now: NOW });
  const slow = r.mainSessions.find((s) => s.sessionId === '11111111-1111-1111-1111-111111111111').writes;
  const fast = r.mainSessions.find((s) => s.sessionId === SID2).writes;
  near(slow.replay.ttl5m.cost, 3 * 100000 * 2 * 1.25 / 1e6);               // every call is cold under 5m
  assert.equal(slow.replay.ttl5m.coldCalls, 3);
  near(slow.replay.ttl1h.cost, 100000 * 2 * 2 / 1e6 + 2 * 100000 * 2 * 0.05 / 1e6);
  assert.equal(slow.replay.ttl1h.coldCalls, 1);
  assert.equal(slow.cheaperTtl, '1h');
  assert.equal(fast.replay.ttl5m.coldCalls, 1);
  near(fast.replay.ttl5m.cost, 100000 * 2 * 1.25 / 1e6 + 2 * 100000 * 2 * 0.05 / 1e6);
  assert.equal(fast.cheaperTtl, '5m');
  near(slow.replay.actual.cost, 100000 * 2 * 1.25 / 1e6 + 2 * 100000 * 2 * 0.05 / 1e6);
  near(r.chairWrites.replay.ttl5m.cost, slow.replay.ttl5m.cost + fast.replay.ttl5m.cost);
  assert.equal(r.chairWrites.replay.calls, 6);
});

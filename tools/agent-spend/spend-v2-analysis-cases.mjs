// v2 tests: fixed load, compaction triggers, cold rewrites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from './agent-spend.mjs';
import { tmp, ts, call, U, write, run, main, sub, synthetic, summary } from './spend-test-fixtures.mjs';

const S = 'claude-sonnet-4', O = 'claude-opus-4';
const ctx = (n) => U(1, 1, n - 1); // context = n
const S2 = '22222222-2222-2222-2222-222222222222', S3 = '33333333-3333-3333-3333-333333333333';

test('fixed load: first real call per transcript, median and p90 per type and for main', async () => {
  const root = tmp();
  write(main(root), [call('a1', S, ctx(100000), ts(0)), call('a2', S, ctx(300000), ts(10)), summary(ts(11)), call('a3', S, ctx(40000), ts(12))]);
  write(main(root, S2), [synthetic('z', ts(0)), call('b1', S, ctx(200000), ts(1))]); // synthetic line is not the first call
  write(main(root, S3), [call('c1', S, ctx(300000), ts(0))]);
  sub(root, ['agent-1.jsonl'], [call('e1', S, ctx(50000), ts(1)), call('e2', S, ctx(900000), ts(2))], 'Explore');
  sub(root, ['agent-2.jsonl'], [call('e3', S, ctx(70000), ts(1))], 'Explore');
  sub(root, ['workflows', 'r1', 'agent-3.jsonl'], [call('p1', S, ctx(10000), ts(1))], 'planner');
  const r = await run(root);
  const f = r.fixedLoad;
  assert.deepEqual(f.main, { n: 3, median: 200000, p90: 300000 });
  const by = Object.fromEntries(f.byAgentType.map((x) => [x.agentType, x]));
  assert.deepEqual(by.Explore, { agentType: 'Explore', n: 2, median: 50000, p90: 70000 });
  assert.equal(by['workflow:planner'].median, 10000);
  assert.deepEqual(f.postCompactionStart.main, { n: 1, median: 40000, p90: 40000 });
  assert.equal(r.mainSessions.find((s) => s.sessionId === '11111111-1111-1111-1111-111111111111').postCompactionStart.median, 40000);
  assert.ok(render(r).includes('F. FIXED LOAD'));
});

test('fixed load skips a transcript whose real first call is outside the window', async () => {
  const root = tmp();
  write(main(root), [call('old', S, ctx(5000), '2026-05-01T00:00:00Z'), call('new', S, ctx(150000), ts(0))]);
  const r = await run(root, { since: '7d' });
  assert.equal(r.fixedLoad.main.n, 0);
});

test('compaction triggers: context x idle-gap matrix with bucket edges, per session and machine', async () => {
  const root = tmp();
  write(main(root), [
    call('c0', S, ctx(100000), ts(0)), summary(ts(3)),                       // <250k, 3m -> <5m
    call('c1', S, ctx(250000), ts(10)), synthetic('z', ts(14)), summary(ts(15)), // 250k, exactly 5m -> 250-450k, 5-45m (synthetic ignored)
    call('c2', S, ctx(449999), ts(20)), summary(ts(65)),                     // 449,999, exactly 45m -> 250-450k, >=45m
    call('c3', S, ctx(450000), ts(70)), summary(ts(100)),                    // 450k, 30m -> 450-800k, 5-45m
    call('c4', S, ctx(800000), ts(110)), summary(ts(111)),                   // 800k, 1m -> >=800k, <5m
    call('c5', S, ctx(900000), ts(120)), summary(ts(300)),                   // 900k, 180m -> >=800k, >=45m
  ]);
  write(main(root, S2), [call('d0', S, ctx(60000), ts(0)), summary(ts(60))]); // <250k, >=45m
  write(main(root, S3), [summary(ts(0)), call('e0', S, ctx(30000), ts(1))]);  // no call before: not in matrix
  sub(root, ['agent-1.jsonl'], [call('s0', S, ctx(300000), ts(0)), summary(ts(1))], 'Explore'); // machine only
  const r = await run(root);
  const s = r.mainSessions.find((x) => x.sessionId === '11111111-1111-1111-1111-111111111111');
  assert.deepEqual(s.compactionTriggers.counts, [[1, 0, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1]]);
  assert.equal(s.compactionTriggers.total, 6);
  assert.deepEqual(s.compactionTriggers.rows, ['<250k', '250-450k', '450-800k', '>=800k']);
  assert.deepEqual(s.compactionTriggers.cols, ['<5m', '5-45m', '>=45m']);
  assert.deepEqual(r.mainSessions.find((x) => x.sessionId === S3).compactionTriggers.total, 0);
  assert.equal(s.compactions, 6);
  assert.deepEqual(r.compactionTriggers.counts, [[1, 0, 1], [1, 1, 1], [0, 1, 0], [1, 0, 1]]);
  assert.equal(r.compactionTriggers.total, 8);
  assert.equal(r.fixedLoad.postCompactionStart.all.n, 6); // c1..c5 after summaries, plus e0
  assert.ok(render(r).includes('G. COMPACTION TRIGGERS'));
});

test('cold rewrites: cause classification, thresholds, tokens and cost per cause', async () => {
  const root = tmp();
  const warm = U(10, 1, 100000, 1000);
  const cold = (cw, cr = 0) => U(10, 1, cr, cw);
  write(main(root), [
    call('c0', S, cold(100000), ts(0)),            // session-start
    call('c1', S, warm, ts(1)),
    summary(ts(2)),
    call('c2', S, cold(80000), ts(100)),           // post-compaction beats the 99m gap
    call('c3', S, warm, ts(101)),
    call('c4', S, cold(60000, 40000), ts(170)),    // 69m -> gap>=60m
    call('c5', S, warm, ts(171)),
    call('c6', S, cold(70000), ts(181)),           // 10m -> gap 5-60m
    call('c7', S, warm, ts(182)),
    call('c8', O, cold(90000), ts(183)),           // model switch, 1m
    call('c9', O, cold(55000), ts(184)),           // other
    call('c10', O, cold(49999), ts(185)),          // under 50k: not cold
    call('c11', O, cold(60000, 200000), ts(186)),  // under 50% of context: not cold
  ]);
  sub(root, ['agent-1.jsonl'], [call('x0', S, cold(60000), ts(0)), call('x1', S, cold(60000), ts(1))], 'Explore');
  const r = await run(root);
  const c = r.coldRewrites.main;
  const exp = { 'session-start': 100000, 'post-compaction': 80000, 'gap>=60m': 60000, 'gap 5-60m': 70000, 'model-switch': 90000, other: 55000 };
  for (const [k, tokens] of Object.entries(exp)) { assert.equal(c[k].calls, 1, k); assert.equal(c[k].tokens, tokens, k); }
  assert.ok(Math.abs(c['session-start'].cost - 0.25) < 1e-3); // 100k write tokens at 1.25x of $2/M plus tiny input/output
  assert.ok(Math.abs(c['model-switch'].writeCost - 0.45) < 1e-9); // opus: 90k * $4/M * 1.25
  assert.ok(c['model-switch'].cost >= c['model-switch'].writeCost);
  const ex = r.coldRewrites.byAgentType.find((b) => b.agentType === 'Explore');
  assert.equal(ex.causes['session-start'].calls, 1);
  assert.equal(ex.causes.other.calls, 1);
  assert.equal(r.coldRewrites.machine.other.calls, 2);
  assert.equal(r.coldRewrites.machine['session-start'].calls, 2);
  assert.ok(render(r).includes('I. COLD REWRITES'));
});

test('cold rewrite: a first call that is not the true transcript start is not session-start', async () => {
  const root = tmp();
  write(main(root), [call('old', S, U(1, 1), '2026-05-01T00:00:00Z'), call('first', S, U(10, 1, 0, 100000), ts(0))]);
  const r = await run(root, { since: '7d' });
  assert.equal(r.coldRewrites.main['session-start'].calls, 0);
  assert.equal(r.coldRewrites.main['gap>=60m'].calls, 1);
});

// v3 test, item 5: peak hours, concurrency, top runs and per-run percentiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, render } from './agent-spend.mjs';
import { NOW, ts, U, write, main, sub, call } from './spend-test-fixtures.mjs';
import { fixtureDir } from './spend-v3-fixtures.mjs';

const S = 'claude-sonnet-4';
const M = 1e6;

test('peaks: top 10 hours with tokens, cost and active transcripts; peak concurrent subagents', async () => {
  const dir = fixtureDir('peaks-hours');
  const base = '2026-06-09T00:00:00Z';
  const lines = [];
  for (let h = 0; h < 12; h++) lines.push(call('m' + h, S, U((h + 1) * 1000, 0), ts(h * 60 + 5, base)));
  write(main(dir), lines);
  // three subagents overlap at minute 8 of hour 3; a fourth does not
  const at = (m) => ts(3 * 60 + m, base);
  sub(dir, ['agent-1.jsonl'], [call('a1', S, U(M, 0), at(0)), call('a1b', S, U(M, 0), at(10))], 'Explore');
  sub(dir, ['agent-2.jsonl'], [call('a2', S, U(M, 0), at(5)), call('a2b', S, U(M, 0), at(15))], 'Explore');
  sub(dir, ['agent-3.jsonl'], [call('a3', S, U(M, 0), at(8)), call('a3b', S, U(M, 0), at(20))], 'Plan');
  sub(dir, ['agent-4.jsonl'], [call('a4', S, U(M, 0), at(30))], 'Plan');
  const r = await analyze({ roots: [dir], now: NOW });
  const p = r.peaks;
  assert.equal(p.topHours.length, 10);
  assert.equal(p.topHours[0].start, '2026-06-09T03:00:00.000Z');
  assert.equal(p.topHours[0].tokens, 7 * M + 4000);
  assert.ok(Math.abs(p.topHours[0].cost - (7 * 2 + 0.008)) < 1e-9);
  assert.equal(p.topHours[0].activeTranscripts, 5);
  assert.equal(p.topHours[0].activeSubagents, 4);
  assert.equal(p.topHours[1].activeTranscripts, 1);
  assert.deepEqual(p.topHours.slice(1).map((h) => h.start.slice(11, 13)), ['11', '10', '09', '08', '07', '06', '05', '04', '02']);
  assert.equal(p.peakConcurrentSubagents.peak, 3);
  assert.equal(p.peakConcurrentSubagents.at, at(8));
  assert.equal(r.machine.busiestHour.start, p.topHours[0].start); // v2 figure agrees
  assert.ok(render(r).includes('N. PEAKS AND RUNAWAYS'));
});

test('peaks: top 20 runs, p99 agents per run and cost per run differ from the max', async () => {
  const dir = fixtureDir('peaks-runs');
  write(main(dir), [call('m', S, U(1, 0), ts(0))]);
  for (let i = 0; i < 100; i++) {
    const agents = i >= 98 ? 7 : 1; // two outlier runs of 7 agents
    for (let a = 0; a < agents; a++) sub(dir, ['workflows', 'run' + String(i).padStart(3, '0'), `agent-${a}.jsonl`], [call(`r${i}-${a}`, S, U((i + 1) * 1000, 0), ts(i % 50))], 'wf');
  }
  const r = await analyze({ roots: [dir], now: NOW });
  const p = r.peaks;
  assert.equal(r.workflows.runCount, 100);
  assert.equal(p.topRuns.length, 20);
  assert.deepEqual(p.topRuns.slice(0, 2).map((x) => x.runId), ['run099', 'run098']);
  assert.ok(p.topRuns.every((x, i) => i === 0 || p.topRuns[i - 1].weightedCost >= x.weightedCost));
  assert.ok(p.topRuns[0].costShareOfMachine > 0.1);
  const a = p.runDistribution.agentsPerRun;
  assert.deepEqual([a.n, a.p50, a.p90, a.p99, a.max], [100, 1, 1, 7, 7]);
  const c = p.runDistribution.costPerRun;
  assert.ok(c.p99 > c.p90 && c.max >= c.p99);
  // each run sits at one instant (minute i % 50); minute 48 holds run 48 (1 agent) and run 98 (7 agents)
  assert.equal(p.peakConcurrentWorkflowAgents.peak, 8);
  assert.equal(p.peakConcurrentWorkflowAgents.at, ts(48));
});

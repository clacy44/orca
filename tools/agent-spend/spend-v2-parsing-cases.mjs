// v2 tests: synthetic lines, workflow runs, tool output, Windows-style paths, privacy.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { render } from './agent-spend.mjs';
import { classifySubagentPath } from './transcript-discovery.mjs';
import { SECRET, SID, tmp, ts, call, U, write, run, main, sub, synthetic, toolCall, toolResult, big } from './spend-test-fixtures.mjs';

const M = 1e6;

test('synthetic lines are not calls: excluded everywhere, counted separately, totals unchanged', async () => {
  const real = [
    call('c1', 'claude-sonnet-4', U(1000, 10), ts(0)),
    call('c2', 'claude-sonnet-4', U(2000, 20), ts(2)),
    call('c3', 'claude-sonnet-4', U(3000, 30), ts(12)), // 10 min after c2
  ];
  const plain = tmp(), mixed = tmp();
  write(main(plain), real);
  write(main(mixed), [
    real[0], real[1],
    synthetic('s1', ts(7), '<synthetic>', U(5, 5)),   // model marker, nonzero usage
    synthetic('s1', ts(7), '<synthetic>', U(5, 5)),   // streamed duplicate counts once
    real[2],
    synthetic('s2', ts(100), 'claude-sonnet-4', U(0, 0)), // all-zero usage, real model name
  ]);
  sub(mixed, ['agent-z.jsonl'], [synthetic('s3', ts(1), '<synthetic>', U(0, 0))], 'Explore');
  const a = await run(plain), b = await run(mixed);
  for (const k of ['calls', 'tokensRead', 'output', 'weightedCost', 'medianContext', 'p90Context', 'idleGaps5to60', 'idleGapsOver60', 'cacheRead']) assert.equal(b.machine[k], a.machine[k], k);
  assert.deepEqual(b.machine.modelMix, a.machine.modelMix);
  assert.deepEqual(Object.keys(b.machine.modelShares), ['claude-sonnet-4']);
  assert.equal(b.machine.modelShares['claude-sonnet-4'].calls, 3);
  assert.deepEqual(b.unknownModels, []);
  assert.equal(a.machine.syntheticLines, 0);
  assert.equal(b.machine.syntheticLines, 3);
  assert.equal(b.mainSessions[0].syntheticLines, 2);
  assert.equal(b.mainSessions[0].idleGaps5to60, 1);
  assert.equal(b.byAgentType.length, 1);
  assert.equal(b.byAgentType[0].calls, 0);
});

test('a synthetic-only main transcript still shows up with its count', async () => {
  const root = tmp();
  write(main(root), [synthetic('s1', ts(0)), synthetic('s2', ts(1), 'claude-opus-4', U(0, 0))]);
  const r = await run(root);
  assert.equal(r.machine.calls, 0);
  assert.equal(r.mainSessions[0].syntheticLines, 2);
  assert.ok(render(r).includes('synthetic lines'));
});

test('workflow runs are grouped per run with session and machine rollups', async () => {
  const root = tmp();
  write(main(root), [call('m', 'claude-sonnet-4', U(M, 0), ts(0))]); // $2
  sub(root, ['agent-e.jsonl'], [call('e', 'claude-haiku-4', U(M, 0), ts(1))], 'Explore'); // $1
  const wf = (run_, name) => ['workflows', run_, name];
  sub(root, wf('run1', 'agent-a.jsonl'), [call('a', 'claude-sonnet-4', U(M, 5), ts(2))], 'planner'); // $2
  sub(root, wf('run1', 'agent-b.jsonl'), [call('b', 'claude-sonnet-4', U(M / 2, 7), ts(3))], 'coder'); // $1
  sub(root, wf('run2', 'agent-c.jsonl'), [call('c', 'claude-sonnet-4', U(M / 2, 0), ts(4))], 'planner'); // $1
  const SID2 = '22222222-2222-2222-2222-222222222222';
  write(main(root, SID2), [call('m2', 'claude-sonnet-4', U(1, 0), ts(0))]);
  sub(root, wf('run9', 'agent-d.jsonl'), [call('d', 'claude-sonnet-4', U(2.5 * M, 0), ts(5))], 'planner', SID2); // $5
  const r = await run(root);
  const w = r.workflows;
  assert.equal(w.runCount, 3);
  assert.deepEqual(w.top10.map((x) => x.runId), ['run9', 'run1', 'run2']);
  const r1 = w.runs.find((x) => x.runId === 'run1');
  assert.equal(r1.agents, 2);
  assert.equal(r1.calls, 2);
  assert.equal(r1.tokensRead, 1.5 * M);
  assert.equal(r1.output, 12);
  assert.ok(Math.abs(r1.weightedCost - 3) < 1e-3);
  assert.equal(r1.medianContext, 0.5 * M);
  assert.equal(r1.p90Context, M);
  assert.ok(Math.abs(w.medianRunCost - 3) < 1e-3);
  assert.ok(Math.abs(w.p90RunCost - 5) < 1e-3);
  const s = r.mainSessions.find((x) => x.sessionId === SID);
  assert.equal(s.workflowRuns, 2);
  assert.ok(Math.abs(s.workflowCost - 4) < 1e-3);
  assert.ok(Math.abs(s.workflowCostShare - 4 / 7) < 1e-3); // tree = main 2 + Explore 1 + workflows 4
  assert.deepEqual(r.byAgentType.map((t) => t.agentType).sort(), ['Explore', 'workflow:coder', 'workflow:planner']);
  assert.ok(render(r).includes('E. WORKFLOW RUNS'));
});

test('tool output is attributed to tool names from earlier tool_use blocks', async () => {
  const root = tmp();
  const S = 'claude-sonnet-4';
  const lines = [
    toolCall('a1', S, U(1, 1), ts(0), [['t1', 'Bash'], ['t2', 'Read']]),
    toolResult(ts(1), [['t1', big(1000)], ['t2', [{ type: 'text', text: big(300) }, { type: 'text', text: big(200) }, { type: 'image', source: { data: 'zzzz' } }]]]),
    toolCall('a2', S, U(1, 1), ts(2), [['t3', 'Bash']]),
    toolResult(ts(3), [['t3', big(500)], ['tX', big(77)]]),
    toolResult('2026-01-01T00:00:00Z', [['t3', big(9999)]]), // before the window
  ];
  write(main(root), lines);
  write(main(root, '33333333-3333-3333-3333-333333333333'), [lines[0], lines[1]]); // resumed copy: same ids
  sub(root, ['agent-g.jsonl'], [toolCall('g1', S, U(1, 1), ts(1), [['u1', 'Grep']]), toolResult(ts(2), [['u1', big(40)]])], 'Explore');
  const r = await run(root, { since: '7d' });
  const by = Object.fromEntries(r.toolOutput.main.top.map((x) => [x.tool, x]));
  assert.equal(by.Bash.bytes, 1500);
  assert.equal(by.Bash.results, 2);
  assert.equal(by.Read.bytes, 500);
  assert.equal(by['(unmapped)'].bytes, 77);
  assert.equal(by.Grep, undefined, 'subagent tools stay out of the main table');
  assert.equal(r.toolOutput.main.totalBytes, 2077);
  assert.deepEqual(r.toolOutput.main.top.map((x) => x.tool), ['Bash', 'Read', '(unmapped)']);
  assert.deepEqual(r.toolOutput.byAgentType.map((b) => b.agentType), ['Explore']); // only types that returned tool output
  assert.equal(r.toolOutput.byAgentType[0].top[0].bytes, 40);
  assert.equal(r.machine.calls, 3); // tool_result lines are not calls
});

test('tool output tables are capped: top 10 tools, top 5 agent types', async () => {
  const root = tmp();
  const S = 'claude-sonnet-4';
  const names = Array.from({ length: 12 }, (_, i) => 'Tool' + i);
  write(main(root), [
    toolCall('a', S, U(1, 1), ts(0), names.map((n, i) => ['id' + i, n])),
    toolResult(ts(1), names.map((n, i) => ['id' + i, big(10 * (i + 1))])),
  ]);
  for (let k = 0; k < 7; k++) {
    const names2 = names.slice(0, 7).map((n, i) => ['k' + k + 'i' + i, n]);
    sub(root, [`agent-${k}.jsonl`], [toolCall('s' + k, S, U((k + 1) * 1000, 1), ts(k), names2), toolResult(ts(k + 1), names2.map(([id], i) => [id, big((i + 1) * (k + 1))]))], 'type' + k);
  }
  const r = await run(root);
  assert.equal(r.toolOutput.main.top.length, 10);
  assert.equal(r.toolOutput.main.top[0].tool, 'Tool11');
  assert.equal(r.toolOutput.byAgentType.length, 5);
  assert.deepEqual(r.toolOutput.byAgentType.map((b) => b.agentType), ['type6', 'type5', 'type4', 'type3', 'type2']);
  assert.ok(r.toolOutput.byAgentType.every((b) => b.top.length === 5));
});

test('Windows-style paths: backslash workflow paths, drive roots, CRLF transcripts', async () => {
  assert.deepEqual(classifySubagentPath('workflows\\run1\\agent-w.jsonl'), { workflow: true, runId: 'run1' });
  assert.deepEqual(classifySubagentPath('workflows/run1/agent-w.jsonl'), { workflow: true, runId: 'run1' });
  assert.deepEqual(classifySubagentPath('workflows\\agent-w.jsonl'), { workflow: true, runId: '(none)' });
  assert.deepEqual(classifySubagentPath('nested\\workflows\\agent-w.jsonl'), { workflow: false, runId: null });
  assert.deepEqual(classifySubagentPath('agent-x.jsonl'), { workflow: false, runId: null });
  // a Windows project directory name and CRLF line endings
  const root = tmp(), proj = 'C--Users-dev-my-proj';
  const f = main(root, SID, proj);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, [call('w1', 'claude-sonnet-4', U(10, 1), ts(0)), toolCall('w2', 'claude-sonnet-4', U(20, 2), ts(1), [['t', 'Read']]), toolResult(ts(2), [['t', 'abc']])].join('\r\n') + '\r\n');
  sub(root, ['workflows', 'wf-1', 'agent-q.jsonl'], [call('w3', 'claude-haiku-4', U(5, 1), ts(3))], 'planner', SID, proj);
  const r = await run(root);
  assert.equal(r.machine.calls, 3);
  assert.equal(r.mainSessions[0].project, proj);
  assert.equal(r.workflows.runs[0].runId, 'wf-1');
  assert.equal(r.toolOutput.main.top[0].bytes, 3);
});

test('privacy: no message text, tool input or tool output in text or JSON', async () => {
  const root = tmp();
  write(main(root), [
    toolCall('a', 'claude-sonnet-4', U(1, 1), ts(0), [['t1', 'Bash']]),
    toolResult(ts(1), [['t1', big(5000)]]),
    summary(ts(2)),
    call('b', 'claude-sonnet-4', U(1, 1), ts(3)),
  ]);
  const r = await run(root);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.ok(!render(r).includes(SECRET));
});

function summary(t) { return JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: t, message: { role: 'user', content: SECRET } }); }

// v3 tests, items 6-9: thinking tokens, sibling cache sharing, StructuredOutput retries, price sensitivity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, render } from './agent-spend.mjs';
import { NOW, SECRET, SID, ts, U, write, main, sub, call } from './spend-test-fixtures.mjs';
import { fixtureDir, callV3, withThinking, toolUseBlock } from './spend-v3-fixtures.mjs';
import { scalePrices, parseMultipliers } from './spend-sensitivity.mjs';

const S = 'claude-sonnet-4', O = 'claude-opus-4', H = 'claude-haiku-4';
const SID2 = '22222222-2222-2222-2222-222222222222';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('thinking: present when usage carries thinking_tokens, split from visible output', async () => {
  const dir = fixtureDir('thinking-present');
  write(main(dir), [
    callV3('a', S, withThinking(U(10, 100), 30), ts(0), {}, [{ type: 'thinking', thinking: SECRET }, { type: 'text', text: SECRET }]),
    callV3('b', S, withThinking(U(10, 50), 50), ts(1)),
    callV3('c', S, U(10, 40), ts(2)), // no field: counted as inspected only
  ]);
  sub(dir, ['agent-1.jsonl'], [callV3('d', H, withThinking(U(1, 20), 5), ts(0))], 'Explore');
  const r = await analyze({ roots: [dir], now: NOW });
  const t = r.thinking;
  assert.equal(t.status, 'present');
  assert.equal(t.callsInspected, 4);
  assert.equal(t.callsWithThinkingField, 3);
  assert.equal(t.callsWithThinkingBlocks, 1);
  assert.equal(t.thinkingTokens, 85);
  assert.equal(t.outputOnCallsWithField, 170);
  assert.equal(t.visibleTokens, 85);
  near(t.thinkingShareOfOutput, 0.5);
  assert.equal(t.main.thinkingTokens, 80);
  assert.equal(t.subagents.visibleTokens, 15);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('thinking: absent, with a count, when usage has no thinking tokens', async () => {
  const dir = fixtureDir('thinking-absent');
  write(main(dir), [
    callV3('a', S, U(10, 100), ts(0), {}, [{ type: 'thinking', thinking: SECRET }]),
    callV3('b', S, { ...U(10, 5), output_tokens_details: {} }, ts(1)),
  ]);
  const r = await analyze({ roots: [dir], now: NOW });
  assert.equal(r.thinking.status, 'absent');
  assert.equal(r.thinking.callsInspected, 2);
  assert.equal(r.thinking.callsWithThinkingField, 0);
  assert.equal(r.thinking.callsWithThinkingBlocks, 1);
  const text = render(r);
  assert.ok(text.includes('absent (0 of 2 calls carry the field; thinking blocks seen on 1 calls)'));
  assert.ok(!text.includes(SECRET));
});

test('sibling cache: share of workflow first calls reading >= 50% of context from cache', async () => {
  const dir = fixtureDir('sibling');
  write(main(dir), [call('m', S, U(1, 1), ts(0))]);
  const wf = (name, id, cr, cw, min, run = 'runA') => sub(dir, ['workflows', run, name], [call(id, S, U(0, 0, cr, cw), ts(min))], 'wf');
  wf('agent-0.jsonl', 'w0', 0, 100000, 0);        // leader: 0% (nothing to share yet)
  wf('agent-1.jsonl', 'w1', 90000, 10000, 1);     // 90%
  wf('agent-2.jsonl', 'w2', 50000, 50000, 2);     // exactly 50% counts
  wf('agent-3.jsonl', 'w3', 49999, 50001, 3);     // just under
  wf('agent-4.jsonl', 'w4', 80000, 20000, 0, 'runB'); // a lone leader that happens to hit
  sub(dir, ['agent-plain.jsonl'], [call('p', S, U(0, 0, 100, 0), ts(0))], 'Explore'); // not a workflow agent
  sub(dir, ['workflows', 'runC', 'agent-old.jsonl'], [call('o', S, U(0, 0, 9, 1), '2026-01-01T00:00:00Z'), call('o2', S, U(0, 0, 9, 1), ts(0))], 'wf'); // true first call is before the window
  const r = await analyze({ roots: [dir], since: '7d', now: NOW });
  const c = r.siblingCache;
  assert.equal(c.runs, 2);
  assert.deepEqual([c.allFirstCalls.n, c.allFirstCalls.hits, c.allFirstCalls.share], [5, 3, 0.6]);
  assert.deepEqual([c.runLeaders.n, c.runLeaders.hits], [2, 1]);
  assert.deepEqual([c.followers.n, c.followers.hits], [3, 2]);
  near(c.followers.medianCacheShare, 0.5);
  assert.ok(render(r).includes('P. SIBLING CACHE SHARING'));
});

test('StructuredOutput: tool_use blocks counted per agent by name, deduped, never the input', async () => {
  const dir = fixtureDir('structured');
  const line = (id, uses, min) => callV3(id, S, U(1, 1), ts(min), {}, uses.map(([tid, name]) => toolUseBlock(tid, name)));
  const three = [line('a1', [['t1', 'StructuredOutput'], ['t0', 'Bash']], 0), line('a2', [['t2', 'StructuredOutput']], 1), line('a3', [['t3', 'StructuredOutput']], 2), line('a3', [['t3', 'StructuredOutput']], 2)];
  sub(dir, ['workflows', 'run1', 'agent-1.jsonl'], three, 'planner');
  sub(dir, ['workflows', 'run1', 'agent-2.jsonl'], [line('b1', [['u1', 'StructuredOutput']], 0)], 'planner');
  sub(dir, ['workflows', 'run1', 'agent-3.jsonl'], [line('c1', [['v1', 'Bash']], 0)], 'planner');
  sub(dir, ['agent-4.jsonl'], [line('d1', [['w1', 'StructuredOutput']], 0), line('d2', [['w2', 'StructuredOutput']], 1), line('d3', [['w3', 'StructuredOutput']], 2), line('d4', [['w4', 'StructuredOutput']], 3)], 'Explore');
  write(main(dir), [line('m1', [['x1', 'StructuredOutput']], 0)]);
  sub(dir, ['agent-copy.jsonl'], [line('a1', [['t1', 'StructuredOutput']], 0)], 'Explore', SID2); // resumed copy of a counted block
  const r = await analyze({ roots: [dir], now: NOW });
  const s = r.structuredOutput;
  assert.equal(s.agents, 4, 'the resumed copy has no activity of its own in the window, so it is not an agent');
  assert.equal(s.agentsWithStructuredOutput, 3);
  assert.equal(s.blocks, 3 + 1 + 4);
  assert.equal(s.retries, 2 + 0 + 3);
  assert.deepEqual(s.histogram, { 0: 1, 1: 1, 2: 0, 3: 1, '4+': 1 });
  assert.deepEqual(s.byAgentType.map((x) => [x.agentType, x.blocks, x.retries, x.maxPerAgent]), [['Explore', 4, 3, 4], ['workflow:planner', 4, 2, 3]]);
  assert.deepEqual(s.chairs, { transcripts: 1, blocks: 1 });
  assert.equal(s.topAgents[0].blocks, 4);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('price sensitivity: seat and model shares recompute at other cache-read factors', async () => {
  const dir = fixtureDir('sensitivity');
  write(main(dir), [call('m', O, U(M(1), 0, M(1)), ts(0))]); // opus: input $4, cache read $0.2 at x1
  sub(dir, ['agent-1.jsonl'], [call('s', H, U(M(1), 0, M(1)), ts(1))], 'Explore'); // haiku: input $1, cache read $0.1 at x1
  const r = await analyze({ roots: [dir], now: NOW, readMultipliers: [1, 2, 0] });
  const [x1, x2, x0] = r.priceSensitivity.rows;
  near(x1.cost, r.machine.weightedCost);                 // x1 reproduces the base figures
  near(x1.cost, 4.2 + 1.1);
  near(x1.mainShare, 4.2 / 5.3);
  near(x2.cost, 4.4 + 1.2);
  near(x2.mainShare, 4.4 / 5.6);
  near(x2.cacheReadShare, 0.6 / 5.6);
  near(x0.cost, 5);
  near(x0.cacheReadShare, 0);
  near(x2.models.reduce((s, m) => s + m.share, 0), 1);
  assert.deepEqual(x2.seats.map((s) => s.seat), ['main sessions', 'Explore']);
  near(x1.models.find((m) => m.model === O).share, 4.2 / 5.3);
  assert.deepEqual((await analyze({ roots: [dir], now: NOW })).priceSensitivity.rows, []);
  assert.deepEqual(parseMultipliers('0.5, 1,2'), [0.5, 1, 2]);
  assert.throws(() => parseMultipliers('1,x'), /bad --read-multipliers/);
  assert.throws(() => parseMultipliers('-1'), /bad --read-multipliers/);
  assert.equal(scalePrices({ a: { input: 1, cacheRead: 0.1 } }, 3).a.cacheRead, 0.30000000000000004);
  assert.ok(render(r).includes('x2: cost $5.60'));
});

function M(n) { return n * 1e6; }

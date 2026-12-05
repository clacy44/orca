import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyze, renderBrief } from './agent-spend.mjs';
import { NOW, SECRET, SID, tmp, ts, call, U, write, run, main } from './spend-test-fixtures.mjs';
// v2 cases register their tests on import; they live beside this file to keep each file short.
import './spend-v2-parsing-cases.mjs';
import './spend-v2-analysis-cases.mjs';
import './spend-v2-roots-and-brief-cases.mjs';
// v3 cases likewise.
import './spend-v3-census-cases.mjs';
import './spend-v3-writes-cases.mjs';
import './spend-v3-synthetic-cases.mjs';
import './spend-v3-peaks-cases.mjs';
import './spend-v3-agent-cases.mjs';
import './spend-v3-brief-cases.mjs';
import './spend-v4-meta-cases.mjs';
// Gate-1 repair cases.
import './spend-repair-cases.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-spend.mjs');

test('dedupe within a file keeps last line, and across files', async () => {
  const root = tmp();
  write(main(root), [
    call('m1', 'claude-sonnet-4', U(10, 1), ts(0)),
    call('m1', 'claude-sonnet-4', U(10, 7), ts(0)),
    call('m1', 'claude-sonnet-4', U(10, 50), ts(0)),
    'not json {{{ "usage"',
    call('m2', 'claude-sonnet-4', U(20, 5), ts(1)),
  ]);
  write(main(root, '22222222-2222-2222-2222-222222222222'), [
    call('m2', 'claude-sonnet-4', U(20, 5), ts(1)),
    call('m3', 'claude-sonnet-4', U(30, 5), ts(2)),
  ]);
  const r = await run(root);
  assert.equal(r.machine.calls, 3);
  assert.equal(r.machine.output, 60);
  assert.equal(r.machine.tokensRead, 60);
});

test('subagent types: meta, workflow prefix, missing meta', async () => {
  const root = tmp();
  write(main(root), [call('a', 'claude-sonnet-4', U(1, 1), ts(0))]);
  const sub = path.join(root, 'projA', SID, 'subagents');
  write(path.join(sub, 'agent-x.jsonl'), [call('s1', 'claude-haiku-4', U(5, 1), ts(1))]);
  fs.writeFileSync(path.join(sub, 'agent-x.meta.json'), JSON.stringify({ agentType: 'Explore' }));
  write(path.join(sub, 'workflows', 'run1', 'agent-w.jsonl'), [call('s2', 'claude-haiku-4', U(5, 1), ts(2))]);
  fs.writeFileSync(path.join(sub, 'workflows', 'run1', 'agent-w.meta.json'), JSON.stringify({ agentType: 'planner' }));
  write(path.join(sub, 'agent-nometa.jsonl'), [call('s3', 'claude-haiku-4', U(5, 1), ts(3))]);
  const r = await run(root);
  const types = r.byAgentType.map((t) => t.agentType).sort();
  assert.deepEqual(types, ['Explore', 'unknown', 'workflow:planner']);
  assert.equal(r.mainSessions.length, 1);
  assert.ok(r.mainSessions[0].subagentCostShare > 0);
  assert.equal(r.mainSessions[0].subagentTranscripts, 3);
});

test('compactions counted only for isCompactSummary', async () => {
  const root = tmp();
  write(main(root), [
    call('a', 'claude-sonnet-4', U(1, 1), ts(0)),
    JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: ts(1), message: { content: 'x' } }),
    JSON.stringify({ type: 'user', timestamp: ts(2), message: { content: 'This session is being continued from a previous conversation that ran out' } }),
    JSON.stringify({ type: 'user', timestamp: ts(3), message: { content: 'ordinary' } }),
  ]);
  const r = await run(root);
  assert.equal(r.mainSessions[0].compactions, 1);
});

test('--since filter and gap counting', async () => {
  const root = tmp();
  write(main(root), [
    call('old', 'claude-sonnet-4', U(1, 1), '2026-05-01T00:00:00Z'),
    call('c1', 'claude-sonnet-4', U(1, 1), ts(0)),
    call('c2', 'claude-sonnet-4', U(1, 1), ts(2)),    // 2 min: none
    call('c3', 'claude-sonnet-4', U(1, 1), ts(12)),   // 10 min: 5-60
    call('c4', 'claude-sonnet-4', U(1, 1), ts(92)),   // 80 min: >60
  ]);
  const r = await run(root, { since: '7d' });
  assert.equal(r.machine.calls, 4);
  const s = r.mainSessions[0];
  assert.equal(s.idleGaps5to60, 1);
  assert.equal(s.idleGapsOver60, 1);
  const r2 = await run(root, { since: '2026-04-01' });
  assert.equal(r2.machine.calls, 5);
});

test('cache write 5m/1h pricing and fallback', async () => {
  const root = tmp();
  const M = 1e6;
  write(main(root), [
    call('p1', 'claude-sonnet-4', U(0, 0, 0, 2 * M, { ephemeral_5m_input_tokens: M, ephemeral_1h_input_tokens: M }), ts(0)),
    call('p2', 'claude-opus-4', U(0, 0, 0, M), ts(1)),
    call('p3', 'mystery-model', U(M, M), ts(2)),
  ]);
  const r = await run(root);
  const s = r.machine.modelShares;
  assert.ok(Math.abs(s['claude-sonnet-4'].cost - (2 * 1.25 + 2 * 2)) < 1e-9);
  assert.ok(Math.abs(s['claude-opus-4'].cost - 4 * 1.25) < 1e-9);
  assert.equal(s['mystery-model'].cost, 0);
  assert.deepEqual(r.unknownModels, ['mystery-model']);
  assert.equal(r.machine.cacheWrite1h, M);
  assert.equal(r.machine.cacheWrite5m, 2 * M);
});

test('missing roots reported; session filter', async () => {
  const root = tmp();
  write(main(root), [call('a', 'claude-sonnet-4', U(1, 1), ts(0))]);
  write(main(root, '33333333-3333-3333-3333-333333333333'), [call('b', 'claude-sonnet-4', U(1, 1), ts(0))]);
  const r = await analyze({ roots: [root, path.join(root, 'nope')], sessions: [SID], now: NOW });
  assert.equal(r.machine.calls, 1);
  assert.equal(r.rootsMissing.length, 1);
});

test('no message text in JSON output; CLI prints four sections', () => {
  const root = tmp();
  write(main(root), [call('a', 'claude-sonnet-4', U(1, 1), ts(0)), JSON.stringify({ isCompactSummary: true, timestamp: ts(1), message: { content: SECRET } })]);
  write(path.join(root, 'projA', SID, 'subagents', 'agent-q.jsonl'), [call('b', 'claude-haiku-4', U(1, 1), ts(1))]);
  fs.writeFileSync(path.join(root, 'projA', SID, 'subagents', 'agent-q.meta.json'), JSON.stringify({ agentType: 'Explore', note: SECRET }));
  const out = path.join(tmp(), 'out.json');
  const p = spawnSync(process.execPath, [SCRIPT, '--root', root, '--since', '9999d', '--json', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  for (const h of ['A. MACHINE TOTALS', 'B. MAIN SESSIONS', 'C. BY SUBAGENT TYPE', 'D. SPEND SPLIT']) assert.ok(p.stdout.includes(h), h);
  assert.ok(!p.stdout.includes(SECRET));
  assert.ok(!fs.readFileSync(out, 'utf8').includes(SECRET));
  assert.ok(JSON.parse(fs.readFileSync(out, 'utf8')).machine.calls === 2);
});

test('--brief stays within 2500 chars with 20 sessions', async () => {
  const root = tmp();
  for (let i = 0; i < 20; i++) {
    const sid = `${String(i).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
    const proj = '-home-ubuntu-some-very-long-project-directory-name-' + i;
    write(main(root, sid, proj), [
      call('x' + i + 'a', 'claude-opus-4', U(1000 * (i + 1), 100, 250000, 5000), ts(0)),
      call('x' + i + 'b', 'claude-sonnet-4', U(10, 10, 1000), ts(90)),
    ]);
    const sub = path.join(root, proj, sid, 'subagents');
    for (let k = 0; k < 8; k++) {
      write(path.join(sub, `agent-${k}.jsonl`), [call(`s${i}-${k}`, 'claude-haiku-4', U(5, 1, 300000), ts(k))]);
      fs.writeFileSync(path.join(sub, `agent-${k}.meta.json`), JSON.stringify({ agentType: 'type' + k }));
    }
  }
  const r = await run(root);
  assert.equal(r.mainSessions.length, 20);
  const b = renderBrief(r);
  assert.ok(b.length <= 2500, 'len ' + b.length);
  assert.ok(b.includes('list-price estimate'));
  const p = spawnSync(process.execPath, [SCRIPT, '--root', root, '--since', '9999d', '--brief'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(p.stdout.trimEnd().length <= 2500);
  // truncation drops rows from the bottom
  assert.ok(renderBrief(r, 400).length <= 400);
});

test('CLI entry runs main when spawned directly', () => {
  const root = tmp();
  write(main(root), [call('a', 'claude-sonnet-4', U(1, 1), ts(0))]);
  const p = spawnSync(process.execPath, [SCRIPT, '--root', root, '--since', '9999d', '--brief'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(p.stdout.trim().length > 0);
});

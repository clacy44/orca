// v3 tests: --brief budget with the census and peaks lines, full text sections, --json, CLI flag, privacy, v1/v2 totals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { render, renderBrief } from './agent-spend.mjs';
import { SECRET, ts, U, write, run, main, call, buildRichFixture } from './spend-test-fixtures.mjs';
import { fixtureDir, callV3 } from './spend-v3-fixtures.mjs';
import { V3_ITEMS, NOT_MEASURABLE } from './spend-v3-scope.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-spend.mjs');
const HEADS = ['J. IDENTITY CENSUS', 'K. CHAIR WRITES', 'L. COMPACTION ANATOMY', 'M. SYNTHETIC LINES', 'N. PEAKS AND RUNAWAYS', 'O. THINKING AGAINST VISIBLE OUTPUT', 'P. SIBLING CACHE SHARING', 'Q. STRUCTUREDOUTPUT RETRIES', 'R. PRICE SENSITIVITY'];

test('v1/v2 totals on the rich fixture are unchanged by v3', async () => {
  const dir = fixtureDir('rich');
  buildRichFixture(dir);
  const r = await run(dir);
  assert.equal(r.machine.calls, 400);
  assert.equal(r.machine.syntheticLines, 20);
  assert.equal(r.workflows.runCount, 40);
  assert.equal(r.compactionTriggers.total, 20);
  const b = renderBrief(r);
  // figures taken from the v2 meter's --brief on this same tree
  for (const needle of ['calls 400', 'read 110.12M', 'est $82.45', 'workflow 20.6% of cost (40 runs, $16.96, med $0.42 p90 $0.42)', 'synthetic lines excluded 20', 'split: main 59.1% cost / 24.8% tokens']) assert.ok(b.includes(needle), needle);
});

test('--brief stays under 2,900 chars with one census line and one peaks line', async () => {
  const dir = fixtureDir('rich-brief');
  buildRichFixture(dir);
  const r = await run(dir);
  const b = renderBrief(r);
  assert.ok(b.length < 2900, 'len ' + b.length);
  const lines = b.split('\n');
  assert.equal(lines.filter((l) => l.startsWith('census: ')).length, 1);
  assert.equal(lines.filter((l) => l.startsWith('peaks: ')).length, 1);
  assert.ok(lines.find((l) => l.startsWith('census: ')).length < 220);
  assert.ok(lines.find((l) => l.startsWith('peaks: ')).length < 220);
  for (const h of HEADS) assert.ok(!b.includes(h.slice(3)), 'sections stay out of --brief: ' + h);
  assert.ok(b.includes('top runs:'), 'earlier rows survive the two new lines');
  const p = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--since', '9999d', '--brief'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(p.stdout.trimEnd().length < 2900);
  assert.ok(renderBrief(r, 900).length <= 900);
});

test('full text has sections J-R and the not-measurable list; --json carries every v3 key; --read-multipliers reaches the CLI', () => {
  const dir = fixtureDir('rich-full');
  buildRichFixture(dir, 3);
  const out = path.join(dir, 'out.json');
  const p = spawnSync(process.execPath, [SCRIPT, '--root', path.join(dir), '--since', '9999d', '--json', out, '--read-multipliers', '0.5,1,2'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  for (const h of HEADS) assert.ok(p.stdout.includes(h), h);
  assert.ok(p.stdout.includes('NOT MEASURABLE FROM TRANSCRIPTS'));
  for (const x of NOT_MEASURABLE) assert.ok(p.stdout.includes('- ' + x), x);
  const j = JSON.parse(fs.readFileSync(out, 'utf8'));
  for (const k of ['census', 'chairWrites', 'compactionAnatomy', 'syntheticActivity', 'peaks', 'thinking', 'siblingCache', 'structuredOutput', 'priceSensitivity']) assert.ok(j[k], k);
  assert.equal(j.meterVersion, 3);
  assert.equal(j.scope.length, 9);
  assert.deepEqual(j.scope, V3_ITEMS);
  assert.deepEqual(j.priceSensitivity.rows.map((x) => x.multiplier), [0.5, 1, 2]);
  assert.equal(render(j).length, p.stdout.length - 1);
  const bad = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--read-multipliers', 'abc'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.ok(bad.stderr.includes('bad --read-multipliers'));
});

test('v3 privacy: text, tool input, thinking text, unknown keys and cwd-adjacent fields never reach the report', async () => {
  const dir = fixtureDir('privacy');
  const secretTop = { version: '2.1.310', entrypoint: 'cli', cwd: '/work/x', gitBranch: SECRET, slug: SECRET, userType: SECRET, extra: { nested: SECRET } };
  write(main(dir), [
    callV3('a', 'claude-sonnet-4', U(10, 10), ts(0), secretTop, [{ type: 'thinking', thinking: SECRET }, { type: 'tool_use', id: 't', name: 'StructuredOutput', input: { x: SECRET } }]),
    callV3('s', '<synthetic>', U(0, 0), ts(1), { ...secretTop, isApiErrorMessage: true, error: SECRET }, [{ type: 'text', text: SECRET }]),
    JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: ts(2), message: { content: SECRET } }),
    call('b', 'claude-sonnet-4', U(10, 10), ts(3)),
    callV3('c', 'claude-sonnet-4', U(10, 10), ts(4), { version: SECRET, entrypoint: SECRET }), // free-form version and entrypoint become '(other)'
  ]);
  const r = await run(dir, { readMultipliers: [1] });
  assert.deepEqual(Object.keys(r.census.entrypoints).sort(), ['(absent)', '(other)', 'cli']);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.ok(!render(r).includes(SECRET));
  assert.ok(!renderBrief(r).includes(SECRET));
});

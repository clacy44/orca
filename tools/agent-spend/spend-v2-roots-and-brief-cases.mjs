// v2 tests: lanes roots per platform, and the --brief v2 budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyze, defaultRoots, renderBrief, render } from './agent-spend.mjs';
import { NOW, tmp, ts, call, U, write, run, buildRichFixture } from './spend-test-fixtures.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-spend.mjs');

test('defaultRoots: lanes root follows Orca userData on win32, darwin and linux', () => {
  const win = defaultRoots('C:\\Users\\dev', 'win32', { APPDATA: 'D:\\Roaming' });
  assert.equal(win[0], 'C:\\Users\\dev\\.claude\\projects');
  assert.equal(win[win.length - 1], 'D:\\Roaming\\orca\\claude-lanes\\*\\projects');
  const winNoEnv = defaultRoots('C:\\Users\\dev', 'win32', {});
  assert.equal(winNoEnv[winNoEnv.length - 1], 'C:\\Users\\dev\\AppData\\Roaming\\orca\\claude-lanes\\*\\projects');
  const mac = defaultRoots('/Users/dev', 'darwin', {});
  assert.equal(mac[mac.length - 1], '/Users/dev/Library/Application Support/orca/claude-lanes/*/projects');
  const lin = defaultRoots('/home/dev', 'linux', {});
  assert.equal(lin[lin.length - 1], '/home/dev/.config/orca/claude-lanes/*/projects');
  const xdg = defaultRoots('/home/dev', 'linux', { XDG_CONFIG_HOME: '/x/cfg' });
  assert.equal(xdg[xdg.length - 1], '/x/cfg/orca/claude-lanes/*/projects');
  const over = defaultRoots('/home/dev', 'linux', { ORCA_USER_DATA_PATH: '/data/orca-x' });
  assert.equal(over[over.length - 1], '/data/orca-x/claude-lanes/*/projects');
  assert.ok(defaultRoots('/h', 'linux', { CLAUDE_CONFIG_DIR: '/lane/a' }).includes('/lane/a/projects'));
});

test('defaultRoots expands real lane dirs, including the dev profile, and analyze reads them', async () => {
  const home = tmp();
  write(path.join(home, '.config', 'orca', 'claude-lanes', 'laneA', 'projects', 'projA', 'aaaa.jsonl'), [call('l1', 'claude-sonnet-4', U(10, 1), ts(0))]);
  fs.mkdirSync(path.join(home, '.config', 'orca', 'claude-lanes', 'laneB', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'orca', 'claude-lanes', 'stray.txt'), 'x');
  fs.mkdirSync(path.join(home, '.config', 'orca-dev', 'claude-lanes', 'laneD', 'projects'), { recursive: true });
  const roots = defaultRoots(home, 'linux', {});
  const lanes = path.join(home, '.config', 'orca', 'claude-lanes');
  assert.ok(roots.includes(path.join(lanes, 'laneA', 'projects')));
  assert.ok(roots.includes(path.join(lanes, 'laneB', 'projects')));
  assert.ok(roots.includes(path.join(home, '.config', 'orca-dev', 'claude-lanes', 'laneD', 'projects')));
  assert.ok(!roots.some((r) => r.includes('*')));
  const r = await analyze({ roots, now: NOW });
  assert.equal(r.machine.calls, 1);
  assert.ok(r.rootsScanned.includes(path.join(lanes, 'laneA', 'projects')));
});

test('--brief v2 stays under 2,900 chars and carries every v2 item, dropping rows from the bottom', async () => {
  const root = tmp();
  buildRichFixture(root);
  const r = await run(root);
  const b = renderBrief(r);
  assert.ok(b.length < 2900, 'len ' + b.length);
  assert.ok(b.length > 1500, 'suspiciously short: ' + b.length);
  for (const needle of ['synthetic lines excluded 20', 'workflow ', 'compaction trigger', 'chair tool output:', 'cold rewrites', 'top runs:', 'list-price estimate']) assert.ok(b.includes(needle), needle);
  assert.equal(b.split('\n').filter((l) => /^\S+\/run-\d+-\d+ /.test(l)).length, 5);
  assert.equal(b.split('chair tool output: ')[1].split('\n')[0].split(', ').length, 5);
  assert.equal(b.split('cold rewrites (chairs, tokens $): ')[1].split('\n')[0].split(', ').length, 3);
  // shrinking the budget drops rows from the bottom: the first lines survive, the tail goes first
  const small = renderBrief(r, 1200);
  assert.ok(small.length <= 1200);
  assert.ok(b.startsWith(small.split('\n').slice(0, -1).join('\n')));
  assert.ok(!small.includes('top subagent types:'));
  const p = spawnSync(process.execPath, [SCRIPT, '--root', root, '--since', '9999d', '--brief'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(p.stdout.trimEnd().length < 2900);
});

test('full text output has every v2 section and --json carries them', () => {
  const root = tmp();
  buildRichFixture(root, 3);
  const out = path.join(tmp(), 'out.json');
  const p = spawnSync(process.execPath, [SCRIPT, '--root', root, '--since', '9999d', '--json', out], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  for (const h of ['E. WORKFLOW RUNS', 'F. FIXED LOAD', 'G. COMPACTION TRIGGERS', 'H. TOOL OUTPUT', 'I. COLD REWRITES']) assert.ok(p.stdout.includes(h), h);
  const j = JSON.parse(fs.readFileSync(out, 'utf8'));
  for (const k of ['workflows', 'fixedLoad', 'compactionTriggers', 'toolOutput', 'coldRewrites']) assert.ok(j[k], k);
  assert.equal(j.machine.syntheticLines, 3);
  assert.equal(j.workflows.runCount, 6);
  assert.equal(render(j).length, p.stdout.length - 1); // CLI prints render() plus a newline
});

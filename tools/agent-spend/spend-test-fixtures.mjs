// Transcript fixture builders shared by the agent-spend test files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyze } from './agent-spend.mjs';

export const NOW = Date.parse('2026-06-10T12:00:00Z');
export const SECRET = 'UNIQUE_SECRET_MARKER_9f3a';
export const SID = '11111111-1111-1111-1111-111111111111';

// Scratch dirs are removed when the test process exits.
const tmpDirs = [];
process.on('exit', () => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });
export function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-spend-')); tmpDirs.push(d); return d; }
export function ts(min, base = '2026-06-10T10:00:00Z') { return new Date(Date.parse(base) + min * 60000).toISOString(); }
export function call(id, model, usage, t, extra = {}) {
  return JSON.stringify({ type: 'assistant', timestamp: t, message: { id, model, role: 'assistant', content: [{ type: 'text', text: SECRET }], usage }, ...extra });
}
export const U = (input, output, cr = 0, cw = 0, cc) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: cr, cache_creation_input_tokens: cw, ...(cc ? { cache_creation: cc } : {}) });
export function write(file, lines) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.join('\n') + '\n'); }
export const run = (root, o = {}) => analyze({ roots: [root], now: NOW, ...o });
export const main = (root, sid = SID, proj = 'projA') => path.join(root, proj, sid + '.jsonl');
export const subDir = (root, sid = SID, proj = 'projA') => path.join(root, proj, sid, 'subagents');

export function sub(root, rel, lines, agentType, sid = SID, proj = 'projA') {
  const f = path.join(subDir(root, sid, proj), ...rel);
  write(f, lines);
  if (agentType) fs.writeFileSync(f.slice(0, -'.jsonl'.length) + '.meta.json', JSON.stringify({ agentType }));
  return f;
}

export const summary = (t) => JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: t, message: { role: 'user', content: SECRET } });
export const synthetic = (id, t, model = '<synthetic>', usage = U(0, 0)) => call(id, model, usage, t);

// Assistant line that issues tool_use blocks (names only matter to the meter; input is a secret).
export function toolCall(id, model, usage, t, uses) {
  return JSON.stringify({ type: 'assistant', timestamp: t, message: { id, model, role: 'assistant', usage, content: uses.map(([tid, name]) => ({ type: 'tool_use', id: tid, name, input: { command: SECRET } })) } });
}
// User line carrying tool_result items; content is a string or an array of text parts.
export function toolResult(t, results) {
  return JSON.stringify({ type: 'user', timestamp: t, message: { role: 'user', content: results.map(([tid, content]) => ({ type: 'tool_result', tool_use_id: tid, content })) } });
}
export const big = (n) => SECRET.repeat(Math.ceil(n / SECRET.length)).slice(0, n);

// A busy machine: n chair sessions with compactions, tool output, cold rewrites, subagents and workflow runs.
export function buildRichFixture(root, n = 20) {
  const tools = ['Bash', 'Read', 'Edit', 'Grep', 'Glob', 'Agent', 'mcp__orca__list_worktrees_with_a_very_long_name', 'WebFetch'];
  for (let i = 0; i < n; i++) {
    const sid = `${String(i).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
    const proj = '-home-ubuntu-some-very-long-project-directory-name-' + i;
    const uses = tools.map((t, k) => ['t' + i + '-' + k, t]);
    write(main(root, sid, proj), [
      call('x' + i + 'a', 'claude-opus-4', U(1000 * (i + 1), 100, 0, 300000), ts(0)),
      toolCall('x' + i + 'b', 'claude-opus-4', U(10, 10, 300000), ts(1), uses),
      toolResult(ts(2), uses.map(([id], k) => [id, big(1000 * (k + 1) * (i + 1))])),
      call('x' + i + 'c', 'claude-opus-4', U(10, 10, 200000 + 150000 * (i % 5)), ts(3)),
      summary(new Date(Date.parse(ts(3 + [2, 20, 90][i % 3])) + i).toISOString()), // +i ms: summaries of unrelated sessions never share a timestamp (compaction dedupe keys on it)
      synthetic('syn' + i, ts(61)),
      call('x' + i + 'd', 'claude-sonnet-4', U(10, 10, 20000, 90000), ts(120)),
      call('x' + i + 'e', 'claude-opus-4', U(10, 10, 10000, 70000), ts(300)),
      call('x' + i + 'f', 'claude-sonnet-4', U(10, 10, 5000, 60000), ts(301)),
    ]);
    for (let k = 0; k < 8; k++) {
      const tid = `u${i}-${k}`;
      sub(root, [`agent-${k}.jsonl`], [toolCall(`s${i}-${k}`, 'claude-haiku-4', U(5, 1, 300000, 60000), ts(k), [[tid, 'Read']]), toolResult(ts(k + 1), [[tid, big(100 * (k + 1))]])], 'type' + k, sid, proj);
    }
    for (let w = 0; w < 2; w++) {
      for (let a = 0; a < 3; a++) {
        sub(root, ['workflows', `run-${i}-${w}`, `agent-${a}.jsonl`], [call(`w${i}-${w}-${a}`, 'claude-sonnet-4', U(100, 10, 80000 * (a + 1), 50000), ts(5 + a))], 'wf' + a, sid, proj);
      }
    }
  }
}

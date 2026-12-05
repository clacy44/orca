// Fixture builders for the v3 tests. Trees live under /tmp/claude-1000/meter-v3-fixtures/<name> (METER_V3_FIXTURES overrides).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SECRET } from './spend-test-fixtures.mjs';

export const FIXTURE_ROOT = process.env.METER_V3_FIXTURES || '/tmp/claude-1000/meter-v3-fixtures';

// A clean, empty directory for one test.
export function fixtureDir(name) {
  let base = FIXTURE_ROOT;
  try { fs.mkdirSync(base, { recursive: true }); } catch { base = path.join(os.tmpdir(), 'meter-v3-fixtures'); }
  const d = path.join(base, name);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// Assistant line with extra top-level keys (version, cwd, flags) and explicit content blocks.
export function callV3(id, model, usage, t, top = {}, content = [{ type: 'text', text: SECRET }]) {
  return JSON.stringify({ type: 'assistant', timestamp: t, ...top, message: { id, model, role: 'assistant', content, usage } });
}

// Usage with the optional thinking-token detail.
export const withThinking = (usage, n) => ({ ...usage, output_tokens_details: { thinking_tokens: n } });

export const toolUseBlock = (id, name) => ({ type: 'tool_use', id, name, input: { command: SECRET } });

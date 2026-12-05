import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main, parseArgs, render, runCensus } from './census.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'census.mjs');
const SECRETS = ['SECRETVALUE123', 'SECRETUNKNOWN', 'SECRETHELPER', 'SECRETURLTOKEN', 'SECRETMCPENV', 'SECRETMODEL', 'CRED-CANARY-9', 'SECRETACCOUNT', 'SECRETBODYTEXT'];
const MARKER = 'NEVER-LIST-MARKER-7';

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'census-'));
  made.push(dir);
  return dir;
}

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
}

function fixture() {
  const root = tmp();
  write(path.join(root, 'settings.json'), {
    ultracode: true,
    workflowSizeGuideline: 'small',
    workflowKeywordTriggerEnabled: false,
    autoCompactWindow: 400000,
    modelSettings: { fable: { autoCompactWindow: 1000000, apiKey: 'SECRETMODEL' }, 'sk-SECRETMODEL': { autoCompactWindow: 5 } },
    promptCacheTtl: '1h',
    subagentPromptCacheTtl: '5m',
    idleCompaction: false,
    model: 'claude-opus-4-7[1m]',
    effortLevel: 'sk-ant-SECRETVALUE123',
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000', ANTHROPIC_API_KEY: 'sk-ant-SECRETVALUE123' },
    apiKeyHelper: '/bin/get-secret SECRETHELPER',
    someUnknownKey: 'SECRETUNKNOWN',
    permissions: { allow: ['Bash(echo SECRETUNKNOWN)'] },
    mcpServers: {
      docs: { type: 'http', url: 'https://x.invalid/?token=SECRETURLTOKEN' },
      local: { command: 'npx', args: ['-y', 'pkg'], env: { TOKEN: 'SECRETMCPENV' } }
    }
  });
  write(path.join(root, 'settings.local.json'), { ultracode: 'yes please SECRETUNKNOWN' });
  write(path.join(root, '.credentials.json'), { accessToken: 'CRED-CANARY-9' });
  write(path.join(root, 'agents', 'fast-worker-high.md'), `---\nname: fast-worker-high\nmodel: sonnet\neffort: high\nomitClaudeMd: true\nmaxTurns: 80\nexperimental:\n  cacheTtl: 1h\n---\nBody with ${MARKER} inside. SECRETBODYTEXT\n`);
  write(path.join(root, 'agents', 'reasoner.md'), '---\r\nname: reasoner\r\nmodel: opus\r\neffort: high\r\n---\r\nNo marker here. SECRETBODYTEXT\r\n');
  write(path.join(root, 'agents', 'odd.md'), '---\nmodel: sk-ant-SECRETMODEL\n---\nbody\n');
  write(path.join(root, 'agents', 'oauth-helper.md'), '---\nmodel: sonnet\n---\nCRED-CANARY-9\n');
  write(path.join(root, '.mcp.json'), { mcpServers: { sidecar: { type: 'sse', url: 'https://y.invalid/SECRETURLTOKEN' } } });
  return root;
}

// Records every file the census opens, so a test can prove credential files stay closed.
function spyOnReads(fn) {
  const opened = [];
  const real = fs.readFileSync;
  fs.readFileSync = (p, ...rest) => (opened.push(String(p)), real(p, ...rest));
  try {
    return { result: fn(), opened };
  } finally {
    fs.readFileSync = real;
  }
}

const noSecrets = (text) => SECRETS.forEach((s) => assert.ok(!text.includes(s), `leaked ${s}`));

test('prints allow-listed keys with values and env entries as names only', () => {
  const root = fixture();
  const text = render(runCensus({ roots: [root], includeDefault: false, neverMarker: MARKER, env: {} }));
  assert.match(text, /ultracode: true/);
  assert.match(text, /workflowSizeGuideline: small/);
  assert.match(text, /workflowKeywordTriggerEnabled: false/);
  assert.match(text, /autoCompactWindow: 400000/);
  assert.match(text, /modelSettings\.fable\.autoCompactWindow: 1000000/);
  assert.match(text, /promptCacheTtl: 1h/);
  assert.match(text, /subagentPromptCacheTtl: 5m/);
  assert.match(text, /idleCompaction: false/);
  assert.match(text, /model: claude-opus-4-7\[1m\]/);
  assert.match(text, /env \(names only\): ANTHROPIC_API_KEY, CLAUDE_CODE_AUTO_COMPACT_WINDOW/);
  assert.match(text, /ultracode: \(unrecognised value\)/);
  assert.match(text, /effortLevel: \(unrecognised value\)/);
  noSecrets(text);
});

test('unknown keys never print, by name or value', () => {
  const text = render(runCensus({ roots: [fixture()], includeDefault: false, env: {} }));
  assert.doesNotMatch(text, /apiKeyHelper|someUnknownKey|permissions/);
  noSecrets(text);
});

test('lists agent definitions with model, effort, omitClaudeMd and the never-list marker check', () => {
  const res = runCensus({ roots: [fixture()], includeDefault: false, neverMarker: MARKER, env: {} });
  const by = Object.fromEntries(res.roots[0].agents.map((a) => [a.name, a]));
  assert.deepEqual(by['fast-worker-high'], { name: 'fast-worker-high', model: 'sonnet', effort: 'high', omitClaudeMd: true, maxTurns: 80, cacheTtl: '1h', neverList: true });
  assert.equal(by.reasoner.neverList, false);
  assert.equal(by.reasoner.omitClaudeMd, false);
  assert.equal(by.odd.model, '(unrecognised value)');
  assert.ok(!by['oauth-helper'], 'credential-looking names are skipped');
  assert.equal(runCensus({ roots: [fixture()], includeDefault: false, env: {} }).roots[0].agents[0].neverList, null);
  const text = render(res);
  assert.match(text, /fast-worker-high {2}model=sonnet effort=high omitClaudeMd=true maxTurns=80 cacheTtl=1h neverList=yes/);
  assert.match(text, /reasoner {2}model=opus effort=high omitClaudeMd=false maxTurns=- cacheTtl=- neverList=NO/);
  assert.ok(!text.includes(MARKER));
  noSecrets(text);
});

test('lists MCP server names and transports without commands, urls or env', () => {
  const res = runCensus({ roots: [fixture()], includeDefault: false, env: {} });
  const got = res.roots[0].mcpServers.map((s) => `${s.name}:${s.transport}:${s.source}`).sort();
  assert.deepEqual(got, ['docs:http:settings.json', 'local:stdio:settings.json', 'sidecar:sse:.mcp.json']);
  noSecrets(render(res));
});

test('never opens a credential file', () => {
  const root = fixture();
  const { result, opened } = spyOnReads(() => runCensus({ roots: [root], includeDefault: false, neverMarker: MARKER, env: {} }));
  assert.ok(opened.length > 0);
  assert.ok(!opened.some((p) => /credential|oauth/i.test(p)), opened.join(', '));
  noSecrets(render(result));
});

test('the claude.json file is opened only when named, and only its mcpServers key is used', () => {
  const root = fixture();
  const cj = path.join(tmp(), '.claude.json');
  write(cj, { oauthAccount: { emailAddress: 'SECRETACCOUNT@x.invalid' }, mcpServers: { figma: { type: 'http', url: 'https://z.invalid/SECRETURLTOKEN' } } });
  const without = spyOnReads(() => runCensus({ roots: [root], includeDefault: false, env: {} }));
  assert.ok(!without.opened.includes(cj));
  const withFile = runCensus({ roots: [root], includeDefault: false, claudeJson: cj, env: {} });
  assert.deepEqual(withFile.claudeJson.mcpServers, [{ name: 'figma', transport: 'http' }]);
  noSecrets(render(withFile));
});

test('covers the default settings folder plus every --root, once each', () => {
  const dflt = tmp();
  write(path.join(dflt, 'settings.json'), { ultracode: false });
  const extra = fixture();
  const res = runCensus({ roots: [extra, dflt], env: { CLAUDE_CONFIG_DIR: dflt, CLAUDE_CODE_EFFORT_LEVEL: 'secret-ish', HOME: '/x', PATH: '/y' } });
  assert.deepEqual(res.roots.map((r) => r.path), [dflt, extra]);
  assert.deepEqual(res.processEnv, ['CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CONFIG_DIR']);
  assert.ok(!render(res).includes('secret-ish'));
  assert.equal(runCensus({ roots: [extra], includeDefault: false, env: {} }).roots.length, 1);
});

test('missing folders and broken JSON are reported, not fatal', () => {
  const root = tmp();
  write(path.join(root, 'settings.json'), '{ not json SECRETVALUE123');
  const text = render(runCensus({ roots: [root, path.join(root, 'nope')], includeDefault: false, env: {} }));
  assert.match(text, /settings\.json \(unreadable or not an object\)/);
  assert.match(text, /nope \(missing\)/);
  noSecrets(text);
});

test('the command prints text or JSON and never a secret; bad flags exit 2', () => {
  const root = fixture();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: root, HOME: tmp() };
  const text = spawnSync('node', [SCRIPT, '--never-marker', MARKER], { encoding: 'utf8', env });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /fast-worker-high/);
  noSecrets(text.stdout);
  const json = spawnSync('node', [SCRIPT, '--json', '--no-default', '--root', root], { encoding: 'utf8', env });
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).roots[0].path, root);
  noSecrets(json.stdout);
  const bad = spawnSync('node', [SCRIPT, '--bogus'], { encoding: 'utf8', env });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /usage:/);
});

test('argument parsing', () => {
  assert.deepEqual(parseArgs(['--root', 'a', '--root', 'b', '--no-default']).roots, ['a', 'b']);
  assert.throws(() => parseArgs(['--root']), /needs a value/);
  const err = [];
  assert.equal(main(['--root'], { out() {}, err: (s) => err.push(s) }), 2);
});

test('a file name that would be filtered as a name never prints through the fallback', () => {
  const root = tmp();
  write(path.join(root, 'agents', 'sk-live-FALLBACKXYZ.md'), '---\nmodel: sonnet\n---\nbody\n');
  write(path.join(root, 'agents', 'ok-name.md'), '---\nmodel: sonnet\n---\nbody\n');
  const res = runCensus({ roots: [root], includeDefault: false, env: {} });
  assert.deepEqual(res.roots[0].agents.map((a) => a.name).sort(), ['(unprintable name)', 'ok-name']);
  assert.ok(!render(res).includes('FALLBACKXYZ'));
});

test('symlinked agent files and folders are counted, but never through a credential-looking name', { skip: process.platform === 'win32' }, () => {
  const root = tmp();
  const store = tmp();
  write(path.join(store, 'linked-agent.md'), '---\nmodel: sonnet\n---\nbody\n');
  write(path.join(store, 'oauth-notes.md'), '---\nmodel: sonnet\n---\nCRED-CANARY-9\n');
  write(path.join(store, 'folder', 'in-folder.md'), '---\nmodel: sonnet\n---\nbody\n');
  fs.mkdirSync(path.join(root, 'agents'));
  fs.symlinkSync(path.join(store, 'linked-agent.md'), path.join(root, 'agents', 'linked-agent.md'));
  fs.symlinkSync(path.join(store, 'oauth-notes.md'), path.join(root, 'agents', 'harmless-name.md'));
  fs.symlinkSync(path.join(store, 'folder'), path.join(root, 'agents', 'folder'));
  fs.symlinkSync(path.join(store, 'missing.md'), path.join(root, 'agents', 'dangling.md'));
  const res = runCensus({ roots: [root], includeDefault: false, env: {} });
  assert.deepEqual(res.roots[0].agents.map((a) => a.name).sort(), ['in-folder', 'linked-agent']);
  assert.ok(!JSON.stringify(res).includes('CRED-CANARY-9'));
});

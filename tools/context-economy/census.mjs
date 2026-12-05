#!/usr/bin/env node
// Read-only settings census. Prints allow-listed keys and their values, env entry names, agent
// definitions and MCP server names. Anything else in a file is read into memory and dropped.
// Usage: node census.mjs [--root <dir>]... [--never-marker <text>] [--claude-json <file>] [--no-default] [--json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETTINGS_FILES = ['settings.json', 'settings.local.json'];
const CREDENTIAL_NAME = /credential|oauth|keychain|secret|\.pem$|\.key$/i;
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,59}$/;
const ENV_NAME_OK = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;
const SECRETISH = /sk-|key|token|secret|pass/i;
const RELEVANT_ENV = /AUTO_?COMPACT|IDLE_COMPACT|EFFORT|CACHE_TTL|PROMPT_CACHING|SUBAGENT_MODEL|AUTOUPDATE|AUTO_UPDATE|DISABLE_UPDATES|WORKFLOW|CONFIG_DIR/;
const TRANSPORTS = new Set(['stdio', 'sse', 'http', 'ws']);

const isBool = (v) => typeof v === 'boolean';
const isCount = (v) => Number.isInteger(v) && v >= 0 && v < 1e10;
const oneOf = (...xs) => (v) => xs.includes(v);
const isModelName = (v) => typeof v === 'string' && NAME_OK.test(v) && !SECRETISH.test(v);

// The only top-level settings keys whose values may be printed.
const SCALAR_KEYS = {
  ultracode: isBool,
  workflowSizeGuideline: oneOf('unrestricted', 'small', 'medium', 'large'),
  workflowKeywordTriggerEnabled: isBool,
  disableWorkflows: isBool,
  autoCompactWindow: isCount,
  autoCompactEnabled: isBool,
  idleCompaction: isBool,
  promptCacheTtl: oneOf('5m', '1h'),
  subagentPromptCacheTtl: oneOf('5m', '1h'),
  model: isModelName,
  effortLevel: isModelName,
  autoUpdatesChannel: oneOf('latest', 'stable')
};

const printable = (name) => (typeof name === 'string' && ENV_NAME_OK.test(name) ? name : '(unprintable name)');
const serverName = (name) => (/^[\w.@:-]{1,80}$/.test(name) && !SECRETISH.test(name) ? name : '(unprintable name)');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Single choke point for opening files: credential-looking names are refused before any read.
function readText(file, explicit = false) {
  if (!explicit && CREDENTIAL_NAME.test(path.basename(file))) return null;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJson(file, explicit) {
  const raw = readText(file, explicit);
  if (raw === null) return { missing: true };
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return { invalid: true };
  }
}

function transportOf(def) {
  if (!isObject(def)) return 'unknown';
  if (typeof def.type === 'string' && TRANSPORTS.has(def.type)) return def.type;
  if ('command' in def) return 'stdio';
  if ('url' in def) return 'url';
  return 'unknown';
}

function mcpServersOf(map) {
  if (!isObject(map)) return [];
  return Object.keys(map).sort().map((name) => ({ name: serverName(name), transport: transportOf(map[name]) }));
}

function censusSettings(json) {
  const out = { keys: {}, env: [], mcpServers: mcpServersOf(json.mcpServers) };
  for (const [key, valid] of Object.entries(SCALAR_KEYS)) {
    if (key in json) out.keys[key] = valid(json[key]) ? json[key] : '(unrecognised value)';
  }
  if (isObject(json.modelSettings)) {
    for (const model of Object.keys(json.modelSettings).sort()) {
      const entry = json.modelSettings[model];
      if (!isModelName(model) || !isObject(entry) || !('autoCompactWindow' in entry)) continue;
      out.keys[`modelSettings.${model}.autoCompactWindow`] = isCount(entry.autoCompactWindow) ? entry.autoCompactWindow : '(unrecognised value)';
    }
  }
  if (isObject(json.env)) out.env = Object.keys(json.env).sort().map(printable);
  return out;
}

function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  if (!m) return { fm: {}, body: src };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([A-Za-z][\w-]*):\s*(.*?)\s*$/.exec(line);
    if (kv && !(kv[1] in fm)) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { fm, body: m[2] };
}

function agentFiles(dir, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, e.name);
    let kind = e;
    if (e.isSymbolicLink()) {
      // Follow the link, but refuse a credential-looking target as well as a credential-looking link name.
      try {
        if (CREDENTIAL_NAME.test(path.basename(fs.realpathSync(full)))) continue;
        kind = fs.statSync(full);
      } catch {
        continue;
      }
    }
    if (kind.isDirectory() && depth < 2) files.push(...agentFiles(full, depth + 1));
    else if (kind.isFile() && e.name.endsWith('.md')) files.push(full);
  }
  return files;
}

const pick = (v, valid) => (v === undefined ? null : valid(v) ? v : '(unrecognised value)');

function censusAgent(file, neverMarker) {
  const src = readText(file);
  if (src === null) return null;
  const { fm, body } = parseFrontmatter(src);
  const base = path.basename(file, '.md');
  const printableName = (n) => (typeof n === 'string' && NAME_OK.test(n) && !SECRETISH.test(n) ? n : null);
  return {
    name: printableName(fm.name) || printableName(base) || '(unprintable name)',
    model: pick(fm.model, isModelName),
    effort: pick(fm.effort, isModelName),
    omitClaudeMd: fm.omitClaudeMd === 'true',
    maxTurns: pick(fm.maxTurns === undefined ? undefined : Number(fm.maxTurns), isCount),
    cacheTtl: pick(fm.cacheTtl, oneOf('5m', '1h')),
    neverList: neverMarker ? body.includes(neverMarker) : null
  };
}

function censusRoot(root, neverMarker) {
  const res = { path: root, exists: fs.existsSync(root), settings: [], agents: [], mcpServers: [] };
  if (!res.exists) return res;
  for (const name of SETTINGS_FILES) {
    const parsed = readJson(path.join(root, name));
    if (parsed.missing) continue;
    if (parsed.invalid || !isObject(parsed.value)) {
      res.settings.push({ file: name, unreadable: true });
      continue;
    }
    const { mcpServers, ...rest } = censusSettings(parsed.value);
    res.settings.push({ file: name, ...rest });
    res.mcpServers.push(...mcpServers.map((s) => ({ ...s, source: name })));
  }
  const mcp = readJson(path.join(root, '.mcp.json'));
  if (isObject(mcp.value)) res.mcpServers.push(...mcpServersOf(mcp.value.mcpServers).map((s) => ({ ...s, source: '.mcp.json' })));
  res.agents = agentFiles(path.join(root, 'agents')).map((f) => censusAgent(f, neverMarker)).filter(Boolean);
  return res;
}

export function defaultRoot(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export function runCensus({ roots = [], includeDefault = true, neverMarker = '', claudeJson = '', env = process.env } = {}) {
  const all = [...(includeDefault ? [defaultRoot(env)] : []), ...roots].map((r) => path.resolve(r));
  const seen = new Set();
  const out = { roots: [], processEnv: Object.keys(env).filter((k) => RELEVANT_ENV.test(k)).map(printable).sort() };
  for (const r of all) {
    let real = r;
    try {
      real = fs.realpathSync(r);
    } catch {
      /* missing roots are reported as such */
    }
    if (seen.has(real)) continue;
    seen.add(real);
    out.roots.push(censusRoot(r, neverMarker));
  }
  if (claudeJson) {
    const parsed = readJson(path.resolve(claudeJson), true);
    out.claudeJson = { mcpServers: parsed.value && isObject(parsed.value) ? mcpServersOf(parsed.value.mcpServers) : [] };
  }
  return out;
}

const show = (v) => (v === null ? '-' : String(v));

export function render(result) {
  const l = [];
  for (const r of result.roots) {
    l.push(`== ${r.path}${r.exists ? '' : ' (missing)'}`);
    for (const s of r.settings) {
      l.push(`${s.file}${s.unreadable ? ' (unreadable or not an object)' : ''}`);
      for (const [k, v] of Object.entries(s.keys || {})) l.push(`  ${k}: ${v}`);
      if (s.env && s.env.length) l.push(`  env (names only): ${s.env.join(', ')}`);
    }
    l.push(`agents (${r.agents.length}):`);
    for (const a of r.agents) {
      const never = a.neverList === null ? 'n/a' : a.neverList ? 'yes' : 'NO';
      l.push(`  ${a.name}  model=${show(a.model)} effort=${show(a.effort)} omitClaudeMd=${a.omitClaudeMd} maxTurns=${show(a.maxTurns)} cacheTtl=${show(a.cacheTtl)} neverList=${never}`);
    }
    l.push(`mcp servers (${r.mcpServers.length}):`);
    for (const s of r.mcpServers) l.push(`  ${s.name}  transport=${s.transport}  (${s.source})`);
  }
  if (result.claudeJson) {
    l.push(`== claude-json mcp servers (${result.claudeJson.mcpServers.length}):`);
    for (const s of result.claudeJson.mcpServers) l.push(`  ${s.name}  transport=${s.transport}`);
  }
  l.push(`process env set (names only): ${result.processEnv.join(', ') || '-'}`);
  return `${l.join('\n')}\n`;
}

const USAGE = 'usage: node census.mjs [--root <dir>]... [--never-marker <text>] [--claude-json <file>] [--no-default] [--json]';

export function parseArgs(argv) {
  const o = { roots: [], includeDefault: true, json: false, neverMarker: '', claudeJson: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--root') o.roots.push(value());
    else if (a === '--never-marker') o.neverMarker = value();
    else if (a === '--claude-json') o.claudeJson = value();
    else if (a === '--no-default') o.includeDefault = false;
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

export function main(argv, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  try {
    const opts = parseArgs(argv);
    const result = runCensus(opts);
    io.out(opts.json ? `${JSON.stringify(result, null, 2)}\n` : render(result));
    return 0;
  } catch (err) {
    io.err(`census: ${err.message}\n${USAGE}\n`);
    return 2;
  }
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = main(process.argv.slice(2));

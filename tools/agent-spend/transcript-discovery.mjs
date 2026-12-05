// Finds Claude Code transcript roots and files on disk. Windows-aware: path flavour follows the target platform.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function listDir(d) {
  try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return null; }
}

// Orca userData dirs, mirroring src/cli/runtime/metadata.ts:50-69 (ORCA_USER_DATA_PATH, darwin, win32 %APPDATA%, linux XDG).
// 'orca-dev' is the dev-build profile (src/main/startup/configure-process.ts:184); 'Orca' is the post-app.setName spelling
// (src/main/index.ts:2348), which only differs on case-sensitive filesystems.
function orcaUserDataDirs(home, platform, env, P) {
  const names = platform === 'linux' ? ['orca', 'orca-dev', 'Orca'] : ['orca', 'orca-dev'];
  let base;
  if (platform === 'win32') base = env.APPDATA || P.join(home, 'AppData', 'Roaming');
  else if (platform === 'darwin') base = P.join(home, 'Library', 'Application Support');
  else base = env.XDG_CONFIG_HOME || P.join(home, '.config');
  const dirs = names.map((n) => P.join(base, n));
  if (env.ORCA_USER_DATA_PATH) dirs.unshift(env.ORCA_USER_DATA_PATH);
  const fold = platform === 'win32' || platform === 'darwin';
  const seen = new Set();
  return dirs.filter((d) => { const k = fold ? d.toLowerCase() : d; if (seen.has(k)) return false; seen.add(k); return true; });
}

// Normalised root key: separators collapsed, trailing separator stripped, lower-cased where the filesystem folds case.
function rootKey(root, platform) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  let n = P.normalize(root);
  while (n.length > 1 && /[\\/]$/.test(n) && n !== P.parse(n).root) n = n.slice(0, -1);
  return { n, key: platform === 'win32' || platform === 'darwin' ? n.toLowerCase() : n };
}

// Normalised, de-duplicated roots, first occurrence wins (so the home root stays first).
export function dedupeRoots(roots, platform = process.platform) {
  const seen = new Set(), out = [];
  for (const r of roots) {
    const { n, key } = rootKey(r, platform);
    if (seen.has(key)) continue;
    seen.add(key); out.push(n);
  }
  return out;
}

// Lane config dirs are `<userData>/claude-lanes/<principalId>/`, used verbatim as CLAUDE_CONFIG_DIR
// (src/shared/lane-path-containment.ts:7, src/main/claude-accounts/claude-lanes-root.ts:13,
// src/main/claude-accounts/principal-credential-lane.ts:61-67); Claude writes transcripts to <lane>/projects.
export function defaultRoots(home = os.homedir(), platform = process.platform, env = process.env) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const roots = [P.join(home, '.claude', 'projects')];
  const own = env.CLAUDE_CONFIG_DIR ? P.join(env.CLAUDE_CONFIG_DIR, 'projects') : null;
  if (own && !roots.includes(own)) roots.push(own);
  const dirs = orcaUserDataDirs(home, platform, env, P);
  let found = false;
  for (const ud of dirs) {
    const lanes = P.join(ud, 'claude-lanes');
    const ents = listDir(lanes);
    if (!ents) continue;
    found = true;
    for (const e of ents) if (e.isDirectory()) roots.push(P.join(lanes, e.name, 'projects'));
  }
  // Nothing found: name the primary location so the "roots missing" line says where we looked.
  if (!found) roots.push(P.join(dirs[0], 'claude-lanes', '*', 'projects'));
  // The same tree can arrive twice (CLAUDE_CONFIG_DIR inside a lane, win32 case differences, a trailing separator).
  return dedupeRoots(roots, platform);
}

// rel is a path below `subagents/`; either separator, so a Windows path classifies the same on any host.
export function classifySubagentPath(rel) {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  const workflow = parts.length > 1 && parts[0] === 'workflows';
  return { workflow, runId: workflow ? (parts.length > 2 ? parts[1] : '(none)') : null };
}

function walkSub(dir, out) {
  const ents = listDir(dir);
  if (!ents) return;
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSub(p, out);
    else if (e.isFile() && e.name.startsWith('agent-') && e.name.endsWith('.jsonl')) out.push(p);
  }
}

function readAgentType(jsonlPath) {
  const meta = jsonlPath.slice(0, -'.jsonl'.length) + '.meta.json';
  try {
    const t = JSON.parse(fs.readFileSync(meta, 'utf8')).agentType;
    return typeof t === 'string' && t ? t : 'unknown';
  } catch { return 'unknown'; }
}

export function discover(roots, sessions) {
  const transcripts = [];
  const missing = [];
  const used = [];
  const want = sessions && sessions.length ? new Set(sessions) : null;
  for (const root of roots) {
    const projects = listDir(root);
    if (!projects) { missing.push(root); continue; }
    used.push(root);
    for (const pr of projects) {
      if (!pr.isDirectory()) continue;
      const pdir = path.join(root, pr.name);
      for (const e of listDir(pdir) || []) {
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          const sid = e.name.slice(0, -6);
          if (want && !want.has(sid)) continue;
          transcripts.push({ file: path.join(pdir, e.name), kind: 'main', root, project: pr.name, sessionId: sid, agentType: null, runId: null });
        } else if (e.isDirectory()) {
          if (want && !want.has(e.name)) continue;
          const subRoot = path.join(pdir, e.name, 'subagents');
          const files = [];
          walkSub(subRoot, files);
          for (const f of files.sort()) {
            const { workflow, runId } = classifySubagentPath(path.relative(subRoot, f));
            const t = readAgentType(f);
            transcripts.push({ file: f, kind: 'sub', root, project: pr.name, sessionId: e.name, agentType: workflow ? 'workflow:' + t : t, runId });
          }
        }
      }
    }
  }
  transcripts.sort((a, b) => (a.kind === b.kind ? (a.file < b.file ? -1 : 1) : a.kind === 'main' ? -1 : 1));
  return { transcripts, missing, used };
}

#!/usr/bin/env node
// Exact-change hash (rule 13): one sha256 over the sorted per-path rows of a change.
// Usage: node change-hash.mjs --base <sha> [--repo <dir>] [--committed <sha>] [--list]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BUFFER = 1024 * 1024 * 1024;
const DELETED = 'deleted';
const CHUNK_CHARS = 20000;

class HashError extends Error {}

function git(repo, args, { input, env } = {}) {
  try {
    return execFileSync('git', ['--literal-pathspecs', '-c', 'sparse.expectFilesOutsideOfPatterns=true', '-C', repo, ...args], {
      input,
      maxBuffer: MAX_BUFFER,
      stdio: ['pipe', 'pipe', 'pipe'],
      // Read-only: keep git from refreshing and rewriting the index.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...env }
    });
  } catch (err) {
    const detail = err.stderr ? err.stderr.toString().trim() : String(err.message);
    throw new HashError(`git ${args[0]} failed: ${detail}`);
  }
}

const gitText = (repo, args, opts) => git(repo, args, opts).toString('utf8').trim();

// NUL-separated git output. A name that is not valid UTF-8 cannot be decoded back to its bytes, so fail closed.
function splitNul(buf) {
  const out = [];
  let start = 0;
  for (let i = 0; i <= buf.length; i++) {
    if (i < buf.length && buf[i] !== 0) continue;
    if (i > start) {
      const raw = buf.subarray(start, i);
      const str = raw.toString('utf8');
      if (!Buffer.from(str, 'utf8').equals(raw)) throw new HashError(`path is not valid UTF-8: ${JSON.stringify(str)}`);
      out.push(str);
    }
    start = i + 1;
  }
  return out;
}

function resolveCommit(repo, rev, label) {
  try {
    return gitText(repo, ['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`]);
  } catch {
    throw new HashError(`${label} is not a commit: ${rev}`);
  }
}

// Paths in the change: tracked differences against base plus untracked, non-ignored files.
// Submodule content is ignored: `git add -A` records only the submodule HEAD, so only a moved HEAD is a change.
function listPaths(repo, base, committed) {
  const diffArgs = ['diff', '--no-renames', '--no-ext-diff', '--ignore-submodules=dirty', '--name-status', '-z', base];
  if (committed) diffArgs.push(committed);
  const tokens = splitNul(git(repo, [...diffArgs, '--']));
  const paths = new Set();
  for (let i = 0; i + 1 < tokens.length; i += 2) paths.add(tokens[i + 1]);
  const others = committed ? [] : splitNul(git(repo, ['ls-files', '--others', '--exclude-standard', '-z']));
  for (const p of others) paths.add(p);
  return { paths: [...paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))), others: new Set(others) };
}

function inChunks(paths, fn) {
  let chunk = [];
  let size = 0;
  for (const p of paths) {
    if (size + p.length > CHUNK_CHARS) {
      fn(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(p);
    size += p.length + 1;
  }
  if (chunk.length) fn(chunk);
}

// True for a path with a symlink among its parent directories in the working tree.
function symlinkedPaths(repo) {
  const isLink = new Map();
  const linkAt = (rel) => {
    if (!isLink.has(rel)) {
      let link = false;
      try {
        link = fs.lstatSync(path.join(repo, rel)).isSymbolicLink();
      } catch {
        // missing parent: nothing to follow
      }
      isLink.set(rel, link);
    }
    return isLink.get(rel);
  };
  return (p) => {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) if (linkAt(parts.slice(0, i).join('/'))) return true;
    return false;
  };
}

const INDEX_ROW = /^(\d{6}) ([0-9a-f]+) 0\t([\s\S]*)$/; // ls-files -s, stage 0
const TREE_ROW = /^(\d{6}) \w+ ([0-9a-f]+)\t([\s\S]*)$/; // ls-tree

function parseRows(buf, re) {
  const found = new Map();
  for (const rec of splitNul(buf)) {
    const m = re.exec(rec);
    if (m) found.set(m[3], { mode: m[1], oid: m[2] });
  }
  return found;
}

// Working rows are what `git add -A` would record, computed in a throwaway index and object
// directory so the repository is untouched. That reuses git's own rules for line endings,
// filters, modes, symlinks and submodules, the same ones a later commit goes through.
function workingRows(repo, paths, others) {
  for (const p of others) if (p.endsWith('/')) throw new HashError(`unsupported directory in the change: ${p} (untracked nested repository?)`);
  const tracked = new Set();
  inChunks(paths, (chunk) => splitNul(git(repo, ['ls-files', '-z', '--', ...chunk])).forEach((p) => tracked.add(p)));
  // A path in neither set (removed from the index, or ignored) is not in the tree even if a file stays on disk.
  // A path below a symlink cannot be added; git add -A records the symlink and drops it.
  const linked = symlinkedPaths(repo);
  const present = paths.filter((p) => (tracked.has(p) || others.has(p)) && !linked(p));
  if (!present.length) return new Map();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'change-hash-index-'));
  try {
    const gitPath = (name) => path.resolve(repo, gitText(repo, ['rev-parse', '--git-path', name]));
    const realIndex = gitPath('index');
    const index = path.join(scratch, 'index');
    if (fs.existsSync(realIndex)) {
      fs.copyFileSync(realIndex, index);
      const st = fs.statSync(realIndex);
      fs.utimesSync(index, st.atime, st.mtime);
    }
    fs.mkdirSync(path.join(scratch, 'objects'));
    // The alternates variable is a delimiter-separated list; a C-quoted entry survives a delimiter in the path.
    const quoted = (p) => '"' + p.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    const env = { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted(gitPath('objects')) };
    // `add -A -- <path>` exits 1 for a tracked path under an ignore rule; `add -u` takes tracked paths, and
    // untracked ones come from --exclude-standard so they are never ignored.
    // Skip-worktree (sparse) entries are left out of `add -u`, which rejects any path outside the sparse definition
    // (git() keeps the bit on files that exist outside it, so they match what `git add -A` records); their rows come from the copied index.
    // Split index is off so the add writes a full index in the scratch folder, not a sharedindex file in .git.
    const skipped = new Set();
    inChunks(present.filter((p) => tracked.has(p)), (chunk) => {
      for (const rec of splitNul(git(repo, ['ls-files', '-t', '-z', '--', ...chunk]))) if (rec.startsWith('S ')) skipped.add(rec.slice(2));
    });
    const trackedPresent = present.filter((p) => tracked.has(p) && !skipped.has(p));
    const newPresent = present.filter((p) => !tracked.has(p));
    const addInScratch = (args) => (chunk) => git(repo, ['-c', 'core.splitIndex=false', 'add', ...args, '--', ...chunk], { env });
    inChunks(trackedPresent, addInScratch(['-u']));
    inChunks(newPresent, addInScratch([]));
    const rows = new Map();
    inChunks(present, (chunk) => parseRows(git(repo, ['ls-files', '-s', '-z', '--', ...chunk], { env }), INDEX_ROW).forEach((row, p) => rows.set(p, row)));
    return rows;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function committedRows(repo, commit, paths) {
  const found = new Map();
  inChunks(paths, (chunk) => {
    for (const [p, row] of parseRows(git(repo, ['ls-tree', '-r', '-z', commit, '--', ...chunk]), TREE_ROW)) found.set(p, row);
  });
  return found;
}

const showPath = (p) => (/[\t\n\r\\"]/.test(p) ? JSON.stringify(p) : p);

export function computeChange({ base, repo = process.cwd(), committed }) {
  if (!base) throw new HashError('--base is required');
  const top = gitText(path.resolve(repo), ['rev-parse', '--show-toplevel']);
  const baseSha = resolveCommit(top, base, 'base');
  const commitSha = committed ? resolveCommit(top, committed, 'committed') : null;
  const { paths, others } = listPaths(top, baseSha, commitSha);
  const found = commitSha ? committedRows(top, commitSha, paths) : workingRows(top, paths, others);
  const rows = paths.map((p) => {
    const hit = found.get(p);
    return hit ? `${showPath(p)}\t${hit.mode}\t${hit.oid}` : `${showPath(p)}\t${DELETED}`;
  });
  const hash = createHash('sha256').update(rows.map((r) => `${r}\n`).join('')).digest('hex');
  return { hash, rows, base: baseSha, committed: commitSha };
}

const USAGE = 'usage: node change-hash.mjs --base <sha> [--repo <dir>] [--committed <sha>] [--list]';

export function parseArgs(argv) {
  const out = { list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') out.list = true;
    else if (a === '--base' || a === '--repo' || a === '--committed') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new HashError(`${a} needs a value`);
      out[a.slice(2)] = v;
    } else if (a === '--help' || a === '-h') out.help = true;
    else throw new HashError(`unknown argument: ${a}`);
  }
  return out;
}

export function main(argv, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  try {
    const opts = parseArgs(argv);
    if (opts.help) {
      io.out(`${USAGE}\n`);
      return 0;
    }
    if (!opts.base) throw new HashError(USAGE);
    const { hash, rows } = computeChange(opts);
    io.out(`${hash}\n`);
    if (opts.list) io.out(rows.map((r) => `${r}\n`).join(''));
    return 0;
  } catch (err) {
    if (!(err instanceof HashError)) throw err;
    io.err(`change-hash: ${err.message}\n`);
    return 2;
  }
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = main(process.argv.slice(2));

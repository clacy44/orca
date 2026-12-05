import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeChange, main } from './change-hash.mjs';

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'change-hash.mjs');
const POSIX = process.platform !== 'win32';

// Isolate from the user's git configuration.
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Test';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'test@example.invalid';

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function makeRepo(files = { 'a.txt': 'one\n', 'keep.txt': 'keep\n' }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'change-hash-')));
  made.push(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return { dir, base: git(dir, 'rev-parse', 'HEAD') };
}

const put = (dir, name, body) => fs.writeFileSync(path.join(dir, name), body);
const rowFor = (res, name) => res.rows.find((r) => r.startsWith(`${name}\t`));

test('an untracked file is part of the change and its content moves the hash', () => {
  const { dir, base } = makeRepo();
  const clean = computeChange({ base, repo: dir });
  assert.deepEqual(clean.rows, []);
  put(dir, 'new.txt', 'hello\n');
  const a = computeChange({ base, repo: dir });
  assert.match(rowFor(a, 'new.txt'), /^new\.txt\t100644\t[0-9a-f]{40}$/);
  put(dir, 'new.txt', 'hello!\n');
  const b = computeChange({ base, repo: dir });
  assert.notEqual(a.hash, b.hash);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
});

test('an ignored file is not part of the change', () => {
  const { dir, base } = makeRepo({ '.gitignore': 'skip.txt\n', 'a.txt': 'x\n' });
  put(dir, 'skip.txt', 'ignored\n');
  assert.deepEqual(computeChange({ base, repo: dir }).rows, []);
});

test('a deleted file gets a deletion marker', () => {
  const { dir, base } = makeRepo();
  fs.unlinkSync(path.join(dir, 'a.txt'));
  const res = computeChange({ base, repo: dir });
  assert.equal(rowFor(res, 'a.txt'), 'a.txt\tdeleted');
});

test('a binary file counts, byte for byte', () => {
  const { dir, base } = makeRepo();
  const bin = Buffer.from([0, 1, 2, 255, 0, 7]);
  fs.writeFileSync(path.join(dir, 'blob.bin'), bin);
  const a = computeChange({ base, repo: dir });
  bin[3] = 254;
  fs.writeFileSync(path.join(dir, 'blob.bin'), bin);
  const b = computeChange({ base, repo: dir });
  assert.ok(rowFor(a, 'blob.bin'));
  assert.notEqual(a.hash, b.hash);
});

test('staging does not change the hash, including renames and partial staging', () => {
  const { dir, base } = makeRepo();
  put(dir, 'new.txt', 'n\n');
  put(dir, 'a.txt', 'two\n');
  git(dir, 'mv', 'keep.txt', 'moved.txt');
  const before = computeChange({ base, repo: dir });
  git(dir, 'add', 'new.txt');
  const partial = computeChange({ base, repo: dir });
  git(dir, 'add', '-A');
  const full = computeChange({ base, repo: dir });
  assert.equal(before.hash, partial.hash);
  assert.equal(before.hash, full.hash);
  assert.equal(rowFor(full, 'keep.txt'), 'keep.txt\tdeleted');
  assert.ok(rowFor(full, 'moved.txt'));
});

test('a symlink is hashed as its link text and never followed', { skip: !POSIX }, () => {
  const { dir, base } = makeRepo();
  put(dir, 'target.txt', 'first\n');
  fs.symlinkSync('target.txt', path.join(dir, 'link'));
  const a = computeChange({ base, repo: dir });
  const textHash = execFileSync('git', ['-C', dir, 'hash-object', '--stdin'], { input: 'target.txt', encoding: 'utf8' }).trim();
  assert.equal(rowFor(a, 'link'), `link\t120000\t${textHash}`);
  put(dir, 'target.txt', 'second\n');
  const b = computeChange({ base, repo: dir });
  assert.equal(rowFor(b, 'link'), rowFor(a, 'link'));
  fs.unlinkSync(path.join(dir, 'link'));
  fs.symlinkSync('other.txt', path.join(dir, 'link'));
  assert.notEqual(computeChange({ base, repo: dir }).hash, b.hash);
});

test('the executable bit is part of the row', { skip: !POSIX }, () => {
  const { dir, base } = makeRepo();
  put(dir, 'run.sh', '#!/bin/sh\n');
  const plain = computeChange({ base, repo: dir });
  fs.chmodSync(path.join(dir, 'run.sh'), 0o755);
  const exec = computeChange({ base, repo: dir });
  assert.match(rowFor(exec, 'run.sh'), /\t100755\t/);
  assert.notEqual(plain.hash, exec.hash);
});

test('committed parity: the committed range hashes the same as the working tree', () => {
  const { dir, base } = makeRepo();
  put(dir, 'a.txt', 'changed\n');
  put(dir, 'new.txt', 'new\n');
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 9, 0, 9]));
  fs.unlinkSync(path.join(dir, 'keep.txt'));
  if (POSIX) {
    put(dir, 'target.txt', 't\n');
    fs.symlinkSync('target.txt', path.join(dir, 'link'));
    put(dir, 'run.sh', '#!/bin/sh\n');
    fs.chmodSync(path.join(dir, 'run.sh'), 0o755);
  }
  const working = computeChange({ base, repo: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  const committed = computeChange({ base, repo: dir, committed: 'HEAD' });
  assert.deepEqual(committed.rows, working.rows);
  assert.equal(committed.hash, working.hash);
  assert.equal(computeChange({ base, repo: dir }).hash, working.hash);
});

test('committed parity holds under line-ending conversion', () => {
  const { dir, base } = makeRepo({ '.gitattributes': '*.txt text eol=crlf\n', 'a.txt': 'x\r\n' });
  put(dir, 'new.txt', 'line1\r\nline2\r\n');
  const working = computeChange({ base, repo: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'crlf');
  assert.equal(computeChange({ base, repo: dir, committed: 'HEAD' }).hash, working.hash);
});

test('a commit that leaves out a new file no longer matches', () => {
  const { dir, base } = makeRepo();
  put(dir, 'a.txt', 'changed\n');
  put(dir, 'new.txt', 'new\n');
  const working = computeChange({ base, repo: dir });
  git(dir, 'commit', '-q', '-a', '-m', 'partial');
  const committed = computeChange({ base, repo: dir, committed: 'HEAD' });
  assert.notEqual(committed.hash, working.hash);
  assert.equal(rowFor(committed, 'new.txt'), undefined);
});

test('an untracked nested repository is rejected loudly', () => {
  const { dir, base } = makeRepo();
  const nested = path.join(dir, 'inner');
  fs.mkdirSync(nested);
  git(nested, 'init', '-q');
  put(nested, 'f.txt', 'x\n');
  git(nested, 'add', '-A');
  git(nested, 'commit', '-q', '-m', 'inner');
  assert.throws(() => computeChange({ base, repo: dir }), /unsupported directory.*inner/);
});

test('paths with spaces and unusual characters survive', () => {
  const { dir, base } = makeRepo();
  put(dir, 'with space.txt', 'a\n');
  put(dir, 'tab\there.txt', 'b\n');
  const res = computeChange({ base, repo: dir });
  assert.ok(res.rows.some((r) => r.startsWith('with space.txt\t')));
  assert.ok(res.rows.some((r) => r.startsWith('"tab\\there.txt"\t')));
});

test('a subdirectory of the repository works as --repo', () => {
  const { dir, base } = makeRepo({ 'sub/inner.txt': 'x\n', 'a.txt': 'a\n' });
  put(dir, 'top-new.txt', 'n\n');
  const fromRoot = computeChange({ base, repo: dir });
  const fromSub = computeChange({ base, repo: path.join(dir, 'sub') });
  assert.equal(fromRoot.hash, fromSub.hash);
});

test('the command prints one sha256, rows only with --list, and exits 2 on bad input', () => {
  const { dir, base } = makeRepo();
  put(dir, 'new.txt', 'n\n');
  const plain = spawnSync('node', [SCRIPT, '--base', base, '--repo', dir], { encoding: 'utf8' });
  assert.equal(plain.status, 0);
  assert.match(plain.stdout, /^[0-9a-f]{64}\n$/);
  const listed = spawnSync('node', [SCRIPT, '--base', base, '--repo', dir, '--list'], { encoding: 'utf8' });
  const lines = listed.stdout.trim().split('\n');
  assert.equal(lines[0], plain.stdout.trim());
  assert.match(lines[1], /^new\.txt\t100644\t[0-9a-f]{40}$/);
  const bad = spawnSync('node', [SCRIPT, '--base', 'nonexistent', '--repo', dir], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /base is not a commit/);
  assert.equal(spawnSync('node', [SCRIPT], { encoding: 'utf8' }).status, 2);
});

test('main reports bad arguments without throwing', () => {
  const err = [];
  assert.equal(main(['--bogus'], { out() {}, err: (s) => err.push(s) }), 2);
  assert.match(err.join(''), /unknown argument/);
  assert.equal(main(['--base'], { out() {}, err: (s) => err.push(s) }), 2);
});

test('a path whose name is not valid UTF-8 fails closed instead of going unhashed', { skip: process.platform !== 'linux' }, () => {
  const { dir, base } = makeRepo();
  const bad = Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0x62, 0xff, 0x2e, 0x74])]);
  fs.writeFileSync(bad, 'one\n');
  assert.throws(() => computeChange({ base, repo: dir }), /not valid UTF-8/);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'odd name');
  assert.throws(() => computeChange({ base, repo: dir, committed: 'HEAD' }), /not valid UTF-8/);
});

test('replacing a tracked file with a directory is a deletion plus the new files, in both modes', () => {
  const { dir, base } = makeRepo();
  fs.unlinkSync(path.join(dir, 'a.txt'));
  fs.mkdirSync(path.join(dir, 'a.txt'));
  put(path.join(dir, 'a.txt'), 'b', 'inside\n');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'a.txt'), 'a.txt\tdeleted');
  assert.match(rowFor(working, 'a.txt/b'), /^a\.txt\/b\t100644\t[0-9a-f]{40}$/);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'dir');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a tracked file that is now ignored and removed from the index counts as deleted, in both modes', () => {
  const { dir, base } = makeRepo({ 'a.txt': 'a\n', '.env': 'KEY=value\n' });
  put(dir, '.gitignore', '.env\n');
  git(dir, 'rm', '-q', '--cached', '.env');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, '.env'), '.env\tdeleted');
  assert.ok(fs.existsSync(path.join(dir, '.env')));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'untrack env');
  const committed = computeChange({ base, repo: dir, committed: 'HEAD' });
  assert.deepEqual(committed.rows, working.rows);
});

test('a case-only rename is a deletion plus the new name, in both modes', () => {
  const { dir, base } = makeRepo({ 'Foo.txt': 'f\n' });
  git(dir, 'mv', 'Foo.txt', 'foo.txt');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'Foo.txt'), 'Foo.txt\tdeleted');
  assert.ok(rowFor(working, 'foo.txt').startsWith('foo.txt\t100644\t'));
  git(dir, 'commit', '-q', '-m', 'case');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a committed CRLF file keeps parity with the working tree under core.autocrlf=true', () => {
  const { dir, base } = makeRepo({ 'crlf.txt': 'one\r\ntwo\r\n' });
  git(dir, 'config', 'core.autocrlf', 'true');
  put(dir, 'crlf.txt', 'one\r\ntwo\r\nthree\r\n');
  const working = computeChange({ base, repo: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'crlf');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('an uninitialised submodule directory uses the recorded commit, not the superproject head', { skip: !POSIX }, () => {
  const sub = makeRepo({ 's.txt': 's\n' });
  const { dir, base } = makeRepo();
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'mod');
  git(dir, 'commit', '-q', '-m', 'add module');
  const head = git(dir, 'rev-parse', 'HEAD');
  fs.rmSync(path.join(dir, 'mod'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'mod'));
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'mod'), `mod\t160000\t${sub.base}`);
  assert.notEqual(sub.base, head);
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

// Force-add files under an ignore rule at the base, then modify one and delete the other.
function ignoredTrackedRepo(pattern, dirName) {
  const { dir } = makeRepo({ '.gitignore': `${pattern}\n`, 'a.txt': 'one\n' });
  for (const [name, body] of [[`${dirName}/out.txt`, 'old\n'], [`${dirName}/gone.txt`, 'old\n']]) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    put(dir, name, body);
    git(dir, 'add', '-f', '--', name);
  }
  git(dir, 'commit', '-q', '-m', 'force-tracked');
  return { dir, base: git(dir, 'rev-parse', 'HEAD'), dirName };
}

function assertIgnoredTrackedParity({ dir, base, dirName }) {
  put(dir, `${dirName}/out.txt`, 'new\n');
  fs.rmSync(path.join(dir, dirName, 'gone.txt'));
  const working = computeChange({ base, repo: dir });
  assert.match(rowFor(working, `${dirName}/out.txt`), new RegExp(`^${dirName}/out\\.txt\\t100644\\t[0-9a-f]{40}$`));
  assert.equal(rowFor(working, `${dirName}/gone.txt`), `${dirName}/gone.txt\tdeleted`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
}

test('a tracked file inside an ignored directory is hashed, modified and deleted, in both modes', () => {
  assertIgnoredTrackedParity(ignoredTrackedRepo('build/', 'build'));
});

test('a tracked file under a docs/** ignore pattern is hashed in both modes', () => {
  const repo = ignoredTrackedRepo('docs/**', 'docs/reference');
  put(repo.dir, 'docs/reference/x.md', 'x\n');
  git(repo.dir, 'add', '-f', '--', 'docs/reference/x.md');
  git(repo.dir, 'commit', '-q', '-m', 'x');
  repo.base = git(repo.dir, 'rev-parse', 'HEAD');
  put(repo.dir, 'docs/reference/x.md', 'x2\n');
  const working = computeChange({ base: repo.base, repo: repo.dir });
  assert.match(rowFor(working, 'docs/reference/x.md'), /^docs\/reference\/x\.md\t100644\t[0-9a-f]{40}$/);
  assertIgnoredTrackedParity({ ...repo, base: repo.base });
});

test('a submodule whose head moved is the new head, and the modes agree', { skip: !POSIX }, () => {
  const sub = makeRepo({ 's.txt': 's\n' });
  const { dir } = makeRepo();
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'mod');
  git(dir, 'commit', '-q', '-m', 'add module');
  const base = git(dir, 'rev-parse', 'HEAD');
  const mod = path.join(dir, 'mod');
  put(mod, 's.txt', 'moved\n');
  git(mod, 'commit', '-q', '-a', '-m', 'move');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'mod'), `mod\t160000\t${git(mod, 'rev-parse', 'HEAD')}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'bump');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a repository path containing the path-list delimiter keeps line-ending parity', () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `co${path.delimiter}lon-`)));
  made.push(parent);
  const dir = path.join(parent, 'repo');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'core.autocrlf', 'false');
  put(dir, 'c.txt', 'one\r\ntwo\r\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'config', 'core.autocrlf', 'true');
  put(dir, 'c.txt', 'one\r\ntwo\r\nthree\r\n');
  const working = computeChange({ base, repo: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('the working-tree hash leaves the repository index and object store untouched', () => {
  const { dir, base } = makeRepo();
  put(dir, 'new.txt', 'unique content for the object store check\n');
  const count = () => git(dir, 'count-objects', '-v').split('\n').find((l) => l.startsWith('count:'));
  const objectsBefore = count();
  const indexBefore = fs.readFileSync(path.join(dir, '.git', 'index'));
  computeChange({ base, repo: dir });
  assert.equal(count(), objectsBefore);
  assert.ok(indexBefore.equals(fs.readFileSync(path.join(dir, '.git', 'index'))));
  assert.match(git(dir, 'status', '--short'), /\?\? new\.txt/);
});

const listGitDir = (dir) => fs.readdirSync(path.join(dir, '.git'), { recursive: true }).sort();

test('with core.splitIndex on, the working-tree hash writes nothing into the .git folder', () => {
  const { dir, base } = makeRepo();
  git(dir, 'config', 'core.splitIndex', 'true');
  git(dir, 'update-index', '--split-index');
  put(dir, 'a.txt', 'changed\n');
  put(dir, 'new.txt', 'new\n');
  const before = listGitDir(dir);
  computeChange({ base, repo: dir });
  assert.deepEqual(listGitDir(dir), before);
});

test('a changed tracked file outside the sparse checkout is hashed at its committed blob, and the modes agree', () => {
  const { dir } = makeRepo({ 'in/a.txt': 'a\n', 'out/b.txt': 'b\n' });
  const base = git(dir, 'rev-parse', 'HEAD');
  put(dir, 'out/b.txt', 'b2\n');
  git(dir, 'commit', '-q', '-a', '-m', 'change out');
  const outBlob = git(dir, 'rev-parse', 'HEAD:out/b.txt');
  git(dir, 'sparse-checkout', 'set', 'in');
  put(dir, 'in/a.txt', 'a2\n');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'out/b.txt'), `out/b.txt\t100644\t${outBlob}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a file rewritten on disk outside the sparse definition is not part of the change, and the modes agree', () => {
  const { dir, base } = makeRepo({ 'in/a.txt': 'a\n', 'out/b.txt': 'b\n' });
  git(dir, 'sparse-checkout', 'set', 'in');
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
  put(dir, 'out/b.txt', 'b rewritten\n');
  put(dir, 'in/a.txt', 'a2\n');
  const working = computeChange({ base, repo: dir });
  assert.deepEqual(working.rows.map((r) => r.split('\t')[0]), ['in/a.txt']);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a modified file inside a submodule is not a change, and the modes still agree', { skip: !POSIX }, () => {
  const sub = makeRepo({ 's.txt': 's\n' });
  const { dir } = makeRepo();
  git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.dir, 'mod');
  git(dir, 'commit', '-q', '-m', 'add module');
  const base = git(dir, 'rev-parse', 'HEAD');
  put(path.join(dir, 'mod'), 's.txt', 'edited inside the submodule\n');
  put(dir, 'a.txt', 'changed\n');
  const working = computeChange({ base, repo: dir });
  assert.equal(rowFor(working, 'mod'), undefined);
  assert.ok(rowFor(working, 'a.txt'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'work');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('replacing a tracked directory with a symlink is a deletion plus the link, in both modes', { skip: !POSIX }, () => {
  const { dir, base } = makeRepo({ 'dir/f': 'f\n', 'other/f': 'o\n' });
  fs.rmSync(path.join(dir, 'dir'), { recursive: true });
  fs.symlinkSync('other', path.join(dir, 'dir'));
  const working = computeChange({ base, repo: dir });
  assert.match(rowFor(working, 'dir'), /^dir\t120000\t[0-9a-f]{40}$/);
  assert.equal(rowFor(working, 'dir/f'), 'dir/f\tdeleted');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'link');
  assert.deepEqual(computeChange({ base, repo: dir, committed: 'HEAD' }).rows, working.rows);
});

test('a non-UTF-8 name that is tracked but not in the change does not block the run', { skip: process.platform !== 'linux' }, () => {
  const { dir } = makeRepo();
  fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0x62, 0xff, 0x2e, 0x74])]), 'odd\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'odd name at base');
  const base = git(dir, 'rev-parse', 'HEAD');
  put(dir, 'a.txt', 'changed\n');
  const working = computeChange({ base, repo: dir });
  assert.deepEqual(working.rows.map((r) => r.split('\t')[0]), ['a.txt']);
});

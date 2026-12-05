import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILES = ['routine-review.js', 'consequence-review.js', 'delta-recheck.js', 'design-review.js'];
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// Runs a saved script the way the runtime does: body only, globals injected, top-level return.
async function runTemplate(file, args, handler) {
  const calls = [];
  const phases = [];
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts });
    return handler(prompt, opts, calls.length);
  };
  const body = read(file).replace(/^export const meta =/m, 'const meta =');
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', body);
  const out = await fn(agent, () => assert.fail('parallel unused'), () => assert.fail('pipeline unused'), (t) => phases.push(t), () => {}, args);
  return { out, calls, phases };
}

const H = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const CONSTRAINTS = 'STANDING-RULE-ONE: never touch production.\nSTANDING-RULE-TWO: no signals.';
const BRIEF = { task: 'Add the widget', base: 'abc1234', taskId: 'T-1', constraints: CONSTRAINTS, extras: [], ceiling: 20 };
const impl = (x = {}) => ({ done: 'IMPL-NARRATIVE-SENTINEL', paths: ['a.js:1'], tail: 'ok', leftovers: [], questions: [], ...x });
const pass = (h = H, x = {}) => ({ verdict: 'PASS', hashBefore: h, hashAfter: h, fileCount: 2, findings: [], residual: 'none', ...x });
const fail = (id = 'F1', h = H) => ({
  verdict: 'FAIL', hashBefore: h, hashAfter: h, fileCount: 2, residual: 'r',
  findings: [{ id, file: 'a.js', line: 3, problem: `PROBLEM-${id}`, blocking: true }],
});
const isImpl = (opts) => /^(implement|repair)/.test(opts.label);
const sizeOf = (o) => JSON.stringify(o).length;

test('every template is a plain-literal meta plus a body, within 400 lines, with no forbidden constructs', () => {
  for (const f of FILES) {
    const src = read(f);
    assert.ok(src.split('\n').length <= 400, `${f} too long`);
    assert.ok(src.startsWith('export const meta = {'), `${f}: meta must be first`);
    const literal = src.slice('export const meta = '.length, src.indexOf('\n}\n') + 2);
    const meta = vm.runInNewContext(`(${literal})`);
    assert.equal(`${meta.name}.js`, f);
    assert.ok(meta.description.length > 10);
    assert.doesNotMatch(src, /import\s*\(|Date\.now|Math\.random|new Date\(|require\(/);
    assert.doesNotMatch(src, /\bmodel\s*:|\beffort\s*:/);
    const callSites = src.match(/\bagent\(/g) || [];
    assert.equal(callSites.length, 1, `${f}: agent() has one call site`);
    assert.match(src, /const opts = \{ agentType: type, label \}/);
  }
});

test('the shared kit section is byte-identical across the four templates', () => {
  const grab = (f) => read(f).split('// === shared kit section')[1].split('// === end shared kit section ===')[0];
  const first = grab(FILES[0]);
  for (const f of FILES.slice(1)) assert.equal(grab(f), first, f);
  const unit = (f) => read(f).split('// === implement-and-review section')[1].split('// === end implement-and-review section ===')[0];
  assert.equal(unit(FILES[0]), unit(FILES[1]));
});

test('routine pass: pinned types, no model or effort, constraints in every prompt, blind gate', async () => {
  const { out, calls, phases } = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl() : pass()));
  assert.equal(out.verdict, 'PASS');
  assert.equal(out.hash, H);
  assert.equal(out.agents, 2);
  assert.deepEqual(calls.map((c) => c.opts.agentType), ['fast-worker-high', 'reasoner']);
  for (const c of calls) {
    assert.ok(c.prompt.includes(CONSTRAINTS), 'verbatim block');
    assert.deepEqual(Object.keys(c.opts).filter((k) => k === 'model' || k === 'effort'), []);
    assert.ok(c.opts.agentType && c.opts.schema);
  }
  assert.match(calls[0].prompt, /FIRST command is git status/);
  assert.match(calls[1].prompt, /node "change-hash\.mjs" --base abc1234 --list/);
  assert.doesNotMatch(calls[1].prompt, /IMPL-NARRATIVE-SENTINEL|a\.js:1/);
  assert.deepEqual(phases, ['Implement', 'Review 1']);
  assert.ok(sizeOf(out) < 6000);
});

test('profile names are args; the defaults are the standard profiles', async () => {
  const args = { ...BRIEF, profiles: { implementer: 'fast-worker', reviewer: 'deep-reasoner-max' } };
  const { calls } = await runTemplate('routine-review.js', args, (p, o) => (isImpl(o) ? impl() : pass()));
  assert.deepEqual(calls.map((c) => c.opts.agentType), ['fast-worker', 'deep-reasoner-max']);
});

test('a failing review is repaired with the findings, then re-checked by the same seat with its own findings', async () => {
  let gates = 0;
  const { out, calls, phases } = await runTemplate('routine-review.js', BRIEF, (p, o) => {
    if (isImpl(o)) return impl();
    return ++gates === 1 ? fail('F1') : pass();
  });
  assert.equal(out.verdict, 'PASS');
  assert.equal(out.repairs, 1);
  assert.equal(out.agents, 4);
  assert.match(calls[2].prompt, /REPAIRING[\s\S]*F1 a\.js:3 PROBLEM-F1/);
  assert.match(calls[3].prompt, /YOUR PRIOR BLOCKING FINDINGS[\s\S]*F1 a\.js:3 PROBLEM-F1/);
  assert.doesNotMatch(calls[3].prompt, /IMPL-NARRATIVE-SENTINEL/);
  assert.deepEqual(phases, ['Implement', 'Review 1', 'Repair 1', 'Review 2']);
});

test('two repair rounds per tier, then ESCALATE with the open findings', async () => {
  const { out, calls } = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl() : fail('F9')));
  assert.equal(out.verdict, 'ESCALATE');
  assert.equal(out.repairs, 2);
  assert.equal(calls.length, 6);
  assert.equal(out.open[0].id, 'F9');
});

test('the ceiling stops the run with INCOMPLETE, never PASS', async () => {
  const run = (ceiling, gate) => runTemplate('routine-review.js', { ...BRIEF, ceiling }, (p, o) => (isImpl(o) ? impl() : gate()));
  const none = await run(1, () => pass());
  assert.equal(none.out.verdict, 'INCOMPLETE');
  assert.match(none.out.reason, /ceiling/);
  assert.equal(none.calls.length, 1);
  const noRepair = await run(3, () => fail());
  assert.equal(noRepair.out.verdict, 'INCOMPLETE');
  assert.equal(noRepair.calls.length, 2);
  const exact = await run(2, () => pass());
  assert.equal(exact.out.verdict, 'PASS');
});

test('a tree that moved, a missing hash, an empty change or split trees give INCOMPLETE', async () => {
  const cases = [
    pass(H, { hashAfter: H2 }),
    pass('not-a-hash'),
    pass(H, { fileCount: 0 }),
    pass(H, { verdict: 'INCOMPLETE' }),
    pass(H, { verdict: 'FAIL' }),
  ];
  for (const gate of cases) {
    const { out } = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl() : gate));
    assert.equal(out.verdict, 'INCOMPLETE', JSON.stringify(gate));
  }
  const args = { ...BRIEF, extras: [{ role: 'completeness-critic', mode: 'on' }] };
  const split = await runTemplate('routine-review.js', args, (p, o) => (isImpl(o) ? impl() : pass(/completeness/.test(o.label) ? H2 : H)));
  assert.equal(split.out.verdict, 'INCOMPLETE');
  assert.match(split.out.reason, /different trees/);
});

test('a blocking finding wins over a PASS verdict', async () => {
  const sneaky = { ...fail(), verdict: 'PASS' };
  const { out } = await runTemplate('routine-review.js', { ...BRIEF, ceiling: 3 }, (p, o) => (isImpl(o) ? impl() : sneaky));
  assert.notEqual(out.verdict, 'PASS');
});

test('implementer questions escalate instead of reviewing', async () => {
  const { out, calls } = await runTemplate('routine-review.js', BRIEF, () => impl({ questions: ['which db?'] }));
  assert.equal(out.verdict, 'ESCALATE');
  assert.deepEqual(out.questions, ['which db?']);
  assert.equal(calls.length, 1);
});

test('bad args give INCOMPLETE and start no agent', async () => {
  const bads = [
    { ...BRIEF, constraints: '' }, { ...BRIEF, base: 'main' }, { ...BRIEF, ceiling: 0 }, { ...BRIEF, task: '' },
    { ...BRIEF, extras: [{ role: 'x', mode: 'off' }] }, { ...BRIEF, extras: [{ role: '', mode: 'on' }] },
    { ...BRIEF, hashTool: 'a"b' }, { ...BRIEF, resumeHash: 'zz' }, undefined,
  ];
  for (const args of bads) {
    const { out, calls } = await runTemplate('routine-review.js', args, () => assert.fail('no agent'));
    assert.equal(out.verdict, 'INCOMPLETE');
    assert.equal(calls.length, 0);
  }
});

test('extras are labelled slots: on always runs, shadow runs on a 1-in-5 sample of the task id', async () => {
  const extras = [{ role: 'adversarial-verify', mode: 'on' }, { role: 'judge', mode: 'shadow' }];
  const seen = { sampled: 0, plain: 0 };
  for (let i = 0; i < 200; i++) {
    const args = { ...BRIEF, extras, taskId: `task-${i}` };
    const { out, calls } = await runTemplate('routine-review.js', args, (p, o) => (isImpl(o) ? impl() : pass()));
    const slots = Object.fromEntries(out.slots.map((s) => [s.role, s.state]));
    assert.equal(slots['adversarial-verify'], 'PASS');
    assert.equal(slots.judge, out.sampled ? 'PASS' : 'not-sampled');
    assert.equal(calls.length, out.sampled ? 4 : 3);
    seen[out.sampled ? 'sampled' : 'plain']++;
  }
  assert.ok(seen.sampled >= 20 && seen.sampled <= 60, `sampled ${seen.sampled} of 200`);
  const again = await runTemplate('routine-review.js', { ...BRIEF, extras, taskId: 'task-7' }, (p, o) => (isImpl(o) ? impl() : pass()));
  const twice = await runTemplate('routine-review.js', { ...BRIEF, extras, taskId: 'task-7' }, (p, o) => (isImpl(o) ? impl() : pass()));
  assert.equal(again.out.sampled, twice.out.sampled);
});

test('an extra seat uses its mapped profile, and its blocking finding is repaired like any other', async () => {
  const args = { ...BRIEF, extras: [{ role: 'completeness-critic', mode: 'on' }], profiles: { extras: { 'completeness-critic': 'deep-reasoner' } } };
  let extraRound = 0;
  const { out, calls } = await runTemplate('routine-review.js', args, (p, o) => {
    if (isImpl(o)) return impl();
    if (/completeness/.test(o.label)) return ++extraRound === 1 ? fail('F7') : pass();
    return pass();
  });
  assert.equal(out.verdict, 'PASS');
  const extraCalls = calls.filter((c) => /completeness/.test(c.opts.label));
  assert.deepEqual(extraCalls.map((c) => c.opts.agentType), ['deep-reasoner', 'deep-reasoner']);
  assert.match(calls.find((c) => /^repair/.test(c.opts.label)).prompt, /\[extra:completeness-critic\] F7/);
  const primaryRound2 = calls.find((c) => c.opts.label === 'gate r2');
  assert.doesNotMatch(primaryRound2.prompt, /PROBLEM-F7/);
});

test('the chair hash reaches only gate stages from resumeRound, never an implementer, and is marked do-not-cite', async () => {
  let gates = 0;
  const args = { ...BRIEF, resumeHash: H2, resumeRound: 2 };
  const { calls } = await runTemplate('routine-review.js', args, (p, o) => (isImpl(o) ? impl() : ++gates === 1 ? fail() : pass()));
  const withToken = calls.map((c) => c.prompt.includes(`Run token: ${H2}`));
  assert.deepEqual(withToken, [false, false, false, true]);
  assert.match(calls[3].prompt, /never cite it/);
});

test('the return stays under 6000 characters even with huge findings', async () => {
  const huge = { ...fail(), findings: Array.from({ length: 40 }, (_, i) => ({ id: `F${i}`, file: 'x.js', line: i, problem: 'p'.repeat(3000), fix: 'f'.repeat(3000), blocking: true })) };
  const { out } = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl({ tail: 't'.repeat(20000) }) : huge));
  assert.equal(out.verdict, 'ESCALATE');
  assert.ok(sizeOf(out) < 6000, String(sizeOf(out)));
});

test('a failed agent call is INCOMPLETE and counted', async () => {
  const { out } = await runTemplate('routine-review.js', BRIEF, (p, o) => {
    if (isImpl(o)) return impl();
    throw new Error('StructuredOutput retry cap (5) exceeded');
  });
  assert.equal(out.verdict, 'INCOMPLETE');
  assert.match(out.errors[0], /retry cap/);
  assert.equal(out.agents, 2);
});

const CONSEQ = { ...BRIEF, invariantsPath: '/inv/invariants.md', evidencePath: '/runs/R-1/out', logDir: '/logs' };

test('consequence review runs a deep gate and returns a Gate-3 packet, nothing more', async () => {
  const { out, calls } = await runTemplate('consequence-review.js', CONSEQ, (p, o) => (isImpl(o) ? impl() : pass(H, { invariantsHash: 'c'.repeat(40) })));
  assert.equal(out.verdict, 'PASS_PENDING_GATE3');
  assert.deepEqual(calls.map((c) => c.opts.agentType), ['fast-worker-high', 'deep-reasoner']);
  assert.equal(calls.length, 2);
  assert.equal(out.gate3.base, 'abc1234');
  assert.equal(out.gate3.invariantsPath, '/inv/invariants.md');
  assert.equal(out.gate3.evidencePath, '/runs/R-1/out');
  assert.equal(out.gate3.hash, H);
  assert.equal(out.gate3.invariantsHash, 'c'.repeat(40));
  assert.ok(out.gate3.collect.some((c) => /change-hash\.mjs/.test(c)));
  assert.match(calls[1].prompt, /INVARIANTS[\s\S]*\/inv\/invariants\.md/);
  assert.match(calls[1].prompt, /RUN EVIDENCE[\s\S]*\/runs\/R-1\/out/);
  assert.match(calls[1].prompt, /\/logs\/T-1\/gate-r1\.md/);
  assert.doesNotMatch(JSON.stringify(out), /"diff"/);
});

test('consequence review needs its invariants and evidence paths', async () => {
  for (const drop of ['invariantsPath', 'evidencePath']) {
    const args = { ...CONSEQ, [drop]: undefined };
    const { out, calls } = await runTemplate('consequence-review.js', args, () => assert.fail('no agent'));
    assert.equal(out.verdict, 'INCOMPLETE');
    assert.match(out.reason, new RegExp(drop));
    assert.equal(calls.length, 0);
  }
});

test('delta re-check: findings reach their own seat, a pass cites the hash, round 2 escalates', async () => {
  const findings = [{ id: 'F1', file: 'a.js', line: 3, problem: 'PROBLEM-F1' }, { id: 'F2', seat: 'extra:judge', file: 'b.js', problem: 'PROBLEM-F2' }];
  const args = { ...BRIEF, findings, extras: [{ role: 'judge', mode: 'on' }] };
  const ok = await runTemplate('delta-recheck.js', args, () => pass());
  assert.equal(ok.out.verdict, 'PASS');
  assert.equal(ok.out.hash, H);
  assert.deepEqual(ok.calls.map((c) => c.opts.agentType), ['reasoner', 'reasoner']);
  assert.ok(ok.calls.every((c) => c.prompt.includes(CONSTRAINTS)));
  assert.match(ok.calls[0].prompt, /PROBLEM-F1/);
  assert.doesNotMatch(ok.calls[0].prompt, /PROBLEM-F2/);
  assert.match(ok.calls[1].prompt, /PROBLEM-F2/);
  const bad = await runTemplate('delta-recheck.js', { ...args, extras: [], deep: true }, () => fail('F3'));
  assert.equal(bad.out.verdict, 'FAIL');
  assert.equal(bad.calls[0].opts.agentType, 'deep-reasoner');
  assert.match(bad.calls[0].prompt, /PROBLEM-F2/, 'findings of an idle seat go to the gate seat');
  const second = await runTemplate('delta-recheck.js', { ...args, extras: [], round: 2 }, () => fail('F3'));
  assert.equal(second.out.verdict, 'ESCALATE');
  const empty = await runTemplate('delta-recheck.js', { ...BRIEF, findings: [] }, () => assert.fail('no agent'));
  assert.equal(empty.out.verdict, 'INCOMPLETE');
});

test('design review: author, blind critics on the file hash, revision loop capped at two', async () => {
  const args = { ...BRIEF, designPath: '/runs/design.md', critics: 3 };
  const blob = 'd'.repeat(40);
  const authorOut = { summary: 'AUTHOR-NARRATIVE-SENTINEL', leftovers: [], questions: [] };
  let critiques = 0;
  const { out, calls, phases } = await runTemplate('design-review.js', args, (p, o) => {
    if (!/^critic/.test(o.label)) return authorOut;
    return ++critiques <= 3 ? fail('F1', blob) : pass(blob);
  });
  assert.equal(out.verdict, 'PASS');
  assert.equal(out.hash, blob);
  assert.equal(out.revisions, 1);
  assert.deepEqual(calls.map((c) => c.opts.agentType), ['deep-reasoner', ...Array(3).fill('deep-reasoner'), 'deep-reasoner', ...Array(3).fill('deep-reasoner')]);
  assert.ok(calls.every((c) => c.prompt.includes(CONSTRAINTS)));
  assert.ok(calls.filter((c) => /^critic/.test(c.opts.label)).every((c) => !c.prompt.includes('AUTHOR-NARRATIVE-SENTINEL')));
  assert.match(calls[1].prompt, /git hash-object "\/runs\/design\.md"/);
  assert.match(calls[4].prompt, /REVISING[\s\S]*PROBLEM-F1/);
  assert.deepEqual(phases, ['Author', 'Critique 1', 'Revise 1', 'Critique 2']);
  const stuck = await runTemplate('design-review.js', args, (p, o) => (/^critic/.test(o.label) ? fail('F1', blob) : authorOut));
  assert.equal(stuck.out.verdict, 'ESCALATE');
  assert.equal(stuck.out.revisions, 2);
  const noPath = await runTemplate('design-review.js', BRIEF, () => assert.fail('no agent'));
  assert.equal(noPath.out.verdict, 'INCOMPLETE');
});

test('consequence review keeps the Gate-3 packet exact however verbose the implementer is', async () => {
  const long = 'x'.repeat(700);
  const hashTool = '/opt/kit/tools/context-economy/change-hash.mjs';
  const repo = '/srv/work/some-long-worktree-name/for-a-project';
  const args = { ...CONSEQ, hashTool, repo, extras: [{ role: 'sec', mode: 'on' }] };
  const { out } = await runTemplate('consequence-review.js', args, (p, o) =>
    isImpl(o) ? impl({ done: long, paths: Array(20).fill(long), tail: long, leftovers: Array(20).fill(long) }) : pass(H, { invariantsHash: 'c'.repeat(40), residual: long }));
  assert.equal(out.verdict, 'PASS_PENDING_GATE3');
  const g = `git -C "${repo}"`;
  assert.deepEqual(out.gate3.collect, [
    `node "${hashTool}" --base abc1234 --repo "${repo}" --list`,
    `${g} status --short`,
    `${g} diff --no-ext-diff --no-renames --ignore-submodules=none --no-textconv abc1234`,
    `${g} ls-files --others --exclude-standard   # then read the full content of every file it lists`,
  ]);
  assert.ok(out.gate3.collect[0].endsWith('--list'));
  assert.equal(out.gate3.hash, H);
  assert.equal(out.hash, H);
  assert.ok(sizeOf(out) < 6000, String(sizeOf(out)));
});

test('a Gate-3 packet that cannot fit the return is INCOMPLETE, never a PASS without its command', async () => {
  const repo = `/srv/${'r'.repeat(3000)}`;
  const { out } = await runTemplate('consequence-review.js', { ...CONSEQ, repo }, (p, o) => (isImpl(o) ? impl() : pass(H, { invariantsHash: 'c'.repeat(40) })));
  assert.equal(out.verdict, 'INCOMPLETE');
  assert.equal(out.gate3, undefined);
  assert.ok(sizeOf(out) < 6000);
});

test('consequence review needs the gate to report the invariants hash', async () => {
  for (const invariantsHash of [undefined, 'not-hex', '']) {
    const { out } = await runTemplate('consequence-review.js', CONSEQ, (p, o) => (isImpl(o) ? impl() : pass(H, { invariantsHash })));
    assert.equal(out.verdict, 'INCOMPLETE', String(invariantsHash));
    assert.match(out.reason, /invariantsHash/);
    assert.equal(out.gate3, undefined);
  }
});

test('extras profiles resolve own keys only; bad profiles, duplicate roles and a trailing backslash are refused', async () => {
  const ctor = await runTemplate('routine-review.js', { ...BRIEF, extras: [{ role: 'constructor', mode: 'on' }] }, (p, o) => (isImpl(o) ? impl() : pass()));
  assert.equal(ctor.out.verdict, 'PASS');
  assert.deepEqual(ctor.calls.map((c) => c.opts.agentType), ['fast-worker-high', 'reasoner', 'reasoner']);
  const bads = [
    { ...BRIEF, profiles: { extras: null } },
    { ...BRIEF, profiles: { extras: [] } },
    { ...BRIEF, profiles: { reviewer: '' } },
    { ...BRIEF, profiles: { implementer: null } },
    { ...BRIEF, profiles: { reviewer: { model: 'x' } } },
    { ...BRIEF, profiles: { extras: { judge: 5 } } },
    { ...BRIEF, extras: [{ role: 'judge', mode: 'on' }, { role: 'Judge', mode: 'shadow' }] },
    { ...BRIEF, repo: 'C:\\work\\' },
    { ...BRIEF, hashTool: 'C:\\kit\\' },
  ];
  for (const args of bads) {
    const { out, calls } = await runTemplate('routine-review.js', args, () => assert.fail('no agent'));
    assert.equal(out.verdict, 'INCOMPLETE', JSON.stringify(args));
    assert.equal(calls.length, 0);
  }
});

test('a clamped return carries the open count and says it was truncated', async () => {
  const many = { ...fail(), findings: Array.from({ length: 40 }, (_, i) => ({ id: `F${i}`, file: 'x.js', line: i, problem: 'p'.repeat(3000), blocking: true })) };
  const { out } = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl() : many));
  assert.equal(out.openCount, 40);
  assert.equal(out.truncated, true);
  const small = await runTemplate('routine-review.js', BRIEF, (p, o) => (isImpl(o) ? impl() : fail('F1')));
  assert.equal(small.out.openCount, 1);
  assert.equal(small.out.truncated, undefined);
});

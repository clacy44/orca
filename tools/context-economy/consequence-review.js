export const meta = {
  name: 'consequence-review',
  description: 'Implement a consequence-class change, review its exact bytes at Gate-1 depth, and return a Gate-3 packet for the chair to hand to its verifier',
}
// args: routine-review's, plus invariantsPath and evidencePath (both required)
const NAME = 'consequence-review'
const MODE = 'code'
// === shared kit section: identical in all four templates, keep in step ===
const A = args && typeof args === 'object' ? args : {}
const PROFILES = Object.assign(
  { implementer: 'fast-worker-high', reviewer: 'reasoner', deepReviewer: 'deep-reasoner', designer: 'deep-reasoner', critic: 'deep-reasoner', extras: {} },
  A.profiles || {},
)
const CEILING = Number.isInteger(A.ceiling) && A.ceiling > 0 ? A.ceiling : 0
const HASH_TOOL = A.hashTool || 'change-hash.mjs'
const REPO = A.repo || ''
const text = (s) => typeof s === 'string' && s.trim().length > 0
const SAFE = (s) => text(s) && !/["`$\n\r]/.test(s) && !s.endsWith('\\')
const part = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_')
const fnv = (s) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h >>> 0
}
// 1-in-5 draw from the task id: shadow slots run on exactly these units.
const SAMPLED = fnv(String(A.taskId)) % 5 === 0
const EXTRAS = PROFILES.extras && typeof PROFILES.extras === 'object' && !Array.isArray(PROFILES.extras) ? PROFILES.extras : null
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const SLOTS = (Array.isArray(A.extras) ? A.extras : []).map((x) => {
  const role = x && typeof x.role === 'string' ? x.role.trim().toLowerCase() : ''
  return { key: `extra:${role}`, role, mode: x && x.mode, profile: (EXTRAS && own(EXTRAS, role) && EXTRAS[role]) || PROFILES.reviewer }
})
const activeSlots = () => SLOTS.filter((s) => s.mode === 'on' || SAMPLED)
const HASH_RE = MODE === 'design' ? /^[0-9a-f]{40,64}$/ : /^[0-9a-f]{64}$/
const Q = (s) => `"${s}"`
const GIT = REPO ? `git -C ${Q(REPO)}` : 'git'
const HASH_CMD =
  MODE === 'design'
    ? `git hash-object ${Q(A.designPath)}`
    : `node ${Q(HASH_TOOL)} --base ${A.base}${REPO ? ` --repo ${Q(REPO)}` : ''} --list`
const COLLECT = MODE === 'design'
  ? [`cat ${Q(A.designPath)}`]
  : [`${GIT} status --short`, `${GIT} diff --no-ext-diff --no-renames --ignore-submodules=none --no-textconv ${A.base}`, `${GIT} ls-files --others --exclude-standard   # then read the full content of every file it lists`]
const FOCUS = MODE === 'design'
  ? `Critique the design document at ${A.designPath} against the brief below. Check its claims against the code. Blocking = a flaw that makes the design unsafe, wrong, infeasible, untestable, or unable to meet the brief.`
  : 'Review the change that implements the brief below, as it exists in the working tree now. Blocking = a defect that must be fixed before the change lands: wrong behaviour, a broken safety rule, a missing test the brief requires, or an unmet acceptance check.'

function problem(needs) {
  if (!text(A.task)) return 'args.task is missing'
  if (typeof A.base !== 'string' || !/^[0-9a-f]{7,64}$/i.test(A.base)) return 'args.base must be a commit sha'
  if (!text(String(A.taskId ?? ''))) return 'args.taskId is missing'
  if (!text(A.constraints)) return 'args.constraints (the verbatim block) is missing'
  if (!CEILING) return 'args.ceiling must be a positive integer'
  if (!EXTRAS) return 'args.profiles.extras must be an object'
  const profileName = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(v)
  for (const k of ['implementer', 'reviewer', 'deepReviewer', 'designer', 'critic']) if (!profileName(PROFILES[k])) return `args.profiles.${k} must be a profile name`
  for (const [k, v] of Object.entries(EXTRAS)) if (!profileName(v)) return `args.profiles.extras.${k} must be a profile name`
  if (new Set(SLOTS.map((x) => x.role)).size !== SLOTS.length) return 'extras roles must be unique'
  for (const x of SLOTS) {
    if (!/^[a-z0-9][a-z0-9 _-]{0,40}$/.test(x.role)) return 'an extras role is missing or malformed'
    if (x.mode !== 'on' && x.mode !== 'shadow') return `extras mode for ${x.role} must be on or shadow`
  }
  if (A.extras !== undefined && !Array.isArray(A.extras)) return 'args.extras must be an array'
  if (A.resumeHash !== undefined && !/^[0-9a-f]{40,64}$/.test(String(A.resumeHash))) return 'args.resumeHash must be hex'
  for (const k of ['hashTool', 'repo', 'logDir', 'invariantsPath', 'evidencePath', ...needs]) {
    if (needs.includes(k) ? !SAFE(A[k]) : A[k] !== undefined && !SAFE(A[k])) return `args.${k} is missing or has unsafe characters`
  }
  return ''
}

let used = 0
let capped = false
const errors = []
const room = (n) => used + n <= CEILING

// Single spawn site: always a pinned profile, never model or effort, every prompt carries the constraints.
function wrap(body) {
  return [
    'STANDING CONSTRAINTS (copied verbatim from the chair; binding on you):',
    '<<<CONSTRAINTS',
    A.constraints,
    '>>>CONSTRAINTS',
    '',
    body,
    '',
    'If you compact, keep verbatim: the standing-constraint block; your task and its acceptance checks; every file you changed, one line each; your last commands and their final output lines; open questions.',
  ].join('\n')
}
async function ask(type, label, body, schema) {
  if (!room(1)) {
    capped = true
    return null
  }
  used++
  const opts = { agentType: type, label }
  if (schema) opts.schema = schema
  try {
    return await agent(wrap(body), opts)
  } catch (e) {
    errors.push(`${label}: ${String((e && e.message) || e).slice(0, 120)}`)
    return null
  }
}

const GATE_SCHEMA = {
  type: 'object',
  required: ['verdict', 'hashBefore', 'hashAfter', 'fileCount', 'findings', 'residual'],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL', 'INCOMPLETE'] },
    hashBefore: { type: 'string' },
    hashAfter: { type: 'string' },
    fileCount: { type: 'integer' },
    invariantsHash: { type: 'string' },
    residual: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'file', 'problem', 'blocking'],
        properties: { id: { type: 'string' }, file: { type: 'string' }, line: { type: 'integer' }, problem: { type: 'string' }, fix: { type: 'string' }, blocking: { type: 'boolean' } },
      },
    },
  },
}

// The gate prompt holds the brief, the base and commands: never an implementer result or narrative.
function gateBody(seat, round, prior) {
  const l = [`You are review seat "${seat.role}" (${seat.key}), round ${round}. Review only: never edit, stage, commit, stash or otherwise change the tree.`]
  if (seat.lens) l.push(`Your lens: ${seat.lens}.`)
  l.push(FOCUS, '', 'BRIEF (the acceptance spec):', A.task, '', `BASE COMMIT: ${A.base}`)
  if (A.invariantsPath) l.push(`INVARIANTS (read them; report their git hash-object as invariantsHash): ${A.invariantsPath}`)
  if (A.evidencePath) l.push(`RUN EVIDENCE (harness output, read it): ${A.evidencePath}`)
  l.push('', 'PROCEDURE', `1. Run: ${HASH_CMD}`, '   Record the hash it prints as hashBefore.', '2. Collect the change yourself with these commands and judge only the bytes they show:')
  COLLECT.forEach((c) => l.push(`   ${c}`))
  l.push(
    '3. Review it. List blocking findings (blocking true) with file and line; list at most 3 non-blocking ones.',
    '4. Run the hash command again and record hashAfter. If it differs from hashBefore the tree moved: return verdict INCOMPLETE.',
    '5. Cite only hashes your own commands printed. A run token below is cache plumbing: never cite it.',
  )
  if (A.resumeHash && round >= (Number.isInteger(A.resumeRound) ? A.resumeRound : 1)) l.push(`Run token: ${A.resumeHash}`)
  if (prior && prior.length) {
    l.push('', 'YOUR PRIOR BLOCKING FINDINGS (verify each is fixed; still judge the whole change anew):')
    prior.forEach((f) => l.push(`- ${f.id} ${f.file}:${f.line || '?'} ${f.problem}`))
  }
  l.push('', 'Send long command output to a log file; print exit code, head, tail and error lines only.')
  if (A.logDir) l.push(`Also write your full findings to ${A.logDir}/${part(A.taskId)}/${part(seat.key)}-r${round}.md (create the folder with mode 0700; no secrets).`)
  l.push('Return per the schema: verdict (PASS only with no blocking finding), hashBefore, hashAfter, fileCount (rows the hash command listed, or 1 for a single file), findings with ids F1, F2, ..., residual (what you could not check).')
  return l.join('\n')
}

function judge(r) {
  if (!r) return { state: 'INCOMPLETE', why: capped ? 'ceiling reached' : 'seat returned nothing' }
  if (!HASH_RE.test(r.hashBefore || '') || r.hashBefore !== r.hashAfter) return { state: 'INCOMPLETE', why: 'tree moved or hash missing' }
  if (r.verdict === 'INCOMPLETE') return { state: 'INCOMPLETE', why: 'seat reported incomplete' }
  if (!(r.fileCount > 0)) return { state: 'INCOMPLETE', why: 'empty change' }
  const blocking = (r.findings || []).filter((f) => f.blocking)
  if (blocking.length) return { state: 'FAIL', why: '' }
  return r.verdict === 'PASS' ? { state: 'PASS', why: '' } : { state: 'INCOMPLETE', why: 'inconsistent verdict' }
}
async function runSeats(seats, round, prior) {
  const res = await Promise.all(seats.map((s) => ask(s.profile, `${s.key} r${round}`, gateBody(s, round, prior[s.key]), GATE_SCHEMA)))
  return seats.map((seat, i) => ({ seat, res: res[i], ...judge(res[i]) }))
}
function combine(outs) {
  const bad = outs.find((o) => o.state === 'INCOMPLETE')
  if (bad) return { state: 'INCOMPLETE', why: `${bad.seat.key}: ${bad.why}` }
  const hashes = [...new Set(outs.map((o) => o.res.hashBefore))]
  if (hashes.length > 1) return { state: 'INCOMPLETE', why: 'seats saw different trees' }
  const open = outs.flatMap((o) => (o.res.findings || []).filter((f) => f.blocking).map((f) => ({ seat: o.seat.key, id: f.id, file: f.file, line: f.line, problem: f.problem, fix: f.fix })))
  return { state: open.length ? 'FAIL' : 'PASS', open, hash: hashes[0] }
}
const bySeat = (open) => open.reduce((m, f) => ((m[f.seat] = m[f.seat] || []).push(f), m), {})
const slotReport = (outs) =>
  SLOTS.map((s) => {
    const o = (outs || []).find((x) => x.seat.key === s.key)
    return { role: s.role, mode: s.mode, profile: s.profile, state: o ? o.state : s.mode === 'shadow' ? 'not-sampled' : 'not-run' }
  })
const NEXT = 'Recompute change-hash.mjs for this base and act only if it equals hash. After committing, recompute with --committed <new commit>; report PASS only if equal.'

// Serialised return stays under about 6,000 characters: clamp the narrative, never the exact fields.
const EXACT = ['gate3', 'hash', 'base', 'next', 'openCount']
const MAX_RETURN = 5800
function clamp(v, s, n) {
  if (typeof v === 'string') return v.length > s ? `${v.slice(0, s)}...` : v
  if (Array.isArray(v)) return v.slice(0, n).map((x) => clamp(x, s, n)).concat(v.length > n ? [`+${v.length - n} more`] : [])
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clamp(x, s, n)]))
  return v
}
function finish(verdict, extra) {
  const all = { verdict, template: NAME, taskId: String(A.taskId), base: A.base, agents: used, ceiling: CEILING, sampled: SAMPLED, ...extra }
  if (errors.length) all.errors = errors.slice(0, 3)
  if (Array.isArray(extra && extra.open)) all.openCount = extra.open.length
  const exact = {}
  const soft = {}
  for (const [k, v] of Object.entries(all)) (EXACT.includes(k) && v !== undefined ? exact : soft)[k] = v
  const fits = (o) => JSON.stringify(o).length <= MAX_RETURN
  const levels = [[600, 12], [300, 8], [150, 5], [80, 3]]
  for (const [level, [s, n]] of levels.entries()) {
    const c = { ...clamp(soft, s, n), ...exact, ...(level ? { truncated: true } : {}) }
    if (fits(c)) return c
  }
  const head = { template: NAME, taskId: clamp(String(A.taskId), 80, 1), agents: used, ceiling: CEILING, truncated: true }
  const stub = { verdict, ...head, reason: clamp(all.reason || '', 200, 1), ...exact }
  if (fits(stub)) return stub
  return { verdict: 'INCOMPLETE', ...head, reason: 'return too large: the exact fields (gate3, hash, next) do not fit' }
}
// === end shared kit section ===
// === implement-and-review section: identical in routine-review and consequence-review ===
const IMPL_SCHEMA = {
  type: 'object',
  required: ['done', 'paths', 'tail', 'leftovers', 'questions'],
  properties: {
    done: { type: 'string' },
    paths: { type: 'array', items: { type: 'string' } },
    tail: { type: 'string' },
    leftovers: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' } },
  },
}
function implBody(findings) {
  const l = ['You are the implementer. Your FIRST command is git status: note every change already in the tree and report each as a leftover. Do not revert them unless the brief says so.', '']
  if (findings) {
    l.push('You are REPAIRING. Fix exactly these blocking findings and nothing else (reviewers wrote them):')
    findings.forEach((f) => l.push(`- [${f.seat}] ${f.id} ${f.file}:${f.line || '?'} ${f.problem}${f.fix ? ` (suggested fix: ${f.fix})` : ''}`))
    l.push('')
  }
  l.push('BRIEF:', A.task, '', `BASE COMMIT: ${A.base}`, '')
  l.push('Never stage, commit, stash, checkout, reset or restore. Run the checks the brief names. Send long build, test and log output to a log file and print only the exit code, head, tail and error lines with line numbers. If the brief is ambiguous or blocked, return questions instead of guessing.')
  l.push('Return per the schema: done (what you did), paths (changed files with line numbers), tail (verbatim final lines of your last check), leftovers, questions.')
  return l.join('\n')
}
const implSummary = (r) => ({ done: r.done, paths: r.paths, tail: r.tail, leftovers: r.leftovers })

async function runUnit(cfg) {
  const prob = problem(cfg.needs)
  if (prob) return finish('INCOMPLETE', { reason: prob })
  const primary = { key: 'gate', role: cfg.role, profile: cfg.profile }
  phase('Implement')
  const first = await ask(PROFILES.implementer, 'implement', implBody(null), IMPL_SCHEMA)
  if (!first) return finish('INCOMPLETE', { reason: capped ? 'ceiling reached' : 'implementer returned nothing' })
  let impl = implSummary(first)
  if (first.questions.length) return finish('ESCALATE', { reason: 'implementer asked questions', questions: first.questions, implementer: impl })
  let repairs = 0
  let prior = {}
  for (let round = 1; ; round++) {
    const seats = [primary, ...activeSlots()]
    const at = { tier: cfg.tier, rounds: round, repairs, implementer: impl }
    if (!room(seats.length)) return finish('INCOMPLETE', { ...at, reason: 'ceiling reached before review' })
    phase(`Review ${round}`)
    const outs = await runSeats(seats, round, prior)
    const v = combine(outs)
    const state = { ...at, slots: slotReport(outs) }
    if (v.state === 'INCOMPLETE') return finish('INCOMPLETE', { ...state, reason: v.why })
    if (v.state === 'PASS') return finish(...cfg.onPass(state, v, outs))
    if (repairs >= 2) return finish('ESCALATE', { ...state, reason: 'two repair rounds did not clear the findings', open: v.open })
    if (!room(1 + seats.length)) return finish('INCOMPLETE', { ...state, reason: 'ceiling reached before repair', open: v.open })
    repairs++
    phase(`Repair ${repairs}`)
    const fix = await ask(PROFILES.implementer, `repair ${repairs}`, implBody(v.open), IMPL_SCHEMA)
    if (!fix) return finish('INCOMPLETE', { ...state, reason: 'repair returned nothing', open: v.open })
    impl = implSummary(fix)
    if (fix.questions.length) return finish('ESCALATE', { ...state, reason: 'repair asked questions', questions: fix.questions, open: v.open, implementer: impl })
    prior = bySeat(v.open)
  }
}
// === end implement-and-review section ===

// Never runs the chair-tier gate itself: it returns the packet for the chair's verifier.
return await runUnit({
  tier: PROFILES.implementer,
  role: 'deep-reviewer',
  profile: PROFILES.deepReviewer,
  needs: ['invariantsPath', 'evidencePath'],
  onPass: (state, v, outs) => {
    const invariantsHash = outs[0].res.invariantsHash
    if (!/^[0-9a-f]{40,64}$/.test(invariantsHash || '')) return ['INCOMPLETE', { ...state, reason: 'gate did not report invariantsHash' }]
    return [
      'PASS_PENDING_GATE3',
      {
        ...state,
        hash: v.hash,
        fileCount: outs[0].res.fileCount,
        residual: outs.map((o) => `${o.seat.key}: ${o.res.residual}`),
        gate3: { base: A.base, collect: [HASH_CMD, ...COLLECT], invariantsPath: A.invariantsPath, evidencePath: A.evidencePath, hash: v.hash, invariantsHash },
        next: `Hand gate3 and the constraint block to the chair-tier verifier: no diff bytes, no implementer narrative. ${NEXT}`,
      },
    ]
  },
})

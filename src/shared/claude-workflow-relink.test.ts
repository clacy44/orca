import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  claudeWorkflowSlug,
  hasUnlinkedClaudeWorkflow,
  relinkClaudeWorkflowRuns
} from './claude-workflow-relink'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

const NOW = 1_800_000_000_000
let root: string
let transcriptPath: string
let scriptsDir: string
let ages: Map<string, number>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-workflow-relink-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  scriptsDir = join(root, 'proj', 'sess-1', 'workflows', 'scripts')
  mkdirSync(scriptsDir, { recursive: true })
  // Why: an unreadable transcript holds script pairing back, so most tests start with a readable one.
  writeFileSync(transcriptPath, '')
  ages = new Map()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

// Why: birthtime order is unreliable across filesystems, so ages are injected by file name.
const statFn = (path: string) => {
  const age = ages.get(path.slice(scriptsDir.length + 1)) ?? 0
  return { birthtimeMs: age, mtimeMs: age }
}

function script(name: string, runId: string, age: number): void {
  const file = `${claudeWorkflowSlug(name)}-${runId}.js`
  writeFileSync(join(scriptsDir, file), '')
  ages.set(file, age)
}

function finish(runId: string): void {
  writeFileSync(join(root, 'proj', 'sess-1', 'workflows', `${runId}.json`), '{}')
}

const workflow = (
  id: string,
  over: Partial<TrackedClaudeWorkflow> = {}
): TrackedClaudeWorkflow => ({
  id,
  name: 'engine-chair-seats',
  phases: [],
  state: 'running',
  startedAt: NOW,
  entryId: id,
  ...over
})

const relink = (workflows: TrackedClaudeWorkflow[], now = NOW) =>
  relinkClaudeWorkflowRuns(workflows, transcriptPath, now, statFn)

describe('claudeWorkflowSlug', () => {
  it('lowercases and collapses everything outside a-z0-9 to single dashes', () => {
    expect(claudeWorkflowSlug('Skyblock I9land 2026-11-28')).toBe('skyblock-i9land-2026-11-28')
    expect(claudeWorkflowSlug('  --Hello__World!! ')).toBe('hello-world')
    expect(claudeWorkflowSlug('!!!')).toBe('workflow')
  })
})

describe('relinkClaudeWorkflowRuns', () => {
  it('gives an unlinked workflow the only live script of its slug', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 600_000)
    script('other-flow', 'wf_bbbbbbbbbbbb', NOW - 500_000)
    const workflows = [workflow('w1')]
    expect(relink(workflows)).toBe(true)
    expect(workflows[0]).toMatchObject({ runId: 'wf_aaaaaaaaaaaa', relinked: true })
    expect(workflows[0].agentsScannedAt).toBeUndefined()
  })

  it('takes startedAt from the script age, never later than it was', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 600_000)
    const workflows = [workflow('w1')]
    relink(workflows)
    expect(workflows[0].startedAt).toBe(NOW - 600_000)

    script('engine-chair-seats', 'wf_cccccccccccc', NOW + 60_000)
    const later = [workflow('w2', { startedAt: NOW - 5 })]
    relink(later, NOW + 10_000)
    expect(later[0]).toMatchObject({ runId: 'wf_cccccccccccc', startedAt: NOW - 5 })
  })

  it('clears the scan stamp so the next scan runs at once', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    const workflows = [workflow('w1', { agentsScannedAt: NOW })]
    relink(workflows)
    expect(workflows[0]).not.toHaveProperty('agentsScannedAt')
  })

  it('skips finished runs and run ids held by other workflows', () => {
    script('engine-chair-seats', 'wf_finished0001', NOW - 900_000)
    script('engine-chair-seats', 'wf_held00000001', NOW - 800_000)
    script('engine-chair-seats', 'wf_live00000001', NOW - 700_000)
    finish('wf_finished0001')
    const holder = workflow('held', { name: 'something-else', runId: 'wf_held00000001' })
    const workflows = [holder, workflow('w1')]
    expect(relink(workflows)).toBe(true)
    expect(workflows[1].runId).toBe('wf_live00000001')
    expect(holder.runId).toBe('wf_held00000001')
  })

  it('pairs 3 same-name runs with the newest 3 of 4 live scripts, in order', () => {
    script('engine-chair-seats', 'wf_dead00000000', NOW - 900_000)
    script('engine-chair-seats', 'wf_run000000003', NOW - 300_000)
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    const workflows = [workflow('w1'), workflow('w2'), workflow('w3')]
    relink(workflows)
    expect(workflows.map((w) => w.runId)).toEqual([
      'wf_run000000001',
      'wf_run000000002',
      'wf_run000000003'
    ])
  })

  it('pairs the last workflows with the last scripts when there are fewer scripts', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    const workflows = [workflow('w1'), workflow('w2'), workflow('w3')]
    relink(workflows)
    expect(workflows.map((w) => w.runId)).toEqual([undefined, 'wf_run000000001', 'wf_run000000002'])
  })

  it('breaks an age tie by run id and keeps different names apart', () => {
    script('engine-chair-seats', 'wf_run00000002', NOW - 400_000)
    script('engine-chair-seats', 'wf_run00000001', NOW - 400_000)
    script('Skyblock I9land 2026-11-28', 'wf_sky000000001', NOW - 100_000)
    const workflows = [
      workflow('w1'),
      workflow('s1', { name: 'Skyblock I9land 2026-11-28' }),
      workflow('w2')
    ]
    relink(workflows)
    expect(workflows.map((w) => w.runId)).toEqual([
      'wf_run00000001',
      'wf_sky000000001',
      'wf_run00000002'
    ])
  })

  it('relinks a launched workflow with no inventory entry, but never one seen only at PreToolUse', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    const preOnly = workflow('pre', { entryId: undefined })
    expect(relink([preOnly])).toBe(false)
    expect(preOnly.runId).toBeUndefined()
    expect(preOnly.relinkCheckedAt).toBeUndefined()

    const launched = workflow('launched', { entryId: undefined, launched: true })
    expect(relink([launched], NOW + 10_000)).toBe(true)
    expect(launched.runId).toBe('wf_aaaaaaaaaaaa')
  })

  it('leaves linked, finished and failed workflows alone', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    const workflows = [
      workflow('linked', { runId: 'wf_other0000001' }),
      workflow('done', { state: 'done' }),
      workflow('failed', { state: 'failed' })
    ]
    expect(relink(workflows)).toBe(false)
    expect(workflows.map((w) => w.runId)).toEqual(['wf_other0000001', undefined, undefined])
  })

  it('does no work for a second call within 5 s, and picks a new script up after', () => {
    const workflows = [workflow('w1')]
    expect(relink(workflows, NOW)).toBe(false)
    expect(workflows[0].relinkCheckedAt).toBe(NOW)
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    expect(relink(workflows, NOW + 4999)).toBe(false)
    expect(workflows[0].runId).toBeUndefined()
    expect(relink(workflows, NOW + 5000)).toBe(true)
    expect(workflows[0].runId).toBe('wf_aaaaaaaaaaaa')
  })

  it('checks a workflow that was added after the others were stamped', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    const first = workflow('w1', { name: 'nothing-matches' })
    relink([first], NOW)
    const added = workflow('w2')
    expect(relink([first, added], NOW + 1)).toBe(true)
    expect(added.runId).toBe('wf_aaaaaaaaaaaa')
  })

  it('does not throw or change anything for a missing scripts dir or a bad transcript path', () => {
    const workflows = [workflow('w1')]
    rmSync(scriptsDir, { recursive: true })
    expect(relink(workflows)).toBe(false)
    for (const bad of [undefined, 42, 'relative/sess.jsonl', '/abs/sess.txt']) {
      const fresh = [workflow('w2')]
      expect(relinkClaudeWorkflowRuns(fresh, bad, NOW, statFn)).toBe(false)
      expect(fresh[0].runId).toBeUndefined()
    }
    expect(workflows[0].runId).toBeUndefined()
  })

  it('rounds a fractional script age down so a same-millisecond script is not in the future', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW + 0.6)
    const workflows = [workflow('w1', { startedAt: NOW + 1000 })]
    relink(workflows, NOW)
    expect(workflows[0]).toMatchObject({ runId: 'wf_aaaaaaaaaaaa', startedAt: NOW })
  })

  it('never relinks a workflow whose name has no usable slug', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    writeFileSync(join(scriptsDir, 'workflow-wf_bbbbbbbbbbbb.js'), '')
    ages.set('workflow-wf_bbbbbbbbbbbb.js', NOW - 1000)
    writeFileSync(transcriptPath, '')
    const workflows = [workflow('w1', { name: '!!!' }), workflow('w2', { name: '' })]
    // Why: only the one-time transcript lookup is open to them, so the first pass is the last.
    expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(true)
    expect(relink(workflows)).toBe(false)
    expect(workflows.map((w) => w.runId)).toEqual([undefined, undefined])
    expect(workflows.map((w) => w.launchLookupDone)).toEqual([true, true])
    expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(false)
    expect(relink(workflows, NOW + 10_000)).toBe(false)
    expect(workflows[0].relinkCheckedAt).toBe(NOW)
  })

  it('keeps the newest matching scripts when more than 512 files share the directory', () => {
    for (let i = 0; i < 600; i++) {
      writeFileSync(join(scriptsDir, `aa-noise-${i}-wf_noise${String(i).padStart(6, '0')}.js`), '')
    }
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', NOW - 1000)
    const workflows = [workflow('w1')]
    expect(relink(workflows)).toBe(true)
    expect(workflows[0].runId).toBe('wf_aaaaaaaaaaaa')
  })

  it('gives back a guessed run whose result file stays while the workflow still runs, and relinks', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    script('engine-chair-seats', 'wf_run000000003', NOW - 300_000)
    const w1 = workflow('w1', { runId: 'wf_run000000002', relinked: true, relinkCheckedAt: NOW })
    const w2 = workflow('w2', { runId: 'wf_run000000001', relinked: true, relinkCheckedAt: NOW })
    const workflows = [w1, w2]
    finish('wf_run000000002')
    expect(relink(workflows, NOW + 4999)).toBe(false)
    expect(relink(workflows, NOW + 5000)).toBe(false)
    expect(w1).toMatchObject({ runId: 'wf_run000000002', resultSeenAt: NOW + 5000 })
    // Why: the result file may land just before the inventory reports the run done.
    expect(relink(workflows, NOW + 29_999)).toBe(false)
    expect(w1.runId).toBe('wf_run000000002')

    expect(relink(workflows, NOW + 35_000)).toBe(true)
    expect(w1).toMatchObject({ runId: 'wf_run000000003', relinked: true })
    expect(w1).not.toHaveProperty('resultSeenAt')
    expect(w2.runId).toBe('wf_run000000001')
  })

  it('keeps its run and agents when the workflow finishes inside the grace window', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    const agents = [{ id: 'a1', label: 'x', state: 'done' as const }]
    const w1 = workflow('w1', {
      runId: 'wf_run000000001',
      relinked: true,
      relinkCheckedAt: NOW,
      agents
    })
    finish('wf_run000000001')
    relink([w1], NOW + 5000)
    w1.state = 'done'
    expect(relink([w1], NOW + 60_000)).toBe(false)
    expect(w1).toMatchObject({ runId: 'wf_run000000001', agents })
  })

  it('gives a guess back even when no live script is left', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    const w1 = workflow('w1', {
      runId: 'wf_run000000001',
      relinked: true,
      agents: [{ id: 'a1', label: 'x', state: 'running' }]
    })
    finish('wf_run000000001')
    expect(relink([w1])).toBe(false)
    expect(relink([w1], NOW + 30_000)).toBe(true)
    expect(w1).not.toHaveProperty('runId')
    expect(w1).not.toHaveProperty('relinked')
    expect(w1).not.toHaveProperty('agents')
    expect(w1.relinkCheckedAt).toBe(NOW + 30_000)
  })

  it('does not check a run id that came from a real launch', () => {
    const launched = workflow('w1', { runId: 'wf_run000000001', launched: true })
    finish('wf_run000000001')
    expect(relink([launched])).toBe(false)
    expect(launched.runId).toBe('wf_run000000001')
  })

  it('reads real file stats when no stat function is given', () => {
    script('engine-chair-seats', 'wf_aaaaaaaaaaaa', 0)
    const workflows = [workflow('w1', { startedAt: Number.MAX_SAFE_INTEGER })]
    expect(relinkClaudeWorkflowRuns(workflows, transcriptPath, Date.now())).toBe(true)
    expect(workflows[0].runId).toBe('wf_aaaaaaaaaaaa')
    expect(workflows[0].startedAt).toBeLessThanOrEqual(Date.now())
  })
})

describe('relinking through the launch lines of the lead transcript', () => {
  const launch = (taskId: string, runId: string, timestamp?: string): string =>
    JSON.stringify({
      type: 'user',
      ...(timestamp ? { timestamp } : {}),
      toolUseResult: { taskId, runId }
    })
  const writeTranscript = (...lines: string[]) =>
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`)

  it('beats script pairing and links without the inferred flag', () => {
    // Why: pairing would give W1 the older script and W2 the newer one; the transcript says the opposite.
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    writeTranscript(
      launch('w1', 'wf_run000000002', new Date(NOW - 450_000).toISOString()),
      launch('w2', 'wf_run000000001', new Date(NOW - 480_000).toISOString())
    )
    const workflows = [workflow('w1'), workflow('w2')]
    expect(relink(workflows)).toBe(true)
    expect(workflows.map((w) => w.runId)).toEqual(['wf_run000000002', 'wf_run000000001'])
    expect(workflows.map((w) => w.relinked)).toEqual([undefined, undefined])
    expect(workflows.map((w) => w.startedAt)).toEqual([NOW - 450_000, NOW - 480_000])
  })

  it('links a scriptPath-launched run that has no script file', () => {
    writeTranscript(launch('w1', 'wf_nofile000001'))
    const workflows = [workflow('w1', { agentsScannedAt: NOW })]
    expect(relink(workflows)).toBe(true)
    expect(workflows[0]).toMatchObject({ runId: 'wf_nofile000001', startedAt: NOW })
    expect(workflows[0]).not.toHaveProperty('agentsScannedAt')
  })

  it('lets pairing fill the rest and treats exact run ids as held', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    writeTranscript(launch('w2', 'wf_run000000002'))
    const workflows = [workflow('w1'), workflow('w2')]
    relink(workflows)
    expect(workflows.map((w) => [w.runId, w.relinked])).toEqual([
      ['wf_run000000001', true],
      ['wf_run000000002', undefined]
    ])
  })

  it('never gives an exact link back, even when its result file exists', () => {
    writeTranscript(launch('w1', 'wf_run000000001'))
    const exact = workflow('w1')
    const waiting = workflow('w2', { name: 'other-flow' })
    relink([exact, waiting])
    finish('wf_run000000001')
    expect(relink([exact, waiting], NOW + 5000)).toBe(false)
    expect(exact.runId).toBe('wf_run000000001')
  })

  it('takes a run from a guessed link, which then pairs again in the same pass', () => {
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    const guessed = workflow('w1', {
      runId: 'wf_run000000002',
      relinked: true,
      launchLookupDone: true,
      relinkCheckedAt: NOW
    })
    const exact = workflow('w2')
    writeTranscript(launch('w2', 'wf_run000000002'))
    expect(relink([guessed, exact], NOW + 5000)).toBe(true)
    expect(exact).toMatchObject({ runId: 'wf_run000000002' })
    expect(exact).not.toHaveProperty('relinked')
    expect(guessed).toMatchObject({ runId: 'wf_run000000001', relinked: true })
  })

  it('retries an unreadable transcript on later passes instead of giving up', () => {
    rmSync(transcriptPath)
    const workflows = [workflow('w1')]
    expect(relink(workflows)).toBe(false)
    expect(workflows[0]).toMatchObject({ launchLookupAttempts: 1 })
    expect(workflows[0].launchLookupDone).toBeUndefined()
    expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(true)

    writeTranscript(launch('w1', 'wf_late00000001'))
    expect(relink(workflows, NOW + 5000)).toBe(true)
    expect(workflows[0]).toMatchObject({ runId: 'wf_late00000001', launchLookupDone: true })
  })

  it('stops retrying an unreadable transcript after three attempts', () => {
    rmSync(transcriptPath)
    const workflows = [workflow('w1', { name: '!!!' })]
    for (const step of [0, 1, 2]) {
      expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(true)
      relink(workflows, NOW + step * 5000)
    }
    expect(workflows[0]).toMatchObject({ launchLookupAttempts: 3, launchLookupDone: true })
    expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(false)
  })

  it('holds script pairing back while the transcript is unreadable, then links exactly', () => {
    rmSync(transcriptPath)
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    script('engine-chair-seats', 'wf_run000000002', NOW - 400_000)
    const workflows = [workflow('w1')]
    expect(relink(workflows)).toBe(false)
    expect(workflows[0].runId).toBeUndefined()

    // Why: the transcript says W1 owns the older run, which pairing would have given to a newer one.
    writeTranscript(launch('w1', 'wf_run000000001'))
    expect(relink(workflows, NOW + 5000)).toBe(true)
    expect(workflows[0].runId).toBe('wf_run000000001')
    expect(workflows[0]).not.toHaveProperty('relinked')
  })

  it('pairs by script once the transcript has failed three times', () => {
    rmSync(transcriptPath)
    script('engine-chair-seats', 'wf_run000000001', NOW - 500_000)
    const workflows = [workflow('w1')]
    relink(workflows, NOW)
    relink(workflows, NOW + 5000)
    expect(workflows[0].runId).toBeUndefined()
    expect(relink(workflows, NOW + 10_000)).toBe(true)
    expect(workflows[0]).toMatchObject({ runId: 'wf_run000000001', relinked: true })
  })

  it('keeps a run held by a real launch', () => {
    writeTranscript(launch('w2', 'wf_run000000001'))
    const launched = workflow('w1', { runId: 'wf_run000000001', launched: true })
    const exact = workflow('w2')
    relink([launched, exact])
    expect(exact.runId).toBeUndefined()
    expect(launched.runId).toBe('wf_run000000001')
  })

  it('searches the transcript once per workflow', () => {
    writeFileSync(transcriptPath, '')
    const workflows = [workflow('w1')]
    expect(relink(workflows)).toBe(false)
    expect(workflows[0].launchLookupDone).toBe(true)
    writeTranscript(launch('w1', 'wf_late00000001'))
    expect(relink(workflows, NOW + 5000)).toBe(false)
    expect(workflows[0].runId).toBeUndefined()
  })

  it('does not look up a launched workflow that has no entry id', () => {
    writeTranscript(launch('w1', 'wf_run000000001'))
    const launched = workflow('w1', { entryId: undefined, launched: true })
    relink([launched])
    expect(launched.runId).toBeUndefined()
    expect(launched.launchLookupDone).toBeUndefined()
  })

  it('links a workflow with an unusable name, and then stops waiting for it', () => {
    writeTranscript(launch('w1', 'wf_run000000001'))
    const workflows = [workflow('w1', { name: '!!!' }), workflow('w2', { name: '' })]
    expect(relink(workflows)).toBe(true)
    expect(workflows.map((w) => w.runId)).toEqual(['wf_run000000001', undefined])
    expect(hasUnlinkedClaudeWorkflow(workflows)).toBe(false)
  })
})

describe('hasUnlinkedClaudeWorkflow', () => {
  it('is true only for a running, runless, launched-or-listed workflow', () => {
    expect(hasUnlinkedClaudeWorkflow(undefined)).toBe(false)
    expect(hasUnlinkedClaudeWorkflow([workflow('a', { entryId: undefined })])).toBe(false)
    expect(hasUnlinkedClaudeWorkflow([workflow('a', { runId: 'wf_aaaaaaaaaaaa' })])).toBe(false)
    expect(hasUnlinkedClaudeWorkflow([workflow('a', { state: 'done' })])).toBe(false)
    expect(hasUnlinkedClaudeWorkflow([workflow('a')])).toBe(true)
    expect(hasUnlinkedClaudeWorkflow([workflow('a', { entryId: undefined, launched: true })])).toBe(
      true
    )
  })
})

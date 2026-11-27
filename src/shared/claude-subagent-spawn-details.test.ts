import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_PENDING_SPAWNS_MAX,
  readClaudeSubagentMeta,
  recordClaudeAgentToolSpawn,
  resolveClaudeSubagentSpawnDetails,
  type ClaudePendingSpawns
} from './claude-subagent-spawn-details'

const record = (
  pending: ClaudePendingSpawns,
  payload: Record<string, unknown>,
  now: number
): void => recordClaudeAgentToolSpawn(pending, payload.hook_event_name, payload, now)

let root: string
let transcriptPath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-spawn-details-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  mkdirSync(join(root, 'proj', 'sess-1', 'subagents'), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeMeta(agentId: string, body: unknown): string {
  const file = join(root, 'proj', 'sess-1', 'subagents', `agent-${agentId}.meta.json`)
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
  return file
}

const spawn = (toolUseId: string, input: Record<string, unknown>) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_use_id: toolUseId,
  tool_input: input
})

describe('recordClaudeAgentToolSpawn', () => {
  it('records Agent and Task PreToolUse spawns only', () => {
    const pending: ClaudePendingSpawns = new Map()
    record(
      pending,
      spawn('t1', { description: 'Map tree', subagent_type: 'fast-worker', model: 'sonnet' }),
      5
    )
    record(pending, { ...spawn('t2', { description: 'Old name' }), tool_name: 'Task' }, 6)
    record(pending, { ...spawn('t3', {}), tool_name: 'Bash' }, 7)
    record(pending, { ...spawn('t4', {}), hook_event_name: 'PostToolUse' }, 8)
    record(pending, { ...spawn('', {}) }, 9)
    expect([...pending.keys()]).toEqual(['t1', 't2'])
    expect(pending.get('t1')).toEqual({
      description: 'Map tree',
      subagentType: 'fast-worker',
      model: 'sonnet',
      at: 5
    })
  })

  it('drops the oldest spawn past the cap', () => {
    const pending: ClaudePendingSpawns = new Map()
    for (let i = 0; i < CLAUDE_PENDING_SPAWNS_MAX + 3; i++) {
      record(pending, spawn(`t${i}`, { description: `d${i}` }), i)
    }
    expect(pending.size).toBe(CLAUDE_PENDING_SPAWNS_MAX)
    expect(pending.has('t0')).toBe(false)
    expect(pending.has('t2')).toBe(false)
    expect(pending.has('t3')).toBe(true)
  })
})

describe('readClaudeSubagentMeta', () => {
  const real = {
    agentType: 'fast-worker',
    description: 'Map sidebar agent tree data',
    toolUseId: 'toolu_abc',
    spawnDepth: 1,
    requestShape: 'background',
    requestNonInteractive: true
  }

  it('reads the real meta.json shape next to the lead transcript', () => {
    writeMeta('a1b2', real)
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'a1b2')).toEqual({
      description: 'Map sidebar agent tree data',
      toolUseId: 'toolu_abc'
    })
  })

  it('prefers agent_transcript_path when present', () => {
    const file = writeMeta('a1b2', real)
    const agentTranscript = file.replace(/\.meta\.json$/, '.jsonl')
    expect(
      readClaudeSubagentMeta(
        { agent_transcript_path: agentTranscript, transcript_path: '/nope/x.jsonl' },
        'a1b2'
      ).description
    ).toBe('Map sidebar agent tree data')
  })

  it('returns {} for missing, oversized, malformed, or non-object files', () => {
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'missing')).toEqual({})
    writeMeta('big', JSON.stringify({ description: 'x'.repeat(5000) }))
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'big')).toEqual({})
    writeMeta('bad', '{not json')
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'bad')).toEqual({})
    writeMeta('arr', '[1,2]')
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'arr')).toEqual({})
    writeMeta('num', '{"description": 7}')
    expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, 'num')).toEqual({})
  })

  it('rejects traversal ids and bad paths without reading', () => {
    writeMeta('a1b2', real)
    for (const id of ['../a1b2', 'a/b', '', 'a'.repeat(65), 'a b', '..']) {
      expect(readClaudeSubagentMeta({ transcript_path: transcriptPath }, id)).toEqual({})
    }
    expect(readClaudeSubagentMeta({ transcript_path: 'relative/sess-1.jsonl' }, 'a1b2')).toEqual({})
    expect(
      readClaudeSubagentMeta({ transcript_path: join(root, 'proj', 'sess-1.txt') }, 'a1b2')
    ).toEqual({})
    expect(readClaudeSubagentMeta({}, 'a1b2')).toEqual({})
    expect(readClaudeSubagentMeta({ transcript_path: 5 }, 'a1b2')).toEqual({})
  })
})

describe('resolveClaudeSubagentSpawnDetails', () => {
  it('meta.json wins and supplies the model through its toolUseId', () => {
    const pending: ClaudePendingSpawns = new Map()
    record(
      pending,
      spawn('toolu_abc', { description: 'From tool', subagent_type: 'fast-worker', model: 'opus' }),
      1
    )
    writeMeta('a1', { agentType: 'fast-worker', description: 'From meta', toolUseId: 'toolu_abc' })
    expect(
      resolveClaudeSubagentSpawnDetails(
        pending,
        { transcript_path: transcriptPath },
        'a1',
        'fast-worker'
      )
    ).toEqual({ description: 'From meta', model: 'opus', descriptionSource: 'meta' })
    expect(pending.size).toBe(0)
  })

  it('falls back to the only pending spawn of the same type', () => {
    const pending: ClaudePendingSpawns = new Map()
    record(
      pending,
      spawn('t1', { description: 'Only one', subagent_type: 'fast-worker', model: 'haiku' }),
      1
    )
    record(pending, spawn('t2', { description: 'Other', subagent_type: 'reviewer' }), 2)
    expect(
      resolveClaudeSubagentSpawnDetails(
        pending,
        { transcript_path: transcriptPath },
        'a1',
        'fast-worker'
      )
    ).toEqual({ description: 'Only one', model: 'haiku', descriptionSource: 'spawn' })
    expect([...pending.keys()]).toEqual(['t2'])
  })

  it('gives no description when two pending spawns share the type', () => {
    const pending: ClaudePendingSpawns = new Map()
    record(pending, spawn('t1', { description: 'A', subagent_type: 'fast-worker' }), 1)
    record(pending, spawn('t2', { description: 'B', subagent_type: 'fast-worker' }), 2)
    expect(
      resolveClaudeSubagentSpawnDetails(
        pending,
        { transcript_path: transcriptPath },
        'a1',
        'fast-worker'
      )
    ).toEqual({})
    expect(pending.size).toBe(2)
  })

  it('returns {} with no meta, no type, or a type nobody spawned', () => {
    const pending: ClaudePendingSpawns = new Map()
    record(pending, spawn('t1', { description: 'A', subagent_type: 'fast-worker' }), 1)
    expect(resolveClaudeSubagentSpawnDetails(pending, {}, 'a1', undefined)).toEqual({})
    expect(resolveClaudeSubagentSpawnDetails(pending, {}, 'a1', 'reviewer')).toEqual({})
  })
})

describe('workflow agent sidecars', () => {
  const workflow = (over: Partial<TrackedClaudeWorkflow> = {}): TrackedClaudeWorkflow => ({
    id: 'toolu_w1',
    name: 'ship',
    phases: [{ title: 'Plan' }, { title: 'Build' }],
    state: 'running',
    startedAt: 1,
    runId: 'wf_abc123',
    ...over
  })
  const sidecar = {
    description: 'design-int64-a',
    workflowPhase: 'Build',
    name: 'a',
    model: 'sonnet',
    toolUseId: 'toolu_x',
    parentAgentId: 'p1'
  }

  function writeWorkflowMeta(runId: string, agentId: string, body: unknown): string {
    const dir = join(root, 'proj', 'sess-1', 'subagents', 'workflows', runId)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `agent-${agentId}.meta.json`)
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
    return file
  }

  const resolve = (workflows: TrackedClaudeWorkflow[], agentId = 'a1b2') =>
    resolveClaudeSubagentSpawnDetails(
      new Map(),
      { transcript_path: transcriptPath },
      agentId,
      'general-purpose',
      workflows
    )

  it('links a workflow agent to its workflow, label, model, and phase', () => {
    writeWorkflowMeta('wf_abc123', 'a1b2', sidecar)
    expect(resolve([workflow()])).toEqual({
      descriptionSource: 'meta',
      description: 'design-int64-a',
      model: 'sonnet',
      workflowId: 'toolu_w1',
      phaseIndex: 1
    })
  })

  it('omits the phase index when the phase title is unknown', () => {
    writeWorkflowMeta('wf_abc123', 'a1b2', { ...sidecar, workflowPhase: 'Nope' })
    const details = resolve([workflow()])
    expect(details).toMatchObject({ description: 'design-int64-a', workflowId: 'toolu_w1' })
    expect(details).not.toHaveProperty('phaseIndex')
  })

  it('finds the run among several workflows and ignores ones without a run id', () => {
    writeWorkflowMeta('wf_other99', 'a1b2', sidecar)
    expect(
      resolve([workflow({ id: 'a', runId: undefined }), workflow({ id: 'b', runId: 'wf_other99' })])
    ).toMatchObject({ workflowId: 'b' })
  })

  it('prefers the default sidecar when it names the agent', () => {
    writeMeta('a1b2', { description: 'Default label' })
    writeWorkflowMeta('wf_abc123', 'a1b2', sidecar)
    expect(resolve([workflow()])).toEqual({
      description: 'Default label',
      descriptionSource: 'meta'
    })
  })

  it('rejects bad run ids, traversal ids, oversized and malformed sidecars', () => {
    for (const runId of [
      'wf_',
      'wf_ab',
      'WF_ABC123',
      'wf_../../x',
      'wf_abc123/..',
      `wf_${'a'.repeat(70)}`
    ]) {
      expect(resolve([workflow({ runId })])).toEqual({})
    }
    writeWorkflowMeta('wf_abc123', 'a1b2', sidecar)
    expect(resolve([workflow()], '../a1b2')).toEqual({})
    writeWorkflowMeta('wf_abc123', 'big', { ...sidecar, pad: 'x'.repeat(5000) })
    expect(resolve([workflow()], 'big')).toEqual({})
    writeWorkflowMeta('wf_abc123', 'bad', '{nope')
    expect(resolve([workflow()], 'bad')).toEqual({})
  })

  it('probes at most eight workflows', () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      workflow({ id: `w${i}`, runId: `wf_run${i}abc` })
    )
    writeWorkflowMeta('wf_run8abc', 'a1b2', sidecar)
    expect(resolve(many)).toEqual({})
    writeWorkflowMeta('wf_run7abc', 'a1b2', sidecar)
    expect(resolve(many)).toMatchObject({ workflowId: 'w7' })
  })
})

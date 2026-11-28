import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS,
  markClaudeWorkflowAgentStopped,
  noteClaudeWorkflowAgentSeen,
  refreshClaudeWorkflowAgents
} from './claude-workflow-agents'
import type { ClaudeSubagentRoster } from './claude-subagent-roster'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

const RUN_ID = 'wf_abc123'
let root: string
let transcriptPath: string
let runDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-workflow-agents-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  runDir = join(root, 'proj', 'sess-1', 'subagents', 'workflows', RUN_ID)
  mkdirSync(runDir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const workflow = (over: Partial<TrackedClaudeWorkflow> = {}): TrackedClaudeWorkflow => ({
  id: 'toolu_w1',
  name: 'engine-chair-seats',
  phases: [{ title: 'Plan' }, { title: 'Build' }],
  state: 'running',
  startedAt: 1,
  launched: true,
  runId: RUN_ID,
  ...over
})

function sidecar(agentId: string, body: Record<string, unknown> | string): void {
  writeFileSync(
    join(runDir, `agent-${agentId}.meta.json`),
    typeof body === 'string' ? body : JSON.stringify(body)
  )
}

const live = (...rows: [string, 'working' | 'idle'][]): ClaudeSubagentRoster =>
  new Map(rows.map(([id, state]) => [id, { state, startedAt: 1 }]))

describe('refreshClaudeWorkflowAgents', () => {
  it('lists run agents with label, phase, model, and state', () => {
    sidecar('a1', {
      description: 'design-a',
      workflowPhase: 'Plan',
      model: 'sonnet',
      finished: true
    })
    sidecar('a2', { description: 'design-b', workflowPhase: 'Build' })
    sidecar('a3', { description: 'design-c', workflowPhase: 'Nope' })
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, live(['a2', 'working']), 1000)
    expect(w.agents).toEqual([
      { id: 'a1', label: 'design-a', phaseIndex: 0, model: 'sonnet', state: 'done' },
      { id: 'a2', label: 'design-b', phaseIndex: 1, state: 'running' },
      { id: 'a3', label: 'design-c', state: 'running' }
    ])
  })

  it('does not depend on the finished flag: a seen agent that left the roster is done', () => {
    sidecar('a1', { description: 'design-a' })
    sidecar('a2', { description: 'design-b' })
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, live(['a1', 'working'], ['a2', 'working']), 1000)
    expect(w.agents?.map((a) => a.state)).toEqual(['running', 'running'])
    refreshClaudeWorkflowAgents(
      w,
      transcriptPath,
      live(['a2', 'idle']),
      1000 + CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS
    )
    expect(w.agents?.map((a) => a.state)).toEqual(['done', 'done'])
    // A live row revives it.
    refreshClaudeWorkflowAgents(w, transcriptPath, live(['a1', 'working']), 20_000)
    expect(w.agents?.map((a) => a.state)).toEqual(['running', 'done'])
  })

  it('keeps an agent done once marked, even after the seen set evicts it', () => {
    sidecar('a1', { description: 'design-a' })
    const w = workflow()
    noteClaudeWorkflowAgentSeen(w, 'a1')
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.agents?.[0].state).toBe('done')
    for (let i = 0; i < 200; i++) {
      noteClaudeWorkflowAgentSeen(w, `x${i}`)
    }
    expect(w.seenAgentIds?.has('a1')).toBe(false)
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 20_000)
    expect(w.agents?.[0].state).toBe('done')
    // A live roster row is stronger evidence and revives it.
    refreshClaudeWorkflowAgents(w, transcriptPath, live(['a1', 'working']), 40_000)
    expect(w.agents?.[0].state).toBe('running')
  })

  it('counts an agent noted at SubagentStart as seen', () => {
    sidecar('a1', { description: 'design-a' })
    const w = workflow()
    noteClaudeWorkflowAgentSeen(w, 'a1')
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.agents?.[0].state).toBe('done')
  })

  it('scans at most once per interval per workflow', () => {
    sidecar('a1', { description: 'design-a' })
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    sidecar('a2', { description: 'design-b' })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000 + 4999)
    expect(w.agents).toHaveLength(1)
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000 + 5000)
    expect(w.agents).toHaveLength(2)
  })

  it('rescans once when the workflow finishes, marking every agent done', () => {
    sidecar('a1', { description: 'design-a' })
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    sidecar('a2', { description: 'design-b' })
    w.state = 'done'
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1001)
    expect(w.agents?.map((a) => [a.id, a.state])).toEqual([
      ['a1', 'done'],
      ['a2', 'done']
    ])
    sidecar('a3', { description: 'design-c' })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 99_000)
    expect(w.agents).toHaveLength(2)
  })

  it('keeps the previous agents when the run directory cannot be read', () => {
    sidecar('a1', { description: 'design-a' })
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    rmSync(runDir, { recursive: true, force: true })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 10_000)
    expect(w.agents).toHaveLength(1)
  })

  it('skips workflows without a valid run id and unusable transcript paths', () => {
    sidecar('a1', { description: 'design-a' })
    for (const runId of [undefined, 'wf_', 'wf_../x', 'WF_ABC123']) {
      const w = workflow({ runId })
      refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
      expect(w.agents).toBeUndefined()
    }
    for (const path of [undefined, 5, 'relative/sess-1.jsonl', join(root, 'proj', 'sess-1.txt')]) {
      const w = workflow()
      refreshClaudeWorkflowAgents(w, path, undefined, 1000)
      expect(w.agents).toBeUndefined()
    }
  })

  it('ignores odd file names, oversized and malformed sidecars, and labels a nameless one by id', () => {
    sidecar('ok', { description: 'fine' })
    sidecar('a'.repeat(65), { description: 'id too long' })
    sidecar('big', { description: 'x', pad: 'p'.repeat(5000) })
    sidecar('bad', '{nope')
    sidecar('arr', '[1]')
    sidecar('nolabel', { workflowPhase: 'Plan' })
    writeFileSync(join(runDir, 'agent-x.txt'), '{}')
    writeFileSync(join(runDir, 'other.meta.json'), '{"description":"x"}')
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.agents?.map((a) => a.id).sort()).toEqual(['nolabel', 'ok'])
    expect(w.agents?.find((a) => a.id === 'nolabel')?.label).toBe('nolabel')
  })

  it('caps the agent list', () => {
    for (let i = 0; i < 40; i++) {
      sidecar(`a${String(i).padStart(2, '0')}`, { description: `agent ${i}` })
    }
    const w = workflow()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.agents).toHaveLength(32)
  })
})

describe('roster rows of a run', () => {
  it('attaches rows with a missing or stale workflow id and fills their description, keeping their state', () => {
    sidecar('a1', { description: 'seat-a', workflowPhase: 'Build', model: 'sonnet' })
    sidecar('a2', { description: 'seat-b' })
    sidecar('a3', { description: 'seat-c' })
    const roster: ClaudeSubagentRoster = new Map([
      ['a1', { state: 'working', startedAt: 1, agentType: 'general-purpose' }],
      [
        'a2',
        {
          state: 'idle',
          startedAt: 1,
          workflowId: 'gone',
          phaseIndex: 3,
          description: 'Lead guess',
          descriptionSource: 'spawn'
        }
      ],
      [
        'a3',
        {
          state: 'working',
          startedAt: 1,
          workflowId: 'gone',
          description: 'Mine',
          descriptionSource: 'meta',
          model: 'opus'
        }
      ]
    ])
    refreshClaudeWorkflowAgents(workflow(), transcriptPath, roster, 1000)
    expect(roster.get('a1')).toMatchObject({
      workflowId: 'toolu_w1',
      description: 'seat-a',
      descriptionSource: 'meta',
      phaseIndex: 1,
      model: 'sonnet',
      state: 'working',
      agentType: 'general-purpose'
    })
    expect(roster.get('a2')).toMatchObject({
      workflowId: 'toolu_w1',
      description: 'seat-b',
      descriptionSource: 'meta',
      state: 'idle'
    })
    expect(roster.get('a2')).not.toHaveProperty('phaseIndex')
    expect(roster.get('a3')).toMatchObject({
      workflowId: 'toolu_w1',
      description: 'Mine',
      model: 'opus'
    })
  })

  it('leaves rows without a sidecar alone', () => {
    sidecar('a1', { description: 'seat-a' })
    const roster: ClaudeSubagentRoster = new Map([
      ['other', { state: 'working', startedAt: 1, workflowId: 'toolu_w9' }]
    ])
    refreshClaudeWorkflowAgents(workflow(), transcriptPath, roster, 1000)
    expect(roster.get('other')).toEqual({ state: 'working', startedAt: 1, workflowId: 'toolu_w9' })
  })
})

describe('markClaudeWorkflowAgentStopped', () => {
  it('marks the agent done in memory and records it as seen', () => {
    const w = workflow({
      agents: [
        { id: 'a1', label: 'x', state: 'running' },
        { id: 'a2', label: 'y', state: 'running' }
      ]
    })
    markClaudeWorkflowAgentStopped(w, 'a1')
    expect(w.agents?.map((a) => a.state)).toEqual(['done', 'running'])
    expect(w.seenAgentIds?.has('a1')).toBe(true)
  })

  it('keeps the seen set bounded, dropping the oldest ids', () => {
    const w = workflow()
    for (let i = 0; i < 200; i++) {
      noteClaudeWorkflowAgentSeen(w, `x${i}`)
    }
    expect(w.seenAgentIds?.size).toBe(64)
    expect(w.seenAgentIds?.has('x199')).toBe(true)
    expect(w.seenAgentIds?.has('x0')).toBe(false)
  })

  it('records an agent that is not in the list yet, so the next scan reads it as done', () => {
    sidecar('a9', { description: 'late' })
    const w = workflow()
    markClaudeWorkflowAgentStopped(w, 'a9')
    expect(w.agents).toBeUndefined()
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.agents?.[0]).toMatchObject({ id: 'a9', state: 'done' })
  })
})

describe('derived workflow phases', () => {
  // Sidecars are ordered by creation time; space the writes past the filesystem clock tick.
  function ordered(
    agentId: string,
    phase: string | undefined,
    extra: Record<string, unknown> = {}
  ) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
    sidecar(agentId, { description: agentId, ...(phase ? { workflowPhase: phase } : {}), ...extra })
  }
  it('derives phase titles from the agents when none were declared', () => {
    ordered('z1', 'Plan')
    ordered('a2', 'Build')
    ordered('m3', 'Plan')
    ordered('b4', undefined)
    const w = workflow({ phases: [] })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.phases).toEqual([{ title: 'Plan' }, { title: 'Build' }])
    expect(w.agents?.map((a) => [a.id, a.phaseIndex])).toEqual([
      ['z1', 0],
      ['a2', 1],
      ['m3', 0],
      ['b4', undefined]
    ])
  })

  it('appends new phases on later scans and keeps earlier indexes', () => {
    ordered('a1', 'Plan')
    const w = workflow({ phases: [] })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    ordered('a2', 'Ship')
    ordered('a3', 'Build')
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 10_000)
    expect(w.phases.map((p) => p.title)).toEqual(['Plan', 'Ship', 'Build'])
    expect(w.agents?.map((a) => a.phaseIndex)).toEqual([0, 1, 2])
  })

  it('lets declared phases win and never adds to them', () => {
    ordered('a1', 'Build')
    ordered('a2', 'Surprise')
    const w = workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }] })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.phases).toEqual([{ title: 'Plan' }, { title: 'Build' }])
    expect(w.agents?.map((a) => a.phaseIndex)).toEqual([1, undefined])
  })

  it('caps derived phases at twelve', () => {
    for (let i = 0; i < 15; i++) {
      ordered(`a${String(i).padStart(2, '0')}`, `Phase ${i}`)
    }
    const w = workflow({ phases: [] })
    refreshClaudeWorkflowAgents(w, transcriptPath, undefined, 1000)
    expect(w.phases).toHaveLength(12)
    expect(w.agents?.at(-1)?.phaseIndex).toBeUndefined()
  })
})

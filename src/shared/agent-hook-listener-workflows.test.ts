import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPaneCacheState,
  createHookListenerState,
  markClaudeLeadTurnInterrupted,
  movePaneCacheState,
  normalizeHookPayload,
  seedClaudeSubagentRosterFromSnapshots,
  type HookListenerState
} from './agent-hook-listener'
import { makePaneKey } from './stable-pane-id'

const RUN_ID = 'wf_abc123'
const PANE = makePaneKey('tab-a', '11111111-1111-4111-8111-111111111111')
const OTHER_PANE = makePaneKey('tab-b', '22222222-2222-4222-8222-222222222222')
const SCRIPT = `export const meta = {
  name: 'release-train',
  description: 'Ship the release',
  phases: [{ title: 'Plan' }, { title: 'Build' }]
}
export default async function run() {}`
const RUNNING_SHELL = {
  id: 'b8rs2wmxg',
  type: 'shell',
  status: 'running',
  description: 'Sleep for 15 seconds',
  command: 'sleep 15'
}

let root: string
let transcriptPath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-listener-workflows-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  mkdirSync(join(root, 'proj', 'sess-1', 'subagents'), { recursive: true })
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

function claudeEvent(state: HookListenerState, paneKey: string, payload: Record<string, unknown>) {
  return normalizeHookPayload(state, 'claude', { paneKey, payload }, 'production')?.payload
}

function writeMeta(agentId: string, body: Record<string, unknown>): void {
  writeFileSync(
    join(root, 'proj', 'sess-1', 'subagents', `agent-${agentId}.meta.json`),
    JSON.stringify(body)
  )
}

function spawnAgent(state: HookListenerState, toolUseId: string, input: Record<string, unknown>) {
  return claudeEvent(state, PANE, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_use_id: toolUseId,
    tool_input: input,
    transcript_path: transcriptPath
  })
}

function startChild(state: HookListenerState, agentId: string, agentType: string) {
  return claudeEvent(state, PANE, {
    hook_event_name: 'SubagentStart',
    agent_id: agentId,
    agent_type: agentType,
    transcript_path: transcriptPath
  })
}

describe('Claude workflows in status payloads', () => {
  it('shows a Workflow tool call as running and keeps it running after the launch PostToolUse', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    const started = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    expect(started?.workflows).toEqual([
      {
        id: 'toolu_w1',
        name: 'release-train',
        description: 'Ship the release',
        phases: [{ title: 'Plan' }, { title: 'Build' }],
        state: 'running',
        startedAt: expect.any(Number)
      }
    ])
    const launched = claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID, taskId: 'task_9' }
    })
    expect(launched?.workflows?.[0]).toMatchObject({ id: 'toolu_w1', state: 'running' })
    expect(launched?.workflows?.[0]).not.toHaveProperty('runId')
    expect(state.claudeWorkflowsByPaneKey.get(PANE)?.[0]).toMatchObject({
      runId: RUN_ID,
      taskId: 'task_9'
    })
  })

  it('marks a failed Workflow call failed and keeps it across the Stop', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { scriptPath: '/repo/ship.js' }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUseFailure',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1'
    })
    const stopped = claudeEvent(state, PANE, { hook_event_name: 'Stop', background_tasks: [] })
    expect(stopped?.workflows).toMatchObject([{ name: 'ship.js', state: 'failed' }])
  })

  it('ignores Workflow tool events that carry an agent_id', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    const childEvent = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      agent_id: 'a1',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_child',
      tool_input: { name: 'nested' }
    })
    expect(childEvent?.workflows).toBeUndefined()
  })

  it('still records a Workflow launch response that races an AskUserQuestion wait', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { name: 'w' }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_q',
      tool_input: { questions: [{ question: 'ok?' }] }
    })
    const sibling = claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID }
    })
    expect(sibling?.workflows?.[0].state).toBe('running')
    expect(state.claudeWorkflowsByPaneKey.get(PANE)?.[0].runId).toBe(RUN_ID)
  })

  function launchWorkflow(state: HookListenerState): void {
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID, taskId: 'task_9' }
    })
  }
  const workflowEntry = (status: string) => ({
    id: 'task_9',
    type: 'workflow',
    status,
    description: 'Release train',
    name: 'release-train'
  })

  it('finishes a launched workflow from its background_tasks entry, not from PostToolUse', () => {
    const state = createHookListenerState()
    launchWorkflow(state)
    const running = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [workflowEntry('running')]
    })
    expect(running?.workflows).toMatchObject([{ id: 'toolu_w1', state: 'running' }])
    expect(running?.backgroundCommands).toBeUndefined()
    const done = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [workflowEntry('completed')]
    })
    expect(done?.workflows).toMatchObject([{ id: 'toolu_w1', state: 'done' }])
    expect(done?.workflows?.[0].endedAt).toEqual(expect.any(Number))
  })

  it.each(['failed', 'killed'])('marks a %s workflow entry failed', (status) => {
    const state = createHookListenerState()
    launchWorkflow(state)
    const stopped = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [workflowEntry(status)]
    })
    expect(stopped?.workflows).toMatchObject([{ id: 'toolu_w1', state: 'failed' }])
  })

  it('marks a matched workflow done once its entry leaves the lead inventory', () => {
    const state = createHookListenerState()
    launchWorkflow(state)
    claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [workflowEntry('running')]
    })
    const gone = claudeEvent(state, PANE, { hook_event_name: 'Stop', background_tasks: [] })
    expect(gone?.workflows).toMatchObject([{ state: 'done' }])
  })

  it('does not finish a workflow from a child SubagentStop inventory that omits it', () => {
    const state = createHookListenerState()
    launchWorkflow(state)
    claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [workflowEntry('running')]
    })
    startChild(state, 'a1', 'general-purpose')
    const childStop = claudeEvent(state, PANE, {
      hook_event_name: 'SubagentStop',
      agent_id: 'a1',
      background_tasks: []
    })
    expect(childStop?.workflows).toMatchObject([{ state: 'running' }])
  })

  it('adds a workflow for an inventory entry the listener never saw launch', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    const stopped = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [{ ...workflowEntry('running'), id: 'task_77', name: 'orphan' }]
    })
    expect(stopped?.workflows).toMatchObject([{ id: 'task_77', name: 'orphan', state: 'running' }])
  })
})

describe('Claude subagent spawn details', () => {
  it('takes the description from meta.json and the model from the spawn call', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    spawnAgent(state, 'toolu_abc', {
      description: 'From tool',
      subagent_type: 'fast-worker',
      model: 'opus'
    })
    writeMeta('a1b2', {
      agentType: 'fast-worker',
      description: 'Map sidebar agent tree data',
      toolUseId: 'toolu_abc'
    })
    const started = startChild(state, 'a1b2', 'fast-worker')
    expect(started?.subagents).toMatchObject([
      {
        id: 'a1b2',
        agentType: 'fast-worker',
        description: 'Map sidebar agent tree data',
        model: 'opus'
      }
    ])
  })

  it('falls back to the only pending spawn of the same type', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    spawnAgent(state, 'toolu_1', {
      description: 'Only one',
      subagent_type: 'fast-worker',
      model: 'haiku'
    })
    expect(startChild(state, 'a1b2', 'fast-worker')?.subagents).toMatchObject([
      { id: 'a1b2', description: 'Only one', model: 'haiku' }
    ])
  })

  it('leaves the description empty when two same-type spawns are pending', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    spawnAgent(state, 'toolu_1', { description: 'A', subagent_type: 'fast-worker' })
    spawnAgent(state, 'toolu_2', { description: 'B', subagent_type: 'fast-worker' })
    const started = startChild(state, 'a1b2', 'fast-worker')
    expect(started?.subagents?.[0].description).toBeUndefined()
  })

  it('re-probes meta.json on child tool events, at most three times', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    spawnAgent(state, 'toolu_1', { description: 'A', subagent_type: 'fast-worker' })
    spawnAgent(state, 'toolu_2', { description: 'B', subagent_type: 'fast-worker' })
    startChild(state, 'a1b2', 'fast-worker')
    const childTool = () =>
      claudeEvent(state, PANE, {
        hook_event_name: 'PreToolUse',
        agent_id: 'a1b2',
        agent_type: 'fast-worker',
        tool_name: 'Read',
        transcript_path: transcriptPath
      })
    for (let i = 0; i < 3; i++) {
      expect(childTool()?.subagents?.[0].description).toBeUndefined()
    }
    writeMeta('a1b2', { description: 'Late meta', toolUseId: 'toolu_1' })
    // Probes are spent; the late file is no longer read.
    expect(childTool()?.subagents?.[0].description).toBeUndefined()

    const fresh = createHookListenerState()
    claudeEvent(fresh, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    spawnAgent(fresh, 'toolu_1', { description: 'A', subagent_type: 'fast-worker' })
    spawnAgent(fresh, 'toolu_2', { description: 'B', subagent_type: 'fast-worker' })
    startChild(fresh, 'a1b2', 'fast-worker')
    writeMeta('a1b2', { description: 'Late meta', toolUseId: 'toolu_1' })
    const probed = claudeEvent(fresh, PANE, {
      hook_event_name: 'PreToolUse',
      agent_id: 'a1b2',
      agent_type: 'fast-worker',
      tool_name: 'Read',
      transcript_path: transcriptPath
    })
    expect(probed?.subagents?.[0].description).toBe('Late meta')
  })
})

describe('Claude workflow agents', () => {
  const workflowsDir = () => join(root, 'proj', 'sess-1', 'subagents', 'workflows', RUN_ID)
  function launch(state: HookListenerState): void {
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID }
    })
  }
  function writeSidecar(agentId: string): void {
    mkdirSync(workflowsDir(), { recursive: true })
    writeFileSync(
      join(workflowsDir(), `agent-${agentId}.meta.json`),
      JSON.stringify({
        description: 'design-int64-a',
        workflowPhase: 'Build',
        model: 'sonnet',
        name: 'design',
        toolUseId: 'toolu_x',
        parentAgentId: 'p1'
      })
    )
  }

  it('links a workflow agent to its workflow, label, model, and phase', () => {
    const state = createHookListenerState()
    launch(state)
    writeSidecar('a1b2')
    expect(startChild(state, 'a1b2', 'general-purpose')?.subagents).toMatchObject([
      {
        id: 'a1b2',
        description: 'design-int64-a',
        model: 'sonnet',
        workflowId: 'toolu_w1',
        phaseIndex: 1
      }
    ])
  })

  it('links through the child tool re-probe when the sidecar lands after SubagentStart', () => {
    const state = createHookListenerState()
    launch(state)
    expect(startChild(state, 'a1b2', 'general-purpose')?.subagents?.[0].workflowId).toBeUndefined()
    writeSidecar('a1b2')
    const probed = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      agent_id: 'a1b2',
      agent_type: 'general-purpose',
      tool_name: 'Read',
      transcript_path: transcriptPath
    })
    expect(probed?.subagents?.[0]).toMatchObject({
      description: 'design-int64-a',
      workflowId: 'toolu_w1',
      phaseIndex: 1
    })
  })

  it('replaces a spawn-derived label once the run id and sidecar are known', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    spawnAgent(state, 'toolu_lead', {
      description: 'Lead spawn',
      subagent_type: 'general-purpose',
      model: 'opus'
    })
    const early = startChild(state, 'a1b2', 'general-purpose')
    expect(early?.subagents?.[0]).toMatchObject({ description: 'Lead spawn', model: 'opus' })
    expect(early?.subagents?.[0].workflowId).toBeUndefined()

    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID }
    })
    writeSidecar('a1b2')
    const probed = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      agent_id: 'a1b2',
      agent_type: 'general-purpose',
      tool_name: 'Read',
      transcript_path: transcriptPath
    })
    expect(probed?.subagents?.[0]).toMatchObject({
      description: 'design-int64-a',
      model: 'sonnet',
      workflowId: 'toolu_w1',
      phaseIndex: 1
    })
  })

  it('does not link without a recorded run id', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    writeSidecar('a1b2')
    expect(startChild(state, 'a1b2', 'general-purpose')?.subagents?.[0].workflowId).toBeUndefined()
  })
})

describe('workflow run agents and retention', () => {
  const runDir = () => join(root, 'proj', 'sess-1', 'subagents', 'workflows', RUN_ID)
  const T0 = 1_700_000_000_000
  function sidecar(agentId: string, body: Record<string, unknown>): void {
    mkdirSync(runDir(), { recursive: true })
    writeFileSync(join(runDir(), `agent-${agentId}.meta.json`), JSON.stringify(body))
  }
  function launch(state: HookListenerState): void {
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID, taskId: 'task_9' }
    })
  }
  const leadTool = (state: HookListenerState) =>
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_use_id: 'toolu_r',
      transcript_path: transcriptPath
    })

  it('lists the run agents on lead events and throttles to one scan per five seconds', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    sidecar('a1', { description: 'design-a', workflowPhase: 'Plan', finished: true })
    sidecar('a2', { description: 'design-b', workflowPhase: 'Build', model: 'sonnet' })
    expect(leadTool(state)?.workflows?.[0].agents).toEqual([
      { id: 'a1', label: 'design-a', phaseIndex: 0, state: 'done' },
      { id: 'a2', label: 'design-b', phaseIndex: 1, model: 'sonnet', state: 'running' }
    ])
    sidecar('a3', { description: 'design-c' })
    vi.setSystemTime(T0 + 1000)
    expect(leadTool(state)?.workflows?.[0].agents).toHaveLength(2)
    vi.setSystemTime(T0 + 5000)
    expect(leadTool(state)?.workflows?.[0].agents).toHaveLength(3)
  })

  it('rescans on a linked agent SubagentStart/SubagentStop and marks the stopped agent done', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    sidecar('a1', { description: 'design-a', workflowPhase: 'Build' })
    const started = startChild(state, 'a1', 'general-purpose')
    expect(started?.workflows?.[0].agents).toEqual([
      { id: 'a1', label: 'design-a', phaseIndex: 1, state: 'running' }
    ])
    vi.setSystemTime(T0 + 6000)
    const stopped = claudeEvent(state, PANE, {
      hook_event_name: 'SubagentStop',
      agent_id: 'a1',
      transcript_path: transcriptPath
    })
    expect(stopped?.workflows?.[0].agents).toEqual([
      { id: 'a1', label: 'design-a', phaseIndex: 1, state: 'done' }
    ])
  })

  it('does not scan for child events of unlinked agents', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    sidecar('late', { description: 'late' })
    const started = startChild(state, 'other', 'general-purpose')
    expect(started?.workflows?.[0].agents).toBeUndefined()
  })

  it('does not resurrect a pruned workflow that Claude still lists as completed', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    const completed = {
      background_tasks: [
        { id: 'task_9', type: 'workflow', status: 'completed', name: 'release-train' }
      ]
    }
    claudeEvent(state, PANE, { hook_event_name: 'Stop', ...completed })
    vi.setSystemTime(T0 + 15 * 60 * 1000 + 1)
    expect(leadTool(state)?.workflows).toBeUndefined()
    for (let i = 1; i <= 3; i++) {
      vi.setSystemTime(T0 + 16 * 60 * 1000 * i)
      expect(
        claudeEvent(state, PANE, { hook_event_name: 'Stop', ...completed })?.workflows
      ).toBeUndefined()
    }
    clearPaneCacheState(state, PANE)
    expect(state.claudeWorkflowTombstonesByPaneKey.size).toBe(0)
  })

  it('moves the tombstones with the pane and clears them on interrupt', () => {
    const state = createHookListenerState()
    state.claudeWorkflowTombstonesByPaneKey.set(PANE, new Set(['e1']))
    movePaneCacheState(state, PANE, OTHER_PANE)
    expect(state.claudeWorkflowTombstonesByPaneKey.has(OTHER_PANE)).toBe(true)
    markClaudeLeadTurnInterrupted(state, OTHER_PANE)
    expect(state.claudeWorkflowTombstonesByPaneKey.size).toBe(0)
  })

  it('marks a stopped agent done without waiting for a scan, even if never linked', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    sidecar('a1', { description: 'design-a' })
    sidecar('a9', { description: 'never linked' })
    startChild(state, 'a1', 'general-purpose')
    const stop = (agentId: string) =>
      claudeEvent(state, PANE, {
        hook_event_name: 'SubagentStop',
        agent_id: agentId,
        transcript_path: transcriptPath
      })
    startChild(state, 'a9', 'general-purpose')
    vi.setSystemTime(T0 + 100)
    expect(stop('a1')?.workflows?.[0].agents?.find((a) => a.id === 'a1')?.state).toBe('done')
    stop('a9')
    vi.setSystemTime(T0 + 6000)
    const scanned = leadTool(state)
    expect(scanned?.workflows?.[0].agents?.map((a) => [a.id, a.state])).toEqual([
      ['a1', 'done'],
      ['a9', 'done']
    ])
  })

  it('derives phases from the agents for a workflow launched without a script', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { name: 'engine-chair-seats' }
    })
    claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID }
    })
    sidecar('a1', { description: 'seat-a', workflowPhase: 'Design' })
    const scanned = leadTool(state)
    expect(scanned?.workflows?.[0].phases).toEqual([{ title: 'Design' }])
    expect(scanned?.workflows?.[0].agents).toEqual([
      { id: 'a1', label: 'seat-a', phaseIndex: 0, state: 'running' }
    ])
  })

  it('rescans once more after the workflow finishes and marks every agent done', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    sidecar('a1', { description: 'design-a' })
    leadTool(state)
    vi.setSystemTime(T0 + 1000)
    const done = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      transcript_path: transcriptPath,
      background_tasks: [
        { id: 'task_9', type: 'workflow', status: 'completed', name: 'release-train' }
      ]
    })
    expect(done?.workflows?.[0]).toMatchObject({
      state: 'done',
      agents: [{ id: 'a1', state: 'done' }]
    })
  })

  it('prunes workflows fifteen minutes after they finish, on the next lead event', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const state = createHookListenerState()
    launch(state)
    const finished = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [
        { id: 'task_9', type: 'workflow', status: 'completed', name: 'release-train' }
      ]
    })
    expect(finished?.workflows?.[0]).toMatchObject({ state: 'done', endedAt: T0 })
    vi.setSystemTime(T0 + 14 * 60 * 1000)
    expect(leadTool(state)?.workflows).toHaveLength(1)
    vi.setSystemTime(T0 + 15 * 60 * 1000 + 1)
    expect(leadTool(state)?.workflows).toBeUndefined()
    expect(state.claudeWorkflowsByPaneKey.has(PANE)).toBe(false)
  })
})

describe('restored subagent snapshots', () => {
  it('seeds model, workflow link, and phase back into the roster', () => {
    const state = createHookListenerState()
    seedClaudeSubagentRosterFromSnapshots(state, PANE, [
      {
        id: 'a1',
        state: 'working',
        startedAt: 5,
        agentType: 'general-purpose',
        description: 'design-int64-a',
        model: 'sonnet',
        workflowId: 'toolu_w1',
        phaseIndex: 1
      }
    ])
    const status = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_use_id: 'toolu_r'
    })
    expect(status?.subagents).toMatchObject([
      { id: 'a1', model: 'sonnet', workflowId: 'toolu_w1', phaseIndex: 1 }
    ])
  })
})

describe('Claude background commands', () => {
  it('lists running non-agent commands from the Stop inventory', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    const stopped = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [
        RUNNING_SHELL,
        { id: 'a1', type: 'subagent', status: 'running', description: 'agent' }
      ]
    })
    expect(stopped?.backgroundCommands).toEqual([
      {
        id: 'b8rs2wmxg',
        kind: 'shell',
        label: 'Sleep for 15 seconds',
        description: 'Sleep for 15 seconds',
        command: 'sleep 15',
        startedAt: expect.any(Number)
      }
    ])
  })

  it('keeps startedAt across turns, drops finished commands, and keeps the list on partial events', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    const first = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [RUNNING_SHELL]
    })
    const startedAt = first?.backgroundCommands?.[0].startedAt
    expect(startedAt).toEqual(expect.any(Number))

    const partial = claudeEvent(state, PANE, {
      hook_event_name: 'UserPromptSubmit',
      prompt: 'next'
    })
    expect(partial?.backgroundCommands?.[0].startedAt).toBe(startedAt)
    const second = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [RUNNING_SHELL, { ...RUNNING_SHELL, id: 'later', description: 'later one' }]
    })
    expect(second?.backgroundCommands?.map((c) => c.id)).toEqual(['b8rs2wmxg', 'later'])
    expect(second?.backgroundCommands?.[0].startedAt).toBe(startedAt)

    const done = claudeEvent(state, PANE, {
      hook_event_name: 'Stop',
      background_tasks: [{ ...RUNNING_SHELL, status: 'completed' }]
    })
    expect(done?.backgroundCommands).toBeUndefined()
  })

  it('ignores inventories attached to child events', () => {
    const state = createHookListenerState()
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    startChild(state, 'a1', 'x')
    const stopped = claudeEvent(state, PANE, {
      hook_event_name: 'SubagentStop',
      agent_id: 'a1',
      background_tasks: [RUNNING_SHELL]
    })
    expect(stopped?.backgroundCommands).toBeUndefined()
  })
})

describe('per-pane lifecycle of the new state', () => {
  function seed(state: HookListenerState, paneKey: string): void {
    claudeEvent(state, paneKey, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, paneKey, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { name: 'w' }
    })
    claudeEvent(state, paneKey, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_use_id: 'toolu_a1',
      tool_input: { description: 'd', subagent_type: 't' }
    })
    claudeEvent(state, paneKey, { hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] })
  }

  it('clears on pane teardown', () => {
    const state = createHookListenerState()
    seed(state, PANE)
    expect(state.claudeWorkflowsByPaneKey.size).toBe(1)
    expect(state.claudePendingSpawnsByPaneKey.size).toBe(1)
    expect(state.claudeBackgroundCommandsByPaneKey.size).toBe(1)
    clearPaneCacheState(state, PANE)
    expect(state.claudeWorkflowsByPaneKey.size).toBe(0)
    expect(state.claudePendingSpawnsByPaneKey.size).toBe(0)
    expect(state.claudeBackgroundCommandsByPaneKey.size).toBe(0)
  })

  it('moves with the pane key', () => {
    const state = createHookListenerState()
    seed(state, PANE)
    movePaneCacheState(state, PANE, OTHER_PANE)
    expect(state.claudeWorkflowsByPaneKey.has(OTHER_PANE)).toBe(true)
    expect(state.claudePendingSpawnsByPaneKey.has(OTHER_PANE)).toBe(true)
    expect(state.claudeBackgroundCommandsByPaneKey.has(OTHER_PANE)).toBe(true)
    expect(state.claudeWorkflowsByPaneKey.has(PANE)).toBe(false)
  })

  it('clears on a server-inferred interrupt', () => {
    const state = createHookListenerState()
    seed(state, PANE)
    markClaudeLeadTurnInterrupted(state, PANE)
    expect(state.claudeWorkflowsByPaneKey.size).toBe(0)
    expect(state.claudePendingSpawnsByPaneKey.size).toBe(0)
    expect(state.claudeBackgroundCommandsByPaneKey.size).toBe(0)
  })

  it('clears on a fresh SessionStart', () => {
    const state = createHookListenerState()
    seed(state, PANE)
    const boundary = claudeEvent(state, PANE, { hook_event_name: 'SessionStart', source: 'clear' })
    expect(boundary?.workflows).toBeUndefined()
    expect(boundary?.backgroundCommands).toBeUndefined()
    expect(state.claudeWorkflowsByPaneKey.size).toBe(0)
    expect(state.claudePendingSpawnsByPaneKey.size).toBe(0)
    expect(state.claudeBackgroundCommandsByPaneKey.size).toBe(0)
  })
})

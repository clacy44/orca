import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createHookListenerState,
  normalizeHookPayload,
  seedClaudeSubagentRosterFromSnapshots,
  type HookListenerState
} from './agent-hook-listener'
import { makePaneKey } from './stable-pane-id'

const PANE = makePaneKey('tab-a', '11111111-1111-4111-8111-111111111111')
const RUN_1 = 'wf_run000000001'
const RUN_2 = 'wf_run000000002'
const ENTRY_1 = 'w1aaaaaaa'
const ENTRY_2 = 'w2bbbbbbb'

let root: string
let transcriptPath: string
let sessionDir: string
let fakeNow: number

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-listener-workflow-restart-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  sessionDir = join(root, 'proj', 'sess-1')
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(transcriptPath, '')
  // Why: a clock ahead of the files keeps script ages strictly older than "now".
  fakeNow = Date.now() + 60_000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(fakeNow)
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

function claudeEvent(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'claude',
    { paneKey: PANE, payload: { transcript_path: transcriptPath, ...payload } },
    'production'
  )?.payload
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Writes both runs' scripts oldest first, plus one sidecar per run. */
function writeRuns(): void {
  mkdirSync(join(sessionDir, 'workflows', 'scripts'), { recursive: true })
  for (const [runId, agentId, description] of [
    [RUN_1, 'a1', 'seat-one'],
    [RUN_2, 'b1', 'seat-two']
  ]) {
    pause(20)
    writeFileSync(join(sessionDir, 'workflows', 'scripts', `engine-chair-seats-${runId}.js`), '')
    const runDir = join(sessionDir, 'subagents', 'workflows', runId)
    mkdirSync(runDir, { recursive: true })
    writeFileSync(
      join(runDir, `agent-${agentId}.meta.json`),
      JSON.stringify({ description, workflowPhase: 'Seats', model: 'sonnet' })
    )
  }
}

const inventory = [ENTRY_1, ENTRY_2].map((id) => ({
  id,
  type: 'workflow',
  status: 'running',
  description: 'Seats of the engine chair',
  name: 'engine-chair-seats'
}))

const lead = (state: HookListenerState) =>
  claudeEvent(state, { hook_event_name: 'Stop', background_tasks: inventory })

const childTool = (state: HookListenerState, agentId: string) =>
  claudeEvent(state, {
    hook_event_name: 'PreToolUse',
    agent_id: agentId,
    agent_type: 'general-purpose',
    tool_name: 'Read'
  })

describe('Claude workflows rebuilt from the inventory after a restart', () => {
  it('finds each run, its agents, and its real start from the lead inventory alone', () => {
    writeRuns()
    const state = createHookListenerState()
    const stopped = lead(state)
    expect(stopped?.workflows).toMatchObject([
      {
        id: ENTRY_1,
        name: 'engine-chair-seats',
        state: 'running',
        agents: [{ label: 'seat-one' }]
      },
      { id: ENTRY_2, name: 'engine-chair-seats', state: 'running', agents: [{ label: 'seat-two' }] }
    ])
    for (const workflow of stopped?.workflows ?? []) {
      expect(workflow.startedAt).toBeLessThan(fakeNow)
    }
    const tracked = state.claudeWorkflowsByPaneKey.get(PANE)
    expect(tracked?.map((w) => [w.runId, w.relinked])).toEqual([
      [RUN_1, true],
      [RUN_2, true]
    ])
  })

  it('links a child of a run to its workflow with the sidecar description', () => {
    writeRuns()
    const state = createHookListenerState()
    lead(state)
    const child = childTool(state, 'b1')
    expect(child?.subagents).toMatchObject([
      { id: 'b1', description: 'seat-two', model: 'sonnet', workflowId: ENTRY_2, phaseIndex: 0 }
    ])
  })

  it('relinks on child events alone when the scripts appear after the inventory fold', () => {
    const state = createHookListenerState()
    expect(lead(state)?.workflows).toMatchObject([{ id: ENTRY_1 }, { id: ENTRY_2 }])
    expect(state.claudeWorkflowsByPaneKey.get(PANE)?.[0].runId).toBeUndefined()

    writeRuns()
    vi.setSystemTime(fakeNow + 6000)
    const child = childTool(state, 'a1')
    expect(child?.subagents).toMatchObject([
      { id: 'a1', description: 'seat-one', workflowId: ENTRY_1 }
    ])
    expect(child?.workflows).toMatchObject([
      { id: ENTRY_1, agents: [{ id: 'a1', label: 'seat-one' }] },
      { id: ENTRY_2, agents: [{ id: 'b1', label: 'seat-two' }] }
    ])
  })

  it('relinks when a child subagent stop brings the inventory back', () => {
    const state = createHookListenerState()
    lead(state)
    writeRuns()
    vi.setSystemTime(fakeNow + 6000)
    const stopped = claudeEvent(state, {
      hook_event_name: 'SubagentStop',
      agent_id: 'unrelated',
      background_tasks: inventory
    })
    expect(stopped?.workflows).toMatchObject([
      { id: ENTRY_1, agents: [{ label: 'seat-one' }] },
      { id: ENTRY_2, agents: [{ label: 'seat-two' }] }
    ])
  })

  it('relinks and scans in the same event as a stop of a row with a stale workflow id', () => {
    const state = createHookListenerState()
    seedClaudeSubagentRosterFromSnapshots(state, PANE, [
      {
        id: 'a1',
        state: 'working',
        startedAt: 1,
        agentType: 'general-purpose',
        workflowId: 'toolu_gone'
      }
    ])
    claudeEvent(state, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      background_tasks: inventory
    })
    expect(state.claudeWorkflowsByPaneKey.get(PANE)?.[0].runId).toBeUndefined()
    writeRuns()
    vi.setSystemTime(fakeNow + 6000)
    const stopped = claudeEvent(state, { hook_event_name: 'SubagentStop', agent_id: 'a1' })
    expect(stopped?.workflows).toMatchObject([
      { id: ENTRY_1, agents: [{ id: 'a1', label: 'seat-one', state: 'done' }] },
      { id: ENTRY_2, agents: [{ id: 'b1', label: 'seat-two' }] }
    ])
  })

  it('does not rescan linked runs on child events while a workflow can never link', () => {
    writeRuns()
    const state = createHookListenerState()
    lead(state)
    claudeEvent(state, {
      hook_event_name: 'Stop',
      background_tasks: [
        ...inventory,
        { id: 'w3ccccccc', type: 'workflow', status: 'running', name: 'no-script-for-this' }
      ]
    })
    const tracked = state.claudeWorkflowsByPaneKey.get(PANE) ?? []
    const stamp = tracked[0].agentsScannedAt
    expect(tracked[2].runId).toBeUndefined()
    writeFileSync(
      join(sessionDir, 'subagents', 'workflows', RUN_1, 'agent-a2.meta.json'),
      JSON.stringify({ description: 'seat-late' })
    )
    vi.setSystemTime(fakeNow + 6000)
    childTool(state, 'a1')
    expect(tracked[0].agentsScannedAt).toBe(stamp)
    expect(tracked[0].agents).toHaveLength(1)
  })

  describe('with launch lines in the lead transcript and no script files', () => {
    function writeLaunchLines(): void {
      for (const [entryId, runId, agentId, description] of [
        [ENTRY_1, RUN_1, 'a1', 'seat-one'],
        [ENTRY_2, RUN_2, 'b1', 'seat-two']
      ]) {
        const runDir = join(sessionDir, 'subagents', 'workflows', runId)
        mkdirSync(runDir, { recursive: true })
        writeFileSync(
          join(runDir, `agent-${agentId}.meta.json`),
          JSON.stringify({ description, workflowPhase: 'Seats' })
        )
        appendFileSync(
          transcriptPath,
          `${JSON.stringify({
            type: 'user',
            timestamp: new Date(fakeNow - 600_000).toISOString(),
            toolUseResult: { taskId: entryId, runId }
          })}\n`
        )
      }
    }

    it('finds the runs, their agents, and their real start from the transcript alone', () => {
      writeLaunchLines()
      const state = createHookListenerState()
      const stopped = lead(state)
      expect(stopped?.workflows).toMatchObject([
        { id: ENTRY_1, agents: [{ label: 'seat-one' }], startedAt: fakeNow - 600_000 },
        { id: ENTRY_2, agents: [{ label: 'seat-two' }], startedAt: fakeNow - 600_000 }
      ])
      expect(state.claudeWorkflowsByPaneKey.get(PANE)?.map((w) => [w.runId, w.relinked])).toEqual([
        [RUN_1, undefined],
        [RUN_2, undefined]
      ])
    })

    it('links a child of a run on its own tool event', () => {
      writeLaunchLines()
      const state = createHookListenerState()
      lead(state)
      expect(childTool(state, 'b1')?.subagents).toMatchObject([
        { id: 'b1', description: 'seat-two', workflowId: ENTRY_2 }
      ])
    })
  })

  it('does not look again within five seconds', () => {
    const state = createHookListenerState()
    lead(state)
    writeRuns()
    vi.setSystemTime(fakeNow + 1000)
    expect(childTool(state, 'a1')?.workflows?.[0].agents).toBeUndefined()
    vi.setSystemTime(fakeNow + 5000)
    expect(childTool(state, 'a1')?.workflows?.[0].agents).toHaveLength(1)
  })

  it('adopts a persisted roster seed whose workflow no longer exists', () => {
    writeRuns()
    const state = createHookListenerState()
    seedClaudeSubagentRosterFromSnapshots(state, PANE, [
      {
        id: 'a1',
        state: 'working',
        startedAt: 1,
        agentType: 'general-purpose',
        workflowId: 'toolu_gone'
      }
    ])
    const working = claudeEvent(state, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      background_tasks: inventory
    })
    expect(working?.subagents).toMatchObject([
      { id: 'a1', description: 'seat-one', workflowId: ENTRY_1, state: 'working' }
    ])
  })
})

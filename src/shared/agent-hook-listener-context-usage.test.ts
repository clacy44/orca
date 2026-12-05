import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPaneCacheState,
  createHookListenerState,
  movePaneCacheState,
  normalizeHookPayload,
  type HookListenerState
} from './agent-hook-listener'
import { makePaneKey } from './stable-pane-id'

const RUN_ID = 'wf_abc123'
const PANE = makePaneKey('tab-a', '11111111-1111-4111-8111-111111111111')
const OTHER_PANE = makePaneKey('tab-b', '22222222-2222-4222-8222-222222222222')
const SCRIPT = `export const meta = {
  name: 'release-train',
  phases: [{ title: 'Plan' }, { title: 'Build' }]
}
export default async function run() {}`

let root: string
let transcriptPath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-listener-context-usage-'))
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  mkdirSync(join(root, 'proj', 'sess-1', 'subagents'), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function claudeEvent(state: HookListenerState, paneKey: string, payload: Record<string, unknown>) {
  return normalizeHookPayload(state, 'claude', { paneKey, payload }, 'production')?.payload
}

describe('Claude context size on the status payload', () => {
  it('rides the next hook-driven emission and stays absent until one is recorded', () => {
    const state = createHookListenerState()
    expect(
      claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })?.context
    ).toBeUndefined()
    state.claudeContextByPaneKey.set(PANE, { tokens: 312_000 })
    const next = claudeEvent(state, PANE, { hook_event_name: 'PreToolUse', tool_name: 'Read' })
    expect(next?.context).toEqual({ tokens: 312_000 })
    expect(
      claudeEvent(state, OTHER_PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })?.context
    ).toBeUndefined()
  })

  it('is cleared with the pane, moved with it, and reset by a fresh session', () => {
    const state = createHookListenerState()
    state.claudeContextByPaneKey.set(PANE, { tokens: 1 })
    movePaneCacheState(state, PANE, OTHER_PANE)
    expect(state.claudeContextByPaneKey.get(OTHER_PANE)).toEqual({ tokens: 1 })
    expect(state.claudeContextByPaneKey.has(PANE)).toBe(false)
    clearPaneCacheState(state, OTHER_PANE)
    expect(state.claudeContextByPaneKey.size).toBe(0)

    state.claudeContextByPaneKey.set(PANE, { tokens: 900_000 })
    const boundary = claudeEvent(state, PANE, { hook_event_name: 'SessionStart', source: 'clear' })
    expect(boundary?.context).toBeUndefined()
    expect(state.claudeContextByPaneKey.size).toBe(0)
  })
})

describe('Claude workflow run usage on the status payload', () => {
  it('rides the first emission after the background read, never the one that started it', async () => {
    const state = createHookListenerState()
    const runDir = join(root, 'proj', 'sess-1', 'subagents', 'workflows', RUN_ID)
    mkdirSync(runDir, { recursive: true })
    writeFileSync(
      join(runDir, 'agent-a1.jsonl'),
      `${JSON.stringify({
        type: 'assistant',
        message: {
          id: 'm1',
          model: 'claude-opus-4-8',
          usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 }
        }
      })}\n`
    )
    claudeEvent(state, PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_input: { script: SCRIPT }
    })
    const launched = claudeEvent(state, PANE, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: 'toolu_w1',
      tool_response: { runId: RUN_ID },
      transcript_path: transcriptPath
    })
    expect(launched?.workflows?.[0]).not.toHaveProperty('usage')

    await vi.waitFor(() =>
      expect(state.claudeWorkflowsByPaneKey.get(PANE)?.[0].usage).toEqual({ input: 100, output: 5 })
    )
    const later = claudeEvent(state, PANE, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      transcript_path: transcriptPath
    })
    expect(later?.workflows?.[0].usage).toEqual({ input: 100, output: 5 })
  })
})

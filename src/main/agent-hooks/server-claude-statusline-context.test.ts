// Why: the statusline POST is not a hook event; its context size must ride the next hook-driven status.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { makePaneKey } from '../../shared/stable-pane-id'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: vi.fn(() => ({ nth_repo_added: 2 }))
}))

const PANE = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
const OTHER_PANE = makePaneKey('tab-1', '22222222-2222-4222-8222-222222222222')

let server: AgentHookServer

beforeEach(async () => {
  _internals.resetCachesForTests()
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
})

async function postHook(payload: Record<string, unknown>, paneKey = PANE): Promise<void> {
  const env = server.buildPtyEnv()
  const response = await fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/hook/claude`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      env: 'production',
      payload
    })
  })
  expect(response.status).toBe(204)
}

async function postStatusLine(context: Record<string, unknown>, paneKey = PANE): Promise<void> {
  const env = server.buildPtyEnv()
  const response = await fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/statusline/claude`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
    },
    body: new URLSearchParams({
      paneKey,
      payload: JSON.stringify({ model: { id: 'claude-opus-4-8' }, context_window: context })
    }).toString()
  })
  expect(response.status).toBe(204)
}

const statusOf = (paneKey: string) =>
  server.getStatusSnapshot().find((row) => row.paneKey === paneKey)

describe('statusline context on the status payload', () => {
  it('rides the next hook emission, not the statusline post itself', async () => {
    await postHook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    expect(statusOf(PANE)?.context).toBeUndefined()

    await postStatusLine({ total_input_tokens: 312_000, context_window_size: 1_000_000 })
    expect(statusOf(PANE)?.context).toBeUndefined()

    await postHook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't1' })
    expect(statusOf(PANE)?.context).toEqual({ tokens: 312_000, windowSize: 1_000_000 })

    await postStatusLine({ total_input_tokens: 460_000 })
    await postHook({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 't1' })
    expect(statusOf(PANE)?.context).toEqual({ tokens: 460_000 })
  })

  it('stays absent for a pane that never posted a statusline', async () => {
    await postHook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    await postHook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' }, OTHER_PANE)
    await postStatusLine({ total_input_tokens: 5000 })
    await postHook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't1' })
    await postHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't2' },
      OTHER_PANE
    )

    expect(statusOf(PANE)?.context).toEqual({ tokens: 5000 })
    expect(statusOf(OTHER_PANE)).toBeDefined()
    expect(statusOf(OTHER_PANE)?.context).toBeUndefined()
  })

  it('ignores a statusline post for a pane with no status row', async () => {
    await postStatusLine({ total_input_tokens: 5000 })
    await postHook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    expect(statusOf(PANE)?.context).toBeUndefined()
  })
})

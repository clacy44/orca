import { describe, expect, it } from 'vitest'
import { createTestStore } from './store-test-helpers'

const PANE = 'tab-1:leaf-1'
const workflows = () => [
  {
    id: 'toolu_w',
    name: 'ship',
    phases: [{ title: 'Plan' }],
    state: 'running' as const,
    startedAt: 1
  }
]
const commands = () => [{ id: 'b1', kind: 'shell', label: 'sleep 15', startedAt: 2 }]

describe('agent status workflows and background commands', () => {
  it('stores both fields and reuses the previous references when unchanged', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, {
      state: 'working',
      prompt: 'ship it',
      agentType: 'claude',
      workflows: workflows(),
      backgroundCommands: commands()
    })
    const first = store.getState().agentStatusByPaneKey[PANE]
    expect(first?.workflows).toEqual(workflows())
    expect(first?.backgroundCommands).toEqual(commands())

    store.getState().setAgentStatus(PANE, {
      state: 'working',
      prompt: 'ship it',
      agentType: 'claude',
      workflows: workflows(),
      backgroundCommands: commands()
    })
    const second = store.getState().agentStatusByPaneKey[PANE]
    expect(second?.workflows).toBe(first?.workflows)
    expect(second?.backgroundCommands).toBe(first?.backgroundCommands)
  })

  it('replaces a field that changed and clears one that went away', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, {
      state: 'working',
      prompt: 'ship it',
      agentType: 'claude',
      workflows: workflows(),
      backgroundCommands: commands()
    })
    const first = store.getState().agentStatusByPaneKey[PANE]
    store.getState().setAgentStatus(PANE, {
      state: 'working',
      prompt: 'ship it',
      agentType: 'claude',
      workflows: [{ ...workflows()[0], state: 'done' as const, endedAt: 9 }]
    })
    const second = store.getState().agentStatusByPaneKey[PANE]
    expect(second?.workflows?.[0].state).toBe('done')
    expect(second?.workflows).not.toBe(first?.workflows)
    expect(second?.backgroundCommands).toBeUndefined()
  })
})

describe('agent status context size', () => {
  const claude = { state: 'working' as const, prompt: 'go', agentType: 'claude' as const }

  it('stores it and reuses the previous object while unchanged', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, { ...claude, context: { tokens: 312_000 } })
    const first = store.getState().agentStatusByPaneKey[PANE]
    expect(first?.context).toEqual({ tokens: 312_000 })

    store.getState().setAgentStatus(PANE, { ...claude, context: { tokens: 312_000 } })
    expect(store.getState().agentStatusByPaneKey[PANE]?.context).toBe(first?.context)

    store.getState().setAgentStatus(PANE, { ...claude, context: { tokens: 400_000 } })
    expect(store.getState().agentStatusByPaneKey[PANE]?.context).toEqual({ tokens: 400_000 })
  })

  it('keeps the last value across a payload that omits it, so the header does not flicker', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, { ...claude, context: { tokens: 312_000 } })
    store.getState().setAgentStatus(PANE, claude)
    expect(store.getState().agentStatusByPaneKey[PANE]?.context).toEqual({ tokens: 312_000 })
  })

  it('drops the old value at a session boundary', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, { ...claude, context: { tokens: 460_000 } })
    store
      .getState()
      .setAgentStatus(PANE, { state: 'done', prompt: '', agentType: 'claude', sessionBoundary: true })
    expect(store.getState().agentStatusByPaneKey[PANE]).not.toHaveProperty('context')
  })

  it('drops the old value when the provider session changes', () => {
    const store = createTestStore()
    const session = (id: string) => ({
      providerSession: { key: 'session_id' as const, id }
    })
    store
      .getState()
      .setAgentStatus(
        PANE,
        { ...claude, context: { tokens: 460_000 } },
        undefined,
        undefined,
        undefined,
        session('session-a')
      )
    store
      .getState()
      .setAgentStatus(PANE, claude, undefined, undefined, undefined, session('session-b'))
    expect(store.getState().agentStatusByPaneKey[PANE]).not.toHaveProperty('context')
  })

  it('stays absent when never reported', () => {
    const store = createTestStore()
    store.getState().setAgentStatus(PANE, claude)
    expect(store.getState().agentStatusByPaneKey[PANE]).not.toHaveProperty('context')
  })
})

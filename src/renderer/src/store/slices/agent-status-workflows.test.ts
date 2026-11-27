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

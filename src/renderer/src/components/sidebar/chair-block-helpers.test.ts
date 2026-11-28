import { describe, expect, it } from 'vitest'
import { helperTypeLine, type ChairHelperModel } from './chair-block-helpers'

function helper(overrides: Partial<ChairHelperModel>): ChairHelperModel {
  return {
    key: 'k',
    task: 'Prove the crate-address fix',
    agentType: 'fast-worker',
    model: '',
    age: '',
    state: 'running',
    dot: 'working',
    ...overrides
  }
}

describe('helperTypeLine', () => {
  it('returns the agent type under a descriptive title', () => {
    expect(helperTypeLine(helper({ agentType: 'fast-worker' }))).toBe('fast-worker')
  })

  it('hides an empty type', () => {
    expect(helperTypeLine(helper({ agentType: '' }))).toBeUndefined()
    expect(helperTypeLine(helper({ agentType: '  ' }))).toBeUndefined()
  })

  it('keeps a type named task when the title says something else', () => {
    expect(helperTypeLine(helper({ agentType: 'task' }))).toBe('task')
  })

  it('hides a type the title already shows, ignoring case and padding', () => {
    expect(
      helperTypeLine(helper({ task: 'general-purpose', agentType: 'general-purpose' }))
    ).toBeUndefined()
    expect(helperTypeLine(helper({ task: ' Task ', agentType: 'task' }))).toBeUndefined()
  })
})

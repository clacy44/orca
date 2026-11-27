// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearWorktreeAgentExpansionStateForTests,
  getWorktreeAgentExpansionCountForTests,
  MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS,
  useWorktreeAgentExpansionState
} from './worktree-card-agents-expansion-state'

beforeEach(() => {
  clearWorktreeAgentExpansionStateForTests()
})

afterEach(() => {
  cleanup()
})

describe('openKeys expansion state', () => {
  it('defaults every disclosure closed', () => {
    const { result } = renderHook(() => useWorktreeAgentExpansionState('wt-1'))
    expect(result.current.openKeys.size).toBe(0)
    expect(getWorktreeAgentExpansionCountForTests()).toBe(0)
  })

  it('toggles a key open and closed and survives a remount', () => {
    const first = renderHook(() => useWorktreeAgentExpansionState('wt-1'))
    act(() => first.result.current.toggleOpenKey('chair:tab-1:leaf-1'))
    act(() => first.result.current.toggleOpenKey('wf:tab-1:leaf-1:wf-1'))
    expect(first.result.current.openKeys.has('chair:tab-1:leaf-1')).toBe(true)
    first.unmount()

    const remounted = renderHook(() => useWorktreeAgentExpansionState('wt-1'))
    expect([...remounted.result.current.openKeys].sort()).toEqual([
      'chair:tab-1:leaf-1',
      'wf:tab-1:leaf-1:wf-1'
    ])

    act(() => remounted.result.current.toggleOpenKey('chair:tab-1:leaf-1'))
    expect(remounted.result.current.openKeys.has('chair:tab-1:leaf-1')).toBe(false)
  })

  it('keeps openKeys independent per worktree', () => {
    const a = renderHook(() => useWorktreeAgentExpansionState('wt-a'))
    act(() => a.result.current.toggleOpenKey('finished:tab-1:leaf-1'))
    const b = renderHook(() => useWorktreeAgentExpansionState('wt-b'))
    expect(b.result.current.openKeys.size).toBe(0)
  })

  it('counts an open key as non-default state and drops the entry once everything closes', () => {
    const { result } = renderHook(() => useWorktreeAgentExpansionState('wt-1'))
    act(() => result.current.toggleOpenKey('bg:tab-1:leaf-1'))
    expect(getWorktreeAgentExpansionCountForTests()).toBe(1)
    act(() => result.current.toggleOpenKey('bg:tab-1:leaf-1'))
    expect(getWorktreeAgentExpansionCountForTests()).toBe(0)
  })

  it('shares the bounded cache with the other disclosure state', () => {
    for (let i = 0; i < MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS + 5; i++) {
      const { result, unmount } = renderHook(() => useWorktreeAgentExpansionState(`wt-${i}`))
      act(() => result.current.toggleOpenKey('chair:k'))
      unmount()
    }
    expect(getWorktreeAgentExpansionCountForTests()).toBe(MAX_PERSISTED_WORKTREE_AGENT_EXPANSIONS)
  })
})

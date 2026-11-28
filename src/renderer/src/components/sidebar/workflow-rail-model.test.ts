import { describe, expect, it } from 'vitest'
import type { AgentWorkflowSnapshot } from '../../../../shared/agent-status-workflows'
import { buildWorkflowRail, type WorkflowRailAgent } from './workflow-rail-model'

function workflow(overrides: Partial<AgentWorkflowSnapshot> = {}): AgentWorkflowSnapshot {
  return {
    id: 'wf-1',
    name: 'payout-fix-review',
    phases: [{ title: 'Design' }],
    state: 'running',
    startedAt: 1,
    ...overrides
  }
}

function agents(count: number, state: WorkflowRailAgent['state'], phaseIndex?: number) {
  return Array.from({ length: count }, () => ({ state, phaseIndex }))
}

describe('buildWorkflowRail', () => {
  it('words a single phase as "<title> <done> of <total> done" with one tick per agent', () => {
    const rail = buildWorkflowRail(workflow(), [
      ...agents(1, 'done', 0),
      ...agents(3, 'running', 0)
    ])
    expect(rail.phaseText).toBe('Design 1 of 4 done')
    expect(rail.tone).toBe('muted')
    expect(rail.ticks.map((t) => t.state)).toEqual(['done', 'running', 'running', 'running'])
  })

  it('names the first phase with a running agent and gaps only before phases after the first', () => {
    const rail = buildWorkflowRail(
      workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }, { title: 'Verify' }] }),
      [
        ...agents(1, 'done', 0),
        ...agents(2, 'done', 1),
        ...agents(1, 'running', 1),
        ...agents(2, 'running', 2)
      ]
    )
    expect(rail.phaseText).toBe('Build 2 of 3 done, phase 2 of 3')
    expect(rail.ticks.map((t) => t.gapBefore)).toEqual([false, true, false, false, true, false])
  })

  it('shows the last phase when no agent is running', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }] }), [
      ...agents(1, 'done', 0),
      ...agents(2, 'done', 1)
    ])
    expect(rail.phaseText).toBe('Build 2 of 2 done, phase 2 of 2')
  })

  it('orders ticks by phase, not by input order, and trails agents with no phase', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'A' }, { title: 'B' }] }), [
      { state: 'running' },
      { state: 'running', phaseIndex: 1 },
      { state: 'done', phaseIndex: 0 }
    ])
    expect(rail.ticks).toEqual([
      { state: 'done', gapBefore: false },
      { state: 'running', gapBefore: true },
      { state: 'running', gapBefore: true }
    ])
  })

  it('reads "Starting" with no ticks while no agent exists yet', () => {
    const rail = buildWorkflowRail(
      workflow({ phases: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }),
      []
    )
    expect(rail.phaseText).toBe('Starting')
    expect(rail.ticks).toEqual([])
    expect(buildWorkflowRail(workflow({ phases: [] }), []).phaseText).toBe('Starting')
  })

  it('draws a failed run unfinished agents in the failed state with the danger tone', () => {
    const rail = buildWorkflowRail(workflow({ state: 'failed' }), [
      ...agents(3, 'done', 0),
      ...agents(1, 'running', 0)
    ])
    expect(rail.ticks.map((t) => t.state)).toEqual(['done', 'done', 'done', 'failed'])
    expect(rail.tone).toBe('danger')
  })

  it('puts an agent whose phase index is past the declared phases in the trailing group', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }] }), [
      { state: 'done', phaseIndex: 0 },
      { state: 'running', phaseIndex: 5 },
      { state: 'running' }
    ])
    expect(rail.ticks).toEqual([
      { state: 'done', gapBefore: false },
      { state: 'running', gapBefore: true },
      { state: 'running', gapBefore: false }
    ])
    expect(rail.phaseText).toBe('Agents 0 of 2 done')
  })

  it('names no phase when every agent is past the declared phases', () => {
    expect(buildWorkflowRail(workflow(), agents(1, 'running', 3)).phaseText).toBe(
      'Agents 0 of 1 done'
    )
  })

  it('falls back to "Phase <n>" for a declared phase whose title is blank', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'Plan' }, { title: '   ' }] }), [
      { state: 'done', phaseIndex: 0 },
      { state: 'running', phaseIndex: 1 }
    ])
    expect(rail.phaseText).toBe('Phase 2 0 of 1 done, phase 2 of 2')
    expect(
      buildWorkflowRail(workflow({ phases: [{ title: '' }] }), agents(2, 'running', 0)).phaseText
    ).toBe('Phase 1 0 of 2 done')
  })
})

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
  it('shows a single running phase as "<title> 0/4" with four running ticks', () => {
    const rail = buildWorkflowRail(workflow(), agents(4, 'working', 0))
    expect(rail.phaseText).toBe('Design 0/4')
    expect(rail.tone).toBe('muted')
    expect(rail.ticks).toEqual(
      Array.from({ length: 4 }, () => ({ state: 'running', gapBefore: false }))
    )
  })

  it('names the current phase and puts a gap only before the first tick of phases 2 and 3', () => {
    const rail = buildWorkflowRail(
      workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }, { title: 'Verify' }] }),
      [
        ...agents(1, 'idle', 0),
        ...agents(2, 'idle', 1),
        ...agents(1, 'working', 1),
        ...agents(2, 'working', 2)
      ]
    )
    expect(rail.phaseText).toBe('Build 2/3, phase 2 of 3')
    expect(rail.ticks.map((t) => t.gapBefore)).toEqual([false, true, false, false, true, false])
    expect(rail.ticks.map((t) => t.state)).toEqual([
      'done',
      'done',
      'done',
      'running',
      'running',
      'running'
    ])
  })

  it('orders ticks by phase, not by input order, and trails agents with no phase', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'A' }, { title: 'B' }] }), [
      { state: 'working' },
      { state: 'working', phaseIndex: 1 },
      { state: 'idle', phaseIndex: 0 }
    ])
    expect(rail.ticks).toEqual([
      { state: 'done', gapBefore: false },
      { state: 'running', gapBefore: true },
      { state: 'running', gapBefore: true }
    ])
  })

  it('treats blocked and waiting agents as running', () => {
    const rail = buildWorkflowRail(workflow(), [
      { state: 'blocked', phaseIndex: 0 },
      { state: 'waiting', phaseIndex: 0 }
    ])
    expect(rail.ticks.map((t) => t.state)).toEqual(['running', 'running'])
  })

  it('reports a failed workflow with its agent count in the danger tone', () => {
    const rail = buildWorkflowRail(workflow({ state: 'failed' }), [
      ...agents(3, 'idle', 0),
      ...agents(1, 'working', 0)
    ])
    expect(rail.phaseText).toBe('Failed, 4 agents')
    expect(rail.tone).toBe('danger')
    expect(rail.ticks.map((t) => t.state)).toEqual(['done', 'done', 'done', 'failed'])
  })

  it('reports a bare failure when no agent is linked', () => {
    expect(buildWorkflowRail(workflow({ state: 'failed' }), []).phaseText).toBe('Failed')
  })

  it('reports a done workflow with its agent count in the success tone', () => {
    const rail = buildWorkflowRail(workflow({ state: 'done' }), agents(5, 'idle', 0))
    expect(rail.phaseText).toBe('Done, 5 agents')
    expect(rail.tone).toBe('success')
    expect(buildWorkflowRail(workflow({ state: 'done' }), agents(1, 'idle', 0)).phaseText).toBe(
      'Done, 1 agent'
    )
  })

  it('shows the phase count and no ticks when no agent is linked yet', () => {
    const rail = buildWorkflowRail(
      workflow({ phases: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }),
      []
    )
    expect(rail.phaseText).toBe('3 phases')
    expect(rail.ticks).toEqual([])
  })

  it('says Starting when the workflow has no phases and no agents', () => {
    const rail = buildWorkflowRail(workflow({ phases: [] }), [])
    expect(rail.phaseText).toBe('Starting')
    expect(rail.ticks).toEqual([])
  })

  it('puts an agent whose phase index is past the declared phases in the trailing group', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'Plan' }, { title: 'Build' }] }), [
      { state: 'idle', phaseIndex: 0 },
      { state: 'working', phaseIndex: 5 },
      { state: 'working' }
    ])
    expect(rail.ticks).toEqual([
      { state: 'done', gapBefore: false },
      { state: 'running', gapBefore: true },
      { state: 'running', gapBefore: false }
    ])
    expect(rail.phaseText).toBe('Agents 0/2')
  })

  it('falls back to "Phase <n>" for a declared phase whose title is blank', () => {
    const rail = buildWorkflowRail(workflow({ phases: [{ title: 'Plan' }, { title: '   ' }] }), [
      { state: 'idle', phaseIndex: 0 },
      { state: 'working', phaseIndex: 1 }
    ])
    expect(rail.phaseText).toBe('Phase 2 0/1, phase 2 of 2')
    expect(
      buildWorkflowRail(workflow({ phases: [{ title: '' }] }), agents(2, 'working', 0)).phaseText
    ).toBe('Phase 1 0/2')
  })

  it('names no phase when every linked agent is past the declared phases', () => {
    const rail = buildWorkflowRail(workflow(), agents(1, 'working', 3))
    expect(rail.phaseText).toBe('Agents 0/1')
  })
})

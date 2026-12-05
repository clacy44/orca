import { describe, expect, it } from 'vitest'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import type { AgentStatusEntry, AgentSubagentSnapshot } from '../../../../shared/agent-status-types'
import type {
  AgentBackgroundCommandSnapshot,
  AgentWorkflowSnapshot
} from '../../../../shared/agent-status-workflows'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import { buildChairBlockModel } from './chair-block-model'

const NOW = 10_000_000
const MIN = 60_000

const tab: TerminalTab = {
  id: 'tab-1',
  ptyId: null,
  worktreeId: 'wt-1',
  title: 'Terminal 1',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

function makeChair(
  entryOverrides: Partial<AgentStatusEntry> = {},
  rowOverrides: Partial<DashboardAgentRow> = {}
): DashboardAgentRow {
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: 'Fix the payout bug',
    updatedAt: NOW,
    stateStartedAt: NOW - 12 * MIN,
    agentType: 'claude',
    paneKey: 'tab-1:leaf-1',
    stateHistory: [],
    ...entryOverrides
  }
  return {
    paneKey: 'tab-1:leaf-1',
    entry,
    tab,
    agentType: 'claude',
    state: entry.state,
    startedAt: NOW - 12 * MIN,
    rowSource: 'live',
    ...rowOverrides
  }
}

function snapshot(
  id: string,
  overrides: Partial<AgentSubagentSnapshot> = {}
): AgentSubagentSnapshot {
  return { id, state: 'working', startedAt: NOW - 5 * MIN, ...overrides }
}

/** The row buildSubagentChildRows derives for a snapshot. */
function subagentRow(s: AgentSubagentSnapshot): DashboardAgentRow {
  const paneKey = `tab-1:leaf-1\u0000subagent:${s.id}`
  return {
    paneKey,
    entry: {
      state: s.state === 'idle' ? 'done' : s.state,
      prompt: s.description ?? s.agentType ?? '',
      updatedAt: NOW,
      stateStartedAt: s.startedAt,
      agentType: s.agentType,
      model: s.model,
      paneKey,
      stateHistory: [],
      orchestration: {
        taskId: `subagent:${s.id}`,
        dispatchId: `subagent:${s.id}`,
        displayName: s.description,
        parentPaneKey: 'tab-1:leaf-1'
      }
    },
    tab,
    agentType: s.agentType ?? 'unknown',
    rowSource: 'subagent',
    state: s.state,
    activationPaneKey: 'tab-1:leaf-1',
    startedAt: s.startedAt
  }
}

function workflow(
  id: string,
  overrides: Partial<AgentWorkflowSnapshot> = {}
): AgentWorkflowSnapshot {
  return {
    id,
    name: `workflow-${id}`,
    phases: [{ title: 'Design' }],
    state: 'running',
    startedAt: NOW - 3 * MIN,
    ...overrides
  }
}

function build(
  entryOverrides: Partial<AgentStatusEntry>,
  subagents: AgentSubagentSnapshot[] = [],
  extraChildren: DashboardAgentRow[] = [],
  chairRow: Partial<DashboardAgentRow> = {}
) {
  const chair = makeChair({ subagents, ...entryOverrides }, chairRow)
  return buildChairBlockModel({
    chair,
    children: [...subagents.map(subagentRow), ...extraChildren],
    conversationName: null,
    now: NOW
  })
}

describe('buildChairBlockModel summary', () => {
  it('words every part, comma-joined, with no middle dots', () => {
    const subagents = [
      ...Array.from({ length: 3 }, (_, i) => snapshot(`run-${i}`)),
      ...Array.from({ length: 6 }, (_, i) => snapshot(`fin-${i}`, { state: 'idle' }))
    ]
    const background: AgentBackgroundCommandSnapshot[] = [
      { id: 'b1', label: 'gradle test', kind: 'shell', startedAt: NOW - 3 * MIN }
    ]
    const model = build(
      {
        workflows: ['a', 'b', 'c', 'd', 'e'].map((id) => workflow(id)),
        backgroundCommands: background
      },
      subagents
    )
    expect(model.summary).toBe(
      '5 workflows running, 3 helpers running, 6 finished, 1 background command'
    )
    expect(model.summary).not.toContain('·')
  })

  it('uses singular forms', () => {
    const model = build(
      {
        workflows: [workflow('a')],
        backgroundCommands: [{ id: 'b1', label: 'x', kind: 'shell', startedAt: NOW }]
      },
      [snapshot('r1'), snapshot('f1', { state: 'idle' })]
    )
    expect(model.summary).toBe(
      '1 workflow running, 1 helper running, 1 finished, 1 background command'
    )
  })

  it('omits zero parts and is empty when there is nothing', () => {
    expect(build({}, [snapshot('r1'), snapshot('r2')]).summary).toBe('2 helpers running')
    expect(
      build({ backgroundCommands: [{ id: 'b', label: 'x', kind: 'shell', startedAt: NOW }] }, [
        snapshot('f1', { state: 'idle' })
      ]).summary
    ).toBe('1 finished, 1 background command')
    expect(build({}).summary).toBe('')
  })
})

describe('buildChairBlockModel children', () => {
  it('puts workflow-linked subagents under their workflow, not in helpers', () => {
    const model = build(
      { workflows: [workflow('wf-1', { phases: [{ title: 'Design' }, { title: 'Build' }] })] },
      [
        snapshot('a1', {
          workflowId: 'wf-1',
          phaseIndex: 0,
          description: 'design-a',
          model: 'Opus'
        }),
        snapshot('a2', { workflowId: 'wf-1', phaseIndex: 1, state: 'idle' }),
        snapshot('loose', { description: 'Loose helper' }),
        snapshot('stale-link', { workflowId: 'wf-gone', description: 'Orphan' })
      ]
    )
    expect(model.workflowGroups).toHaveLength(1)
    const [run] = model.workflowGroups[0].runs
    // No run-folder agents yet, so the roster-linked children draw the rail.
    expect(run.label).toBe('design-a')
    expect(run.rail.ticks.map((t) => t.state)).toEqual(['running', 'done'])
    expect(run.rail.phaseText).toBe('Design 0 of 1 done, phase 1 of 2')
    expect(model.running.map((h) => h.task)).toEqual(['Loose helper', 'Orphan'])
    expect(model.finished).toEqual([])
    expect(model.summary).toBe('1 workflow running, 2 helpers running')
  })

  it('splits unlinked helpers into running and finished by state, oldest first', () => {
    const model = build({}, [
      snapshot('late', { description: 'Late', startedAt: NOW - 1 * MIN }),
      snapshot('early', { description: 'Early', startedAt: NOW - 9 * MIN }),
      snapshot('blocked', { state: 'blocked', description: 'Blocked', startedAt: NOW - 4 * MIN }),
      snapshot('done', { state: 'idle', description: 'Done', agentType: 'reasoner' })
    ])
    expect(model.running.map((h) => h.task)).toEqual(['Early', 'Blocked', 'Late'])
    expect(model.running.map((h) => h.age)).toEqual(['9m', '4m', '1m'])
    expect(model.running.map((h) => h.dot)).toEqual(['working', 'blocked', 'working'])
    expect(model.finished.map((h) => h.task)).toEqual(['Done'])
    expect(model.finished[0].agentType).toBe('reasoner')
  })

  it('falls back from description to the name inside an a<name>-<hex> id to the agent type', () => {
    const model = build({}, [
      snapshot('adesign-int64-a-0123abcd', { agentType: 'deep-reasoner' }),
      snapshot('deadbeef', { agentType: 'fast-worker' }),
      snapshot('arev-9f8e7d6c', { description: '  Review it  ', agentType: 'reasoner' })
    ])
    expect(model.running.map((h) => h.task).sort()).toEqual(
      ['design-int64-a', 'fast-worker', 'Review it'].sort()
    )
  })

  it('returns non-subagent children as nested rows and never counts them as helpers', () => {
    const nested = makeChair({ paneKey: 'tab-2:leaf-2' }, { paneKey: 'tab-2:leaf-2' })
    const model = build({}, [snapshot('r1')], [nested])
    expect(model.nested).toEqual([nested])
    expect(model.summary).toBe('1 helper running, 1 agent')
  })

  it('counts spawned agent panes in the summary, between helpers and finished', () => {
    const nested = makeChair({ paneKey: 'tab-2:leaf-2' }, { paneKey: 'tab-2:leaf-2' })
    expect(build({}, [], [nested]).summary).toBe('1 agent')
    const two = [nested, makeChair({ paneKey: 'tab-3:leaf-3' }, { paneKey: 'tab-3:leaf-3' })]
    expect(build({}, [snapshot('r1'), snapshot('f1', { state: 'idle' })], two).summary).toBe(
      '1 helper running, 2 agents, 1 finished'
    )
  })

  it('leads the summary with the rows that need the user', () => {
    const waiting = makeChair(
      { state: 'waiting', paneKey: 'tab-2:leaf-2' },
      { paneKey: 'tab-2:leaf-2' }
    )
    expect(build({}, [], [waiting]).summary).toBe('1 needs you, 1 agent')
    const blockedHelper = snapshot('b1', { state: 'blocked' })
    const waitingHelper = snapshot('w1', { state: 'waiting' })
    expect(build({}, [blockedHelper, waitingHelper, snapshot('ok')]).summary).toBe(
      '2 need you, 3 helpers running'
    )
  })

  it('counts a waiting agent inside a workflow and one below a nested pane', () => {
    const grandchild = makeChair(
      { state: 'blocked', paneKey: 'tab-3:leaf-3' },
      { paneKey: 'tab-3:leaf-3' }
    )
    const nested = makeChair({ paneKey: 'tab-2:leaf-2' }, { paneKey: 'tab-2:leaf-2' })
    const chair = makeChair({
      workflows: [workflow('wf-1')],
      subagents: [snapshot('a1', { state: 'waiting', workflowId: 'wf-1', phaseIndex: 0 })]
    })
    const model = buildChairBlockModel({
      chair,
      children: [
        ...[snapshot('a1', { state: 'waiting', workflowId: 'wf-1' })].map(subagentRow),
        nested
      ],
      conversationName: null,
      now: NOW,
      childrenByParentPaneKey: new Map([[nested.paneKey, [grandchild]]])
    })
    expect(model.summary).toBe('2 need you, 1 workflow running, 1 agent')
    expect(model.workflowGroups[0].runs[0].needsYou).toBe(true)
    expect(model.workflowGroups[0].runs[0].rail.ticks.map((t) => t.state)).toEqual(['running'])
  })

  it('stops counting attention at a cycle', () => {
    const a = makeChair({ state: 'waiting' }, { paneKey: 'tab-2:leaf-2' })
    const model = buildChairBlockModel({
      chair: makeChair(),
      children: [a],
      conversationName: null,
      now: NOW,
      childrenByParentPaneKey: new Map([[a.paneKey, [a]]])
    })
    expect(model.summary).toBe('1 needs you, 1 agent')
  })

  it('never counts the chair itself when a nested pane loops back to it', () => {
    const chair = makeChair({ state: 'waiting' })
    const nested = makeChair({ paneKey: 'tab-2:leaf-2' }, { paneKey: 'tab-2:leaf-2' })
    const model = buildChairBlockModel({
      chair,
      children: [nested],
      conversationName: null,
      now: NOW,
      childrenByParentPaneKey: new Map([[nested.paneKey, [chair]]])
    })
    expect(model.summary).toBe('1 agent')
    expect(model.summaryAttention).toBe('')
  })

  it('exposes the attention part of the summary separately', () => {
    const model = build({}, [snapshot('b1', { state: 'blocked' }), snapshot('ok')])
    expect(model.summary).toBe('1 needs you, 2 helpers running')
    expect(model.summaryAttention).toBe('1 needs you')
    expect(build({}, [snapshot('ok')]).summaryAttention).toBe('')
  })

  it('lets only retained chairs be dismissed', () => {
    expect(build({}, [], [], { rowSource: 'retained' }).canDismiss).toBe(true)
    expect(build({}, [], [], { rowSource: 'live' }).canDismiss).toBe(false)
  })
})

describe('buildChairBlockModel now line', () => {
  it('describes a working chair by its tool', () => {
    const model = build({ toolName: 'Bash', toolInput: 'grep -rn foo' })
    expect(model.now).toEqual({ text: 'Running Bash: grep -rn foo', tone: 'muted' })
    expect(model.dot).toBe('working')
  })

  it('falls back to the last assistant message while working without a tool', () => {
    expect(build({ lastAssistantMessage: 'Replaying the fix' }).now.text).toBe('Replaying the fix')
  })

  it('does not repeat the title on the now line when the prompt is the title', () => {
    const chair = makeChair()
    const withoutName = buildChairBlockModel({
      chair,
      children: [],
      conversationName: null,
      now: NOW
    })
    expect(withoutName.name).toBe('Fix the payout bug')
    expect(withoutName.now.text).toBe('Working')
    const withName = buildChairBlockModel({
      chair,
      children: [],
      conversationName: 'payload',
      now: NOW
    })
    expect(withName.name).toBe('payload')
    expect(withName.now.text).toBe('Fix the payout bug')
  })

  it('flags a chair waiting on the user with the attention tone', () => {
    const model = build({ state: 'blocked', toolName: 'Bash', toolInput: 'rm -rf build' })
    expect(model.now).toEqual({ text: 'Needs you: allow Bash: rm -rf build', tone: 'attention' })
    expect(build({ state: 'waiting' }).now).toEqual({
      text: 'Needs you: a reply',
      tone: 'attention'
    })
  })

  it('reports an interrupted turn', () => {
    expect(build({ state: 'done', interrupted: true }).now.text).toBe('Interrupted by user')
  })

  it('reports a finished chair by its last message or by its helper count', () => {
    expect(build({ state: 'done', lastAssistantMessage: 'All shipped' }).now.text).toBe(
      'All shipped'
    )
    const helpers = Array.from({ length: 13 }, (_, i) => snapshot(`f${i}`, { state: 'idle' }))
    expect(build({ state: 'done' }, helpers).now.text).toBe('Finished: 13 helpers, no open work')
    expect(build({ state: 'done' }).now.text).toBe('Finished')
  })

  it('does not claim "no open work" while helpers are still running', () => {
    const model = build({ state: 'done' }, [snapshot('r1')])
    expect(model.now.text).toBe('Finished its turn, 1 still running')
  })
})

describe('buildChairBlockModel workflow groups', () => {
  const seat = (label: string, state: 'running' | 'done', phaseIndex?: number) => ({
    id: label,
    label,
    state,
    ...(phaseIndex === undefined ? {} : { phaseIndex })
  })
  const seatsRun = (id: string, overrides: Partial<AgentWorkflowSnapshot> = {}) =>
    workflow(id, {
      name: 'engine-chair-seats',
      description: 'Seats of the engine chair, one after the other',
      phases: [{ title: 'Seats' }],
      ...overrides
    })

  it('groups runs by name with a running and done count, omitting zero parts', () => {
    const model = build({
      workflows: [
        seatsRun('r1'),
        seatsRun('r2'),
        seatsRun('d1', { state: 'done', endedAt: NOW - 3 * MIN }),
        workflow('other', { name: 'other-flow' })
      ]
    })
    expect(model.workflowGroups.map((g) => g.name)).toEqual(['engine-chair-seats', 'other-flow'])
    expect(model.workflowGroups[0].countText).toBe('2 running, 1 done')
    expect(model.workflowGroups[0].runs.map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(model.workflowGroups[1].countText).toBe('1 running')
    expect(model.summary).toBe('3 workflows running, 1 workflow finished')
  })

  it('counts only done runs as done and failed runs separately', () => {
    const model = build({
      workflows: [
        seatsRun('d1', { state: 'done', endedAt: NOW - MIN }),
        seatsRun('f1', { state: 'failed', endedAt: NOW - 2 * MIN })
      ]
    })
    expect(model.workflowGroups[0].countText).toBe('1 done, 1 failed')
    expect(model.summary).toBe('2 workflows finished')
  })

  it('ends the summary with finished runs, with and without running work', () => {
    const finished = (id: string) => seatsRun(id, { state: 'done', endedAt: NOW - MIN })
    expect(build({ workflows: [finished('a')] }).summary).toBe('1 workflow finished')
    expect(build({ workflows: [finished('a'), finished('b'), finished('c')] }).summary).toBe(
      '3 workflows finished'
    )
    const model = build(
      {
        workflows: [seatsRun('r1'), finished('a'), finished('b')],
        backgroundCommands: [{ id: 'b1', label: 'x', kind: 'shell', startedAt: NOW }]
      },
      [snapshot('h1')]
    )
    expect(model.summary).toBe(
      '1 workflow running, 1 helper running, 1 background command, 2 workflows finished'
    )
  })

  it('counts runs with a waiting linked child on the group', () => {
    const model = build({ workflows: [seatsRun('r1'), seatsRun('r2')] }, [
      snapshot('w1', { state: 'waiting', workflowId: 'r1', phaseIndex: 0 })
    ])
    expect(model.workflowGroups[0].needsYou).toBe(1)
    expect(build({ workflows: [seatsRun('r1')] }).workflowGroups[0].needsYou).toBe(0)
  })

  it('omits finished runs older than 15 minutes, and a group with nothing left', () => {
    const old = (id: string, name = 'engine-chair-seats') =>
      seatsRun(id, { name, state: 'done', endedAt: NOW - 20 * MIN })
    const fresh = seatsRun('fresh', { state: 'done', endedAt: NOW - 14 * MIN })
    const model = build({
      workflows: [old('old'), fresh, old('gone', 'stale-flow')]
    })
    expect(model.workflowGroups.map((g) => g.name)).toEqual(['engine-chair-seats'])
    expect(model.workflowGroups[0].finished.map((r) => r.id)).toEqual(['fresh'])
    expect(model.workflowGroups[0].finishedLabel).toBe('1 finished in the last 15 minutes')
    expect(model.summary).toBe('1 workflow finished')
    expect(build({ workflows: [old('only')] }).summary).toBe('')
  })

  it('falls back to roster children when the run directory lists no agents yet', () => {
    const model = build({ workflows: [seatsRun('r1', { agents: [] })] }, [
      snapshot('a1', { workflowId: 'r1', phaseIndex: 0, description: 'roster-seat' })
    ])
    expect(model.workflowGroups[0].runs[0].label).toBe('roster-seat')
    expect(model.workflowGroups[0].runs[0].rail.ticks).toHaveLength(1)
  })

  it('ignores blank agent labels when labelling a run', () => {
    const labelOf = (agents: ReturnType<typeof seat>[], taskDescription?: string) =>
      build({ workflows: [seatsRun('r1', { agents, taskDescription })] }).workflowGroups[0].runs[0]
        .label
    expect(labelOf([seat('  ', 'running'), seat('real', 'running')])).toBe('real')
    expect(labelOf([seat('a', 'done'), seat('', 'done')])).toBe('a')
    expect(labelOf([seat('', 'running')], 'Per-run title')).toBe('Per-run title')
  })

  it('orders groups by earliest start then name, whatever the snapshot order', () => {
    const named = (id: string, name: string, startedAt: number) => workflow(id, { name, startedAt })
    const a = named('1', 'beta', NOW - 5 * MIN)
    const b = named('2', 'alpha', NOW - 5 * MIN)
    const c = named('3', 'zeta', NOW - 9 * MIN)
    const names = (workflows: AgentWorkflowSnapshot[]) =>
      build({ workflows }).workflowGroups.map((g) => g.name)
    expect(names([a, b, c])).toEqual(['zeta', 'alpha', 'beta'])
    expect(names([c, b, a])).toEqual(['zeta', 'alpha', 'beta'])
  })

  it('never exposes a workflow description', () => {
    const model = build({ workflows: [seatsRun('r1', { taskDescription: 'Per-run title' })] })
    expect(JSON.stringify(model)).not.toContain('Seats of the engine chair')
    expect(model.workflowGroups[0]).not.toHaveProperty('description')
  })

  it('labels a run by its running agents, then the latest agent, then the task title', () => {
    const labelOf = (workflowOverrides: Partial<AgentWorkflowSnapshot>) =>
      build({ workflows: [seatsRun('r1', workflowOverrides)] }).workflowGroups[0].runs[0].label

    expect(
      labelOf({ agents: [seat('a', 'done'), seat('b', 'running'), seat('c', 'running')] })
    ).toBe('b, c')
    expect(
      labelOf({ agents: [seat('a', 'running'), seat('b', 'running'), seat('c', 'running')] })
    ).toBe('a, b +1')
    expect(labelOf({ agents: [seat('a', 'done'), seat('z-last', 'done')] })).toBe('z-last')
    expect(labelOf({ agents: [], taskDescription: 'Per-run title' })).toBe('Per-run title')
    expect(labelOf({})).toBe('Running')
    expect(labelOf({ startedAt: NOW - 59_000 })).toBe('Starting')
    expect(labelOf({ startedAt: NOW - MIN })).toBe('Running')
  })

  it('draws progress from the run agents grouped by phase', () => {
    const run = build({
      workflows: [
        seatsRun('r1', {
          phases: [{ title: 'Plan' }, { title: 'Build' }],
          agents: [seat('p', 'done', 0), seat('b1', 'done', 1), seat('b2', 'running', 1)]
        })
      ]
    }).workflowGroups[0].runs[0]
    expect(run.rail.phaseText).toBe('Build 1 of 2 done, phase 2 of 2')
    expect(run.rail.ticks.map((t) => [t.state, t.gapBefore])).toEqual([
      ['done', false],
      ['done', true],
      ['running', false]
    ])
    expect(build({ workflows: [seatsRun('r2')] }).workflowGroups[0].runs[0].rail.phaseText).toBe('')
  })

  it('folds finished runs, most recent first, with failure and age', () => {
    const model = build({
      workflows: [
        seatsRun('d1', { state: 'done', endedAt: NOW - 12 * MIN, agents: [seat('docs', 'done')] }),
        seatsRun('d2', { state: 'done', endedAt: NOW - 3 * MIN, agents: [seat('census', 'done')] }),
        seatsRun('f1', {
          state: 'failed',
          endedAt: NOW - 7 * MIN,
          agents: [seat('proof', 'running')]
        }),
        seatsRun('run')
      ]
    })
    const group = model.workflowGroups[0]
    expect(group.finishedLabel).toBe('3 finished in the last 15 minutes')
    expect(group.finished.map((r) => [r.label, r.age, r.failed])).toEqual([
      ['census', '3m', false],
      ['proof', '7m', true],
      ['docs', '12m', false]
    ])
  })

  it('labels a finished run with no agents by its outcome, never by the workflow description', () => {
    const model = build({
      workflows: [
        seatsRun('d1', { state: 'done', startedAt: NOW - 4 * MIN, endedAt: NOW - 2 * MIN }),
        seatsRun('f1', { state: 'failed', startedAt: NOW - 5 * MIN, endedAt: NOW - 2 * MIN }),
        seatsRun('d2', {
          state: 'done',
          startedAt: NOW - 6 * MIN,
          endedAt: NOW - 3 * MIN,
          taskDescription: 'Per-run title'
        })
      ]
    })
    expect(model.workflowGroups[0].finished.map((r) => r.label)).toEqual([
      'Finished',
      'Failed',
      'Per-run title'
    ])
    expect(JSON.stringify(model)).not.toContain('Seats of the engine chair')
  })

  it('reports workflows running by run in the summary beside helpers', () => {
    const waiting = snapshot('w1', { state: 'waiting', workflowId: 'r1', phaseIndex: 0 })
    const model = build(
      {
        workflows: ['r1', 'r2', 'r3', 'r4'].map((id) => seatsRun(id))
      },
      [waiting, snapshot('h1'), snapshot('h2')]
    )
    expect(model.summary).toBe('1 needs you, 4 workflows running, 2 helpers running')
    expect(model.workflowGroups[0].runs.find((r) => r.id === 'r1')?.needsYou).toBe(true)
  })

  it('describes background commands with readable titles, newest first', () => {
    const model = build({
      backgroundCommands: [
        {
          id: 'old',
          label: 'seat-runner',
          kind: 'shell',
          startedAt: NOW - 30 * MIN,
          command: 'cd /work/runs/ecosystem-review && bash seat-runner.sh'
        },
        {
          id: 'new',
          label: 'Run the farm',
          kind: 'shell',
          startedAt: NOW - 2 * MIN,
          description: 'Run the farm',
          command: 'bash /work/farm.sh'
        },
        { id: 'bare', label: 'tail logs', kind: 'monitor', startedAt: NOW - 10 * MIN }
      ]
    })
    expect(model.background.map((b) => b.key)).toEqual(['new', 'bare', 'old'])
    const [fresh, bare, old] = model.background
    expect(fresh).toMatchObject({
      title: 'Run the farm',
      full: 'bash /work/farm.sh',
      age: '2m'
    })
    expect(bare).toMatchObject({ title: 'monitor', full: 'tail logs' })
    expect(bare.context).toBeUndefined()
    expect(old.title).toBe('seat-runner.sh')
    expect(old.context).toBeTruthy()
    expect(old.full).toBe('cd /work/runs/ecosystem-review && bash seat-runner.sh')
  })
})

describe('buildChairBlockModel context size', () => {
  it('has no context when the pane reports none', () => {
    const model = build({})
    expect(model).not.toHaveProperty('context')
  })

  it('words the absolute count compactly, with no denominator', () => {
    expect(build({ context: { tokens: 312_345, windowSize: 1_000_000 } }).context).toEqual({
      text: 'ctx 312k',
      warn: false
    })
    expect(build({ context: { tokens: 842 } }).context?.text).toBe('ctx 842')
    expect(build({ context: { tokens: 1_200_000 } }).context?.text).toBe('ctx 1.2M')
    expect(
      JSON.stringify(build({ context: { tokens: 5000, windowSize: 1_000_000 } }))
    ).not.toContain('1000000')
  })

  it('warns at 450k and above, not below', () => {
    expect(build({ context: { tokens: 449_999 } }).context?.warn).toBe(false)
    expect(build({ context: { tokens: 450_000 } }).context?.warn).toBe(true)
    expect(build({ context: { tokens: 900_000 } }).context?.warn).toBe(true)
  })
})

describe('buildChairBlockModel run tokens', () => {
  const run = (id: string, overrides: Partial<AgentWorkflowSnapshot> = {}) =>
    workflow(id, { name: 'seats', ...overrides })

  it('totals input and output on a running run', () => {
    const model = build({
      workflows: [run('r1', { usage: { input: 4_000_000, output: 200_000 } })]
    })
    expect(model.workflowGroups[0].runs[0].tokens).toBe('4.2M tok')
  })

  it('totals a finished run too', () => {
    const model = build({
      workflows: [
        run('d1', {
          state: 'done',
          endedAt: NOW - MIN,
          usage: { input: 312_000, output: 1000 }
        })
      ]
    })
    expect(model.workflowGroups[0].finished[0].tokens).toBe('313k tok')
  })

  it('shows nothing while usage is absent or zero, and never a dollar figure', () => {
    const model = build({
      workflows: [run('r1'), run('r2', { usage: { input: 0, output: 0 } })]
    })
    for (const r of model.workflowGroups[0].runs) {
      expect(r).not.toHaveProperty('tokens')
    }
    const priced = build({ workflows: [run('r3', { usage: { input: 9_000_000, output: 1 } })] })
    expect(JSON.stringify(priced)).not.toContain('$')
  })
})

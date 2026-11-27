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
    expect(model.summary).toBe('5 workflows, 3 helpers running, 6 finished, 1 background command')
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
    expect(model.summary).toBe('1 workflow, 1 helper running, 1 finished, 1 background command')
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
    expect(model.workflows).toHaveLength(1)
    expect(model.workflows[0].agents.map((a) => a.task)).toEqual(['design-a', 'Helper'])
    expect(model.workflows[0].agents[0].model).toBe('Opus')
    expect(model.workflows[0].rail.ticks).toHaveLength(2)
    expect(model.running.map((h) => h.task)).toEqual(['Loose helper', 'Orphan'])
    expect(model.finished).toEqual([])
    expect(model.summary).toBe('1 workflow, 2 helpers running')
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

  it('orders running workflows before finished ones, then by start time', () => {
    const model = build({
      workflows: [
        workflow('done-early', { state: 'done', startedAt: 1, endedAt: 2 }),
        workflow('run-late', { startedAt: NOW - 1 * MIN }),
        workflow('run-early', { startedAt: NOW - 8 * MIN })
      ]
    })
    expect(model.workflows.map((w) => w.id)).toEqual(['run-early', 'run-late', 'done-early'])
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
    expect(model.summary).toBe('2 need you, 1 workflow, 1 agent')
    expect(model.workflows[0].agents[0].dot).toBe('waiting')
    expect(model.workflows[0].rail.ticks.map((t) => t.state)).toEqual(['running'])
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

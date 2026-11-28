import { describe, expect, it } from 'vitest'
import {
  addClaudeWorkflowTombstones,
  CLAUDE_FINISHED_WORKFLOW_TTL_MS,
  CLAUDE_WORKFLOW_TOMBSTONES_MAX,
  foldClaudeBackgroundTasksIntoWorkflows,
  pruneFinishedClaudeWorkflows,
  parseWorkflowScriptMeta,
  recordClaudeWorkflowToolEvent,
  type TrackedClaudeWorkflow
} from './claude-workflow-tracker'
import { AGENT_STATUS_MAX_WORKFLOWS, type AgentWorkflowSnapshot } from './agent-status-workflows'

const SCRIPT = `// release workflow
export const meta = {
  name: 'release-train', // inline comment
  /* block */ description: \`Ship the release\`,
  "phases": [{ title: 'Plan' }, { title: "Build", note: 3 }, { title: 'Ship', },],
  flags: [true, false, null, -1.5e2],
}

export default async function run(ctx) {
  await ctx.agent('x')
}
`

describe('parseWorkflowScriptMeta', () => {
  it('extracts name, description, and phase titles', () => {
    expect(parseWorkflowScriptMeta(SCRIPT)).toEqual({
      name: 'release-train',
      description: 'Ship the release',
      phases: [{ title: 'Plan' }, { title: 'Build' }, { title: 'Ship' }]
    })
  })

  it('accepts backticks inside quoted strings but still rejects ${ in backtick strings', () => {
    expect(
      parseWorkflowScriptMeta(
        'export const meta = { description: \'run `npm test` first\', name: "a`b" }'
      )
    ).toEqual({ description: 'run `npm test` first', name: 'a`b', phases: [] })
    expect(parseWorkflowScriptMeta('export const meta = { name: `a ${x} b` }')).toBeNull()
    expect(parseWorkflowScriptMeta('export const meta = { name: `multi\nline` }')).toEqual({
      name: 'multi\nline',
      phases: []
    })
  })

  it('handles escapes and a partial meta', () => {
    expect(parseWorkflowScriptMeta("export const meta = { name: 'a\\'b\\n\\u0041' }")).toEqual({
      name: "a'b\nA",
      phases: []
    })
  })

  it('returns null when there is no meta export', () => {
    expect(parseWorkflowScriptMeta('const meta = { name: "x" }')).toBeNull()
    expect(parseWorkflowScriptMeta('')).toBeNull()
  })

  it('returns null for hostile or unsupported scripts without throwing', () => {
    const hostile = [
      'export const meta = { name: `a${process.exit()}` }',
      'export const meta = { name: `a${}` }',
      'export const meta = { name: foo() }',
      'export const meta = { name: String(1) }',
      'export const meta = { ...other }',
      'export const meta = { name: a + b }',
      'export const meta = { name: (() => 1)() }',
      'export const meta = { name: x }',
      'export const meta = { [computed]: 1 }',
      'export const meta = { name: "unterminated',
      'export const meta = { name: /* open',
      'export const meta = { name: "a" ',
      "export const meta = { name: 'a\\u00zz' }",
      `export const meta = { name: "${'x'.repeat(1024 * 1024)}" }`,
      `export const meta = { phases: [${'['.repeat(50)}${']'.repeat(50)}] }`,
      `export const meta = { phases: [${Array.from({ length: 3000 }, () => '1').join(',')}] }`
    ]
    for (const script of hostile) {
      expect(parseWorkflowScriptMeta(script)).toBeNull()
    }
  })

  it('does not pollute prototypes through __proto__ keys', () => {
    parseWorkflowScriptMeta('export const meta = { "__proto__": { polluted: true }, name: "x" }')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('only reads the first 16 KB', () => {
    const padded = `${' '.repeat(17 * 1024)}export const meta = { name: 'late' }`
    expect(parseWorkflowScriptMeta(padded)).toBeNull()
  })
})

const record = (
  workflows: TrackedClaudeWorkflow[],
  payload: Record<string, unknown>,
  now: number
): void => recordClaudeWorkflowToolEvent(workflows, payload.hook_event_name, payload, now)

const event = (name: string, toolUseId: string, toolInput?: Record<string, unknown>) => ({
  hook_event_name: name,
  tool_name: 'Workflow',
  tool_use_id: toolUseId,
  ...(toolInput ? { tool_input: toolInput } : {})
})

describe('recordClaudeWorkflowToolEvent', () => {
  it('records the script shape with its meta', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    record(workflows, event('PreToolUse', 'w1', { script: SCRIPT }), 10)
    expect(workflows).toEqual([
      {
        id: 'w1',
        name: 'release-train',
        description: 'Ship the release',
        phases: [{ title: 'Plan' }, { title: 'Build' }, { title: 'Ship' }],
        state: 'running',
        startedAt: 10
      }
    ])
  })

  it('falls back to the scriptPath basename, the name input, then a generic label', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    record(
      workflows,
      event('PreToolUse', 'w1', { scriptPath: '/repo/.claude/workflows/ship.js' }),
      1
    )
    record(workflows, event('PreToolUse', 'w2', { name: 'by-name' }), 2)
    record(workflows, event('PreToolUse', 'w3', {}), 3)
    record(workflows, event('PreToolUse', 'w4', { script: 'not a workflow' }), 4)
    expect(workflows.map((w) => [w.id, w.name, w.phases])).toEqual([
      ['w1', 'ship.js', []],
      ['w2', 'by-name', []],
      ['w3', 'Workflow', []],
      ['w4', 'Workflow', []]
    ])
  })

  it('keeps a workflow running on PostToolUse and fails it on PostToolUseFailure', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    record(workflows, event('PreToolUse', 'w2', { name: 'b' }), 2)
    record(workflows, event('PostToolUse', 'w1'), 5)
    record(workflows, event('PostToolUseFailure', 'w2'), 6)
    expect(workflows).toMatchObject([
      { id: 'w1', state: 'running' },
      { id: 'w2', state: 'failed', endedAt: 6 }
    ])
    expect(workflows[0]).not.toHaveProperty('endedAt')
    record(workflows, event('PostToolUse', 'w2'), 9)
    expect(workflows[1]).toMatchObject({ state: 'failed', endedAt: 6 })
  })

  it('records the run id and task id from the launch PostToolUse without finishing', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    record(
      workflows,
      {
        ...event('PostToolUse', 'w1'),
        tool_response: { runId: 'wf_abc-123def', taskId: 'task_9' }
      },
      2
    )
    expect(workflows[0]).toMatchObject({
      state: 'running',
      runId: 'wf_abc-123def',
      taskId: 'task_9'
    })

    record(workflows, event('PreToolUse', 'w2', { name: 'b' }), 3)
    record(
      workflows,
      {
        ...event('PostToolUse', 'w2'),
        tool_response: 'Started workflow wf_zz99yy88 {"task_id": "bg-7"} done'
      },
      4
    )
    expect(workflows[1]).toMatchObject({ state: 'running', runId: 'wf_zz99yy88', taskId: 'bg-7' })

    record(workflows, event('PreToolUse', 'w3', { name: 'c' }), 5)
    record(
      workflows,
      {
        ...event('PostToolUse', 'w3'),
        tool_response: { text: '{"taskId": "t3", "run": "wf_q1w2e3r4"}' }
      },
      6
    )
    expect(workflows[2]).toMatchObject({ runId: 'wf_q1w2e3r4', taskId: 't3' })
  })

  it('takes a launch run id back from a workflow that only inferred it', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    const inferred = workflows[0]
    Object.assign(inferred, {
      launched: true,
      runId: 'wf_abc123def',
      relinked: true,
      relinkCheckedAt: 3,
      agents: [{ id: 'a1', label: 'x', state: 'running' }],
      agentsScannedAt: 3,
      agentsFinalScanned: true,
      seenAgentIds: new Set(['a1']),
      phases: [{ title: 'Derived' }],
      phasesDerived: true
    })
    record(workflows, event('PreToolUse', 'w2', { name: 'a' }), 4)
    record(
      workflows,
      { ...event('PostToolUse', 'w2'), tool_response: { runId: 'wf_abc123def' } },
      5
    )
    expect(workflows[1]).toMatchObject({ id: 'w2', runId: 'wf_abc123def' })
    expect(workflows[0]).toMatchObject({ id: 'w1', phases: [] })
    for (const key of [
      'runId',
      'relinked',
      'agents',
      'agentsScannedAt',
      'agentsFinalScanned',
      'seenAgentIds',
      'relinkCheckedAt',
      'phasesDerived'
    ]) {
      expect(workflows[0]).not.toHaveProperty(key)
    }
  })

  it('replaces a workflow own inferred run with the one a launch response names', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    Object.assign(workflows[0], {
      runId: 'wf_old000001',
      relinked: true,
      relinkCheckedAt: 3,
      agents: [{ id: 'a1', label: 'x', state: 'running' }],
      agentsScannedAt: 3,
      phases: [{ title: 'Derived' }],
      phasesDerived: true
    })
    record(
      workflows,
      { ...event('PostToolUse', 'w1'), tool_response: { runId: 'wf_new000002' } },
      5
    )
    expect(workflows[0]).toMatchObject({ runId: 'wf_new000002', phases: [], launched: true })
    for (const key of [
      'relinked',
      'agents',
      'agentsScannedAt',
      'phasesDerived',
      'relinkCheckedAt'
    ]) {
      expect(workflows[0]).not.toHaveProperty(key)
    }
  })

  it('keeps the scanned agents when the launch response names the run it already holds', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    Object.assign(workflows[0], {
      runId: 'wf_same00001',
      relinked: true,
      agents: [{ id: 'a1', label: 'x', state: 'running' }]
    })
    record(
      workflows,
      { ...event('PostToolUse', 'w1'), tool_response: { runId: 'wf_same00001' } },
      5
    )
    expect(workflows[0]).toMatchObject({ runId: 'wf_same00001', agents: [{ id: 'a1' }] })
    expect(workflows[0]).not.toHaveProperty('relinked')
  })

  it('keeps declared phases and a run id that came from a real launch', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    record(workflows, event('PreToolUse', 'w2', { name: 'a' }), 2)
    Object.assign(workflows[0], { runId: 'wf_abc123def', phases: [{ title: 'Declared' }] })
    record(
      workflows,
      { ...event('PostToolUse', 'w2'), tool_response: { runId: 'wf_abc123def' } },
      3
    )
    expect(workflows[0]).toMatchObject({ runId: 'wf_abc123def', phases: [{ title: 'Declared' }] })
    Object.assign(workflows[0], { relinked: true })
    record(
      workflows,
      { ...event('PostToolUse', 'w2'), tool_response: { runId: 'wf_abc123def' } },
      4
    )
    expect(workflows[0]).toMatchObject({ phases: [{ title: 'Declared' }] })
    expect(workflows[0]).not.toHaveProperty('runId')
  })

  it('ignores malformed or oversized tool responses', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    for (const tool_response of [
      undefined,
      null,
      42,
      { runId: 'wf_', taskId: { nested: 1 } },
      { pad: 'x'.repeat(9000), runId: 'wf_late-run-id' }
    ]) {
      record(workflows, { ...event('PostToolUse', 'w1'), tool_response }, 2)
    }
    expect(workflows[0].runId).toBeUndefined()
    expect(workflows[0].taskId).toBeUndefined()
    expect(workflows[0].state).toBe('running')
  })

  it('ignores other tools, unknown finishes, and a repeated start', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    record(workflows, { ...event('PreToolUse', 'x'), tool_name: 'Bash' }, 1)
    record(workflows, event('PostToolUse', 'never-started'), 2)
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 3)
    record(workflows, event('PreToolUse', 'w1', { name: 'again' }), 4)
    expect(workflows).toHaveLength(1)
    expect(workflows[0]).toMatchObject({ name: 'a', startedAt: 3 })
  })

  it('past the cap drops the oldest finished workflow first', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    for (let i = 0; i < AGENT_STATUS_MAX_WORKFLOWS; i++) {
      record(workflows, event('PreToolUse', `w${i}`, { name: `n${i}` }), i)
    }
    record(workflows, event('PostToolUseFailure', 'w3'), 50)
    record(workflows, event('PreToolUse', 'new', { name: 'new' }), 60)
    expect(workflows).toHaveLength(AGENT_STATUS_MAX_WORKFLOWS)
    expect(workflows.map((w) => w.id)).not.toContain('w3')
    expect(workflows.map((w) => w.id)).toContain('w0')
    expect(workflows.at(-1)?.id).toBe('new')
  })

  it('past the cap with nothing finished drops the oldest running workflow', () => {
    const workflows: AgentWorkflowSnapshot[] = []
    for (let i = 0; i < AGENT_STATUS_MAX_WORKFLOWS + 1; i++) {
      record(workflows, event('PreToolUse', `w${i}`, { name: `n${i}` }), i)
    }
    expect(workflows).toHaveLength(AGENT_STATUS_MAX_WORKFLOWS)
    expect(workflows[0].id).toBe('w1')
  })
})

describe('foldClaudeBackgroundTasksIntoWorkflows', () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    id: 'task_9',
    type: 'workflow',
    status: 'running',
    description: 'Release train',
    name: 'ship',
    ...over
  })
  const launched = (): TrackedClaudeWorkflow[] => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'ship' }), 1)
    record(workflows, { ...event('PostToolUse', 'w1'), tool_response: { taskId: 'task_9' } }, 2)
    return workflows
  }
  const fold = (workflows: TrackedClaudeWorkflow[], tasks: unknown, now = 10, lead = true) =>
    foldClaudeBackgroundTasksIntoWorkflows(workflows, tasks, now, { authoritativeAbsence: lead })

  it('matches by task id and follows the entry status', () => {
    const workflows = launched()
    fold(workflows, [entry()])
    expect(workflows[0]).toMatchObject({ id: 'w1', state: 'running', entryId: 'task_9' })
    fold(workflows, [entry({ status: 'pending' })])
    expect(workflows[0].state).toBe('running')
    fold(workflows, [entry({ status: 'completed' })], 20)
    expect(workflows[0]).toMatchObject({ state: 'done', endedAt: 20 })
    expect(workflows).toHaveLength(1)
  })

  it('maps failed and killed to failed', () => {
    for (const status of ['failed', 'killed']) {
      const workflows = launched()
      fold(workflows, [entry({ status })], 20)
      expect(workflows[0]).toMatchObject({ state: 'failed', endedAt: 20 })
    }
  })

  it('falls back to the first unmatched running workflow with the same name', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'ship' }), 1)
    record(workflows, event('PreToolUse', 'w2', { name: 'ship' }), 2)
    record(workflows, event('PostToolUse', 'w1'), 3)
    record(workflows, event('PostToolUse', 'w2'), 4)
    fold(workflows, [entry({ id: 'e1' })])
    fold(workflows, [entry({ id: 'e1' }), entry({ id: 'e2' })])
    expect(workflows.map((w) => [w.id, w.entryId])).toEqual([
      ['w1', 'e1'],
      ['w2', 'e2']
    ])
  })

  it('adds a workflow for an unmatched entry', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    fold(workflows, [entry({ id: 'e5', name: undefined, status: 'completed' })], 30)
    expect(workflows).toEqual([
      {
        id: 'e5',
        name: 'Workflow',
        description: 'Release train',
        phases: [],
        state: 'done',
        startedAt: 30,
        endedAt: 30,
        entryId: 'e5'
      }
    ])
    fold(workflows, [entry({ id: 'e5', status: 'completed' })], 40)
    expect(workflows).toHaveLength(1)
  })

  it('marks a matched running workflow done when it leaves a present inventory', () => {
    const workflows = launched()
    fold(workflows, [entry()])
    fold(workflows, [{ id: 's1', type: 'shell', status: 'running', command: 'x' }], 50)
    expect(workflows[0]).toMatchObject({ state: 'done', endedAt: 50 })
  })

  it('keeps workflows running when the inventory is absent, malformed, or non-authoritative', () => {
    const workflows = launched()
    fold(workflows, [entry()])
    fold(workflows, undefined)
    fold(workflows, 'junk')
    fold(workflows, [null])
    expect(workflows[0].state).toBe('running')
    fold(workflows, [], 60, false)
    expect(workflows[0].state).toBe('running')
  })

  it('fails a ghost workflow that never launched when a complete lead inventory omits it', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'ghost' }), 1)
    fold(workflows, [], 40, false)
    expect(workflows[0].state).toBe('running')
    fold(workflows, [null], 40)
    expect(workflows[0].state).toBe('running')
    fold(workflows, [], 40)
    expect(workflows[0]).toMatchObject({ state: 'failed', endedAt: 40 })
  })

  it('keeps a launched but unmatched workflow running when the inventory omits it', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'ship' }), 1)
    record(workflows, event('PostToolUse', 'w1'), 2)
    expect(workflows[0].launched).toBe(true)
    fold(workflows, [])
    expect(workflows[0].state).toBe('running')
  })

  it('never finishes a workflow that was not matched to an entry', () => {
    const workflows = launched()
    fold(workflows, [])
    expect(workflows[0].state).toBe('running')
  })

  it('ignores non-workflow and malformed entries', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    fold(workflows, [entry({ type: 'shell' }), entry({ id: 7 }), null, 'x', entry({ type: 7 })])
    expect(workflows).toEqual([])
  })
})

describe('workflow task descriptions', () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    id: 'task_9',
    type: 'workflow',
    status: 'running',
    name: 'ship',
    ...over
  })
  const launched = (script?: string): TrackedClaudeWorkflow[] => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', script ? { script } : { name: 'ship' }), 1)
    record(workflows, { ...event('PostToolUse', 'w1'), tool_response: { taskId: 'task_9' } }, 2)
    return workflows
  }

  it('keeps a per-run title that differs from the script description', () => {
    const workflows = launched(
      "export const meta = { name: 'ship', description: 'Ship the release' }"
    )
    foldClaudeBackgroundTasksIntoWorkflows(workflows, [entry({ description: 'Run 7: hotfix' })], 10)
    expect(workflows[0].taskDescription).toBe('Run 7: hotfix')
    foldClaudeBackgroundTasksIntoWorkflows(
      workflows,
      [entry({ description: ' Ship the release ' })],
      11
    )
    expect(workflows[0]).not.toHaveProperty('taskDescription')
  })

  it('keeps the entry description when the script carried none', () => {
    const workflows = launched()
    foldClaudeBackgroundTasksIntoWorkflows(workflows, [entry({ description: 'Run 3' })], 10)
    expect(workflows[0].taskDescription).toBe('Run 3')
    foldClaudeBackgroundTasksIntoWorkflows(workflows, [entry({ description: undefined })], 11)
    expect(workflows[0]).not.toHaveProperty('taskDescription')
  })
})

describe('pruneFinishedClaudeWorkflows', () => {
  const finished = (id: string, state: 'done' | 'failed', endedAt: number | undefined) =>
    ({
      id,
      name: id,
      phases: [],
      state,
      startedAt: 0,
      endedAt,
      entryId: `e-${id}`
    }) as TrackedClaudeWorkflow

  it('removes done and failed workflows older than the retention window', () => {
    const now = 10_000_000
    const workflows: TrackedClaudeWorkflow[] = [
      finished('old-done', 'done', now - CLAUDE_FINISHED_WORKFLOW_TTL_MS - 1),
      finished('old-failed', 'failed', now - CLAUDE_FINISHED_WORKFLOW_TTL_MS - 1),
      finished('edge', 'done', now - CLAUDE_FINISHED_WORKFLOW_TTL_MS),
      finished('recent', 'done', now - 1000),
      { id: 'running', name: 'r', phases: [], state: 'running', startedAt: 0 }
    ]
    expect(pruneFinishedClaudeWorkflows(workflows, now).sort()).toEqual([
      'e-old-done',
      'e-old-failed'
    ])
    expect(workflows.map((w) => w.id)).toEqual(['edge', 'recent', 'running'])
    expect(pruneFinishedClaudeWorkflows(workflows, now)).toEqual([])
  })

  it('starts the clock for a finished workflow that has no endedAt', () => {
    const workflows = [finished('x', 'done', undefined)]
    expect(pruneFinishedClaudeWorkflows(workflows, 100)).toEqual([])
    expect(workflows[0].endedAt).toBe(100)
    pruneFinishedClaudeWorkflows(workflows, 100 + CLAUDE_FINISHED_WORKFLOW_TTL_MS + 1)
    expect(workflows).toEqual([])
  })

  it('sets endedAt when a workflow turns done or failed', () => {
    const workflows: TrackedClaudeWorkflow[] = []
    record(workflows, event('PreToolUse', 'w1', { name: 'a' }), 1)
    record(workflows, event('PreToolUse', 'w2', { name: 'b' }), 1)
    record(workflows, event('PostToolUseFailure', 'w2'), 7)
    foldClaudeBackgroundTasksIntoWorkflows(
      workflows,
      [{ id: 'e1', type: 'workflow', name: 'a', status: 'completed' }],
      9
    )
    expect(workflows.map((w) => [w.state, w.endedAt])).toEqual([
      ['done', 9],
      ['failed', 7]
    ])
  })
})

describe('pruned workflow tombstones', () => {
  it('returns task ids as well as entry ids of pruned workflows', () => {
    const workflows = [
      {
        id: 'w',
        name: 'w',
        phases: [],
        state: 'done',
        startedAt: 0,
        endedAt: 0,
        taskId: 't1',
        entryId: 'e1'
      },
      { id: 'x', name: 'x', phases: [], state: 'failed', startedAt: 0, endedAt: 0 }
    ] as TrackedClaudeWorkflow[]
    expect(pruneFinishedClaudeWorkflows(workflows, CLAUDE_FINISHED_WORKFLOW_TTL_MS + 1)).toEqual([
      't1',
      'e1'
    ])
  })

  it('keeps at most the newest tombstones', () => {
    const tombstones = new Set<string>()
    const ids = Array.from({ length: CLAUDE_WORKFLOW_TOMBSTONES_MAX + 3 }, (_, i) => `e${i}`)
    addClaudeWorkflowTombstones(tombstones, ids)
    expect(tombstones.size).toBe(CLAUDE_WORKFLOW_TOMBSTONES_MAX)
    expect(tombstones.has('e0')).toBe(false)
    expect(tombstones.has('e34')).toBe(true)
  })

  it('does not re-add an unmatched entry whose id is tombstoned', () => {
    const entry = { id: 'e1', type: 'workflow', status: 'completed', name: 'ship' }
    const workflows: TrackedClaudeWorkflow[] = []
    foldClaudeBackgroundTasksIntoWorkflows(workflows, [entry], 5, { tombstones: new Set(['e1']) })
    expect(workflows).toEqual([])
    foldClaudeBackgroundTasksIntoWorkflows(workflows, [entry], 6, { tombstones: new Set(['x']) })
    expect(workflows).toHaveLength(1)
  })
})

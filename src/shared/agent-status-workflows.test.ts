import { describe, expect, it } from 'vitest'
import {
  AGENT_STATUS_MAX_BACKGROUND_COMMANDS,
  AGENT_STATUS_MAX_WORKFLOW_AGENTS,
  AGENT_STATUS_MAX_WORKFLOWS,
  AGENT_STATUS_MAX_WORKFLOW_PHASES,
  agentBackgroundCommandsEqual,
  agentWorkflowsEqual,
  normalizeBackgroundCommandsField,
  normalizeWorkflowsField,
  type AgentWorkflowSnapshot
} from './agent-status-workflows'

const workflow = (overrides: Partial<AgentWorkflowSnapshot> = {}): AgentWorkflowSnapshot => ({
  id: 'toolu_1',
  name: 'Release train',
  description: 'Ship it',
  phases: [{ title: 'Plan' }, { title: 'Build' }],
  state: 'running',
  startedAt: 100,
  ...overrides
})

describe('normalizeWorkflowsField', () => {
  it('returns undefined for non-arrays and empty arrays', () => {
    expect(normalizeWorkflowsField(undefined)).toBeUndefined()
    expect(normalizeWorkflowsField('x')).toBeUndefined()
    expect(normalizeWorkflowsField([])).toBeUndefined()
  })

  it('keeps a well-formed workflow', () => {
    expect(normalizeWorkflowsField([workflow({ endedAt: 200, state: 'done' })])).toEqual([
      workflow({ endedAt: 200, state: 'done' })
    ])
  })

  it('caps workflows, phases, and string lengths and folds to a single line', () => {
    const many = Array.from({ length: AGENT_STATUS_MAX_WORKFLOWS + 3 }, (_, i) =>
      workflow({ id: `toolu_${i}` })
    )
    expect(normalizeWorkflowsField(many)).toHaveLength(AGENT_STATUS_MAX_WORKFLOWS)

    const phases = Array.from({ length: AGENT_STATUS_MAX_WORKFLOW_PHASES + 5 }, (_, i) => ({
      title: `phase ${i}`
    }))
    const long = normalizeWorkflowsField([
      workflow({ name: `n${'x'.repeat(200)}`, phases: [{ title: 'a'.repeat(200) }, ...phases] })
    ])
    expect(long?.[0].phases).toHaveLength(AGENT_STATUS_MAX_WORKFLOW_PHASES)
    expect(long?.[0].phases[0].title).toHaveLength(60)
    expect(long?.[0].name).toHaveLength(80)

    const multiline = normalizeWorkflowsField([workflow({ name: 'a\nb', description: 'c\r\nd' })])
    expect(multiline?.[0].name).toBe('a b')
    expect(multiline?.[0].description).toBe('c d')
  })

  it('drops malformed entries', () => {
    const result = normalizeWorkflowsField([
      null,
      'x',
      { ...workflow(), id: '' },
      { ...workflow(), id: 5 },
      { ...workflow(), name: '   ' },
      { ...workflow(), state: 'paused' },
      { ...workflow(), phases: 'nope' },
      workflow({ id: 'toolu_ok' })
    ])
    expect(result?.map((w) => w.id)).toEqual(['toolu_ok'])
    expect(normalizeWorkflowsField([null, 3])).toBeUndefined()
  })

  it('drops malformed phases but keeps the workflow', () => {
    const result = normalizeWorkflowsField([
      { ...workflow(), phases: [{ title: 'ok' }, { title: 3 }, null, { title: '  ' }] }
    ])
    expect(result?.[0].phases).toEqual([{ title: 'ok' }])
  })

  it('coerces a bad startedAt to 0 and ignores a bad endedAt', () => {
    const result = normalizeWorkflowsField([{ ...workflow(), startedAt: 'x', endedAt: 'y' }])
    expect(result?.[0].startedAt).toBe(0)
    expect(result?.[0]).not.toHaveProperty('endedAt')
  })
})

describe('normalizeBackgroundCommandsField', () => {
  const command = { id: 'b1', label: 'sleep 15', kind: 'shell', startedAt: 5 }

  it('keeps well-formed commands and caps the list and label', () => {
    expect(normalizeBackgroundCommandsField([command])).toEqual([command])
    const many = Array.from({ length: AGENT_STATUS_MAX_BACKGROUND_COMMANDS + 4 }, (_, i) => ({
      ...command,
      id: `b${i}`
    }))
    expect(normalizeBackgroundCommandsField(many)).toHaveLength(
      AGENT_STATUS_MAX_BACKGROUND_COMMANDS
    )
    expect(
      normalizeBackgroundCommandsField([{ ...command, label: 'z'.repeat(500) }])?.[0].label
    ).toHaveLength(200)
  })

  it('drops malformed commands and returns undefined when none survive', () => {
    expect(normalizeBackgroundCommandsField(undefined)).toBeUndefined()
    expect(normalizeBackgroundCommandsField([])).toBeUndefined()
    expect(
      normalizeBackgroundCommandsField([
        null,
        { id: 1 },
        { ...command, label: '' },
        { ...command, kind: '' }
      ])
    ).toBeUndefined()
  })
})

describe('equality helpers', () => {
  it('agentWorkflowsEqual compares every field, including phases', () => {
    expect(agentWorkflowsEqual(undefined, undefined)).toBe(true)
    expect(agentWorkflowsEqual([workflow()], [workflow()])).toBe(true)
    expect(agentWorkflowsEqual([workflow()], undefined)).toBe(false)
    expect(agentWorkflowsEqual([workflow()], [workflow(), workflow()])).toBe(false)
    expect(agentWorkflowsEqual([workflow()], [workflow({ state: 'done' })])).toBe(false)
    expect(agentWorkflowsEqual([workflow()], [workflow({ endedAt: 9 })])).toBe(false)
    expect(agentWorkflowsEqual([workflow()], [workflow({ description: 'x' })])).toBe(false)
    expect(agentWorkflowsEqual([workflow()], [workflow({ phases: [{ title: 'Plan' }] })])).toBe(
      false
    )
    expect(
      agentWorkflowsEqual([workflow()], [workflow({ phases: [{ title: 'Plan' }, { title: 'X' }] })])
    ).toBe(false)
  })

  it('agentBackgroundCommandsEqual compares every field', () => {
    const a = { id: 'b1', label: 'x', kind: 'shell', startedAt: 1 }
    expect(agentBackgroundCommandsEqual(undefined, undefined)).toBe(true)
    expect(agentBackgroundCommandsEqual([a], [{ ...a }])).toBe(true)
    expect(agentBackgroundCommandsEqual([a], undefined)).toBe(false)
    expect(agentBackgroundCommandsEqual([a], [{ ...a, label: 'y' }])).toBe(false)
    expect(agentBackgroundCommandsEqual([a], [{ ...a, kind: 'monitor' }])).toBe(false)
    expect(agentBackgroundCommandsEqual([a], [{ ...a, startedAt: 2 }])).toBe(false)
  })
})

describe('workflow agents and task descriptions', () => {
  const base = {
    id: 'toolu_1',
    name: 'engine-chair-seats',
    phases: [{ title: 'Plan' }],
    state: 'running',
    startedAt: 1
  }

  it('keeps well-formed agents and a task description', () => {
    const agents = [
      { id: 'a1', label: 'design-a', phaseIndex: 0, model: 'sonnet', state: 'running' },
      { id: 'a2', label: 'design-b', state: 'done' }
    ]
    expect(normalizeWorkflowsField([{ ...base, agents, taskDescription: 'Run 7' }])).toEqual([
      { ...base, agents, taskDescription: 'Run 7' }
    ])
  })

  it('drops malformed agents, caps the list, and clamps fields', () => {
    const many = Array.from({ length: AGENT_STATUS_MAX_WORKFLOW_AGENTS + 5 }, (_, i) => ({
      id: `a${i}`,
      label: 'x'.repeat(200),
      state: 'running'
    }))
    const result = normalizeWorkflowsField([
      {
        ...base,
        agents: [
          null,
          { id: '', label: 'x', state: 'running' },
          { id: 'a', label: '  ', state: 'running' },
          { id: 'a', label: 'x', state: 'paused' },
          { id: 'ok', label: 'x', phaseIndex: -1, state: 'done' },
          { id: 'ok2', label: 'x', phaseIndex: 99, state: 'done' },
          { id: 'ok3', label: 'x', phaseIndex: 1.5, state: 'done' }
        ],
        taskDescription: 't'.repeat(400)
      }
    ])
    expect(result?.[0].agents?.map((a) => a.id)).toEqual(['ok', 'ok2', 'ok3'])
    for (const agent of result?.[0].agents ?? []) {
      expect(agent).not.toHaveProperty('phaseIndex')
    }
    expect(result?.[0].taskDescription).toHaveLength(160)
    const capped = normalizeWorkflowsField([{ ...base, agents: many }])
    expect(capped?.[0].agents).toHaveLength(AGENT_STATUS_MAX_WORKFLOW_AGENTS)
    expect(capped?.[0].agents?.[0].label).toHaveLength(80)
    expect(normalizeWorkflowsField([{ ...base, agents: [] }])?.[0]).not.toHaveProperty('agents')
    expect(normalizeWorkflowsField([{ ...base, agents: 'x' }])?.[0]).not.toHaveProperty('agents')
  })

  it('compares agents and task descriptions in workflow equality', () => {
    const w = (over: object) => [{ ...base, state: 'running' as const, ...over }]
    const agent = { id: 'a1', label: 'x', state: 'running' as const }
    expect(agentWorkflowsEqual(w({ agents: [agent] }), w({ agents: [{ ...agent }] }))).toBe(true)
    expect(agentWorkflowsEqual(w({ agents: [agent] }), w({}))).toBe(false)
    expect(
      agentWorkflowsEqual(w({ agents: [agent] }), w({ agents: [{ ...agent, state: 'done' }] }))
    ).toBe(false)
    expect(
      agentWorkflowsEqual(w({ agents: [agent] }), w({ agents: [{ ...agent, label: 'y' }] }))
    ).toBe(false)
    expect(
      agentWorkflowsEqual(w({ agents: [agent] }), w({ agents: [{ ...agent, phaseIndex: 1 }] }))
    ).toBe(false)
    expect(
      agentWorkflowsEqual(w({ agents: [agent] }), w({ agents: [{ ...agent, model: 'm' }] }))
    ).toBe(false)
    expect(agentWorkflowsEqual(w({ taskDescription: 'a' }), w({ taskDescription: 'b' }))).toBe(
      false
    )
  })

  it('keeps background command and description separately and compares them', () => {
    const cmd = {
      id: 'b1',
      label: 'Sleep',
      kind: 'shell',
      startedAt: 1,
      command: 'sleep 15',
      description: 'Sleep'
    }
    expect(normalizeBackgroundCommandsField([cmd])).toEqual([cmd])
    const long = normalizeBackgroundCommandsField([
      { ...cmd, command: 'c'.repeat(900), description: 'd'.repeat(900) }
    ])
    expect(long?.[0].command).toHaveLength(400)
    expect(long?.[0].description).toHaveLength(200)
    const bare = normalizeBackgroundCommandsField([
      { id: 'b1', label: 'x', kind: 'shell', startedAt: 1 }
    ])
    expect(bare?.[0]).not.toHaveProperty('command')
    expect(bare?.[0]).not.toHaveProperty('description')
    expect(agentBackgroundCommandsEqual([cmd], [{ ...cmd }])).toBe(true)
    expect(agentBackgroundCommandsEqual([cmd], [{ ...cmd, command: 'x' }])).toBe(false)
    expect(agentBackgroundCommandsEqual([cmd], [{ ...cmd, description: 'x' }])).toBe(false)
  })
})

describe('workflow run usage', () => {
  it('keeps a well-formed usage total', () => {
    const [kept] = normalizeWorkflowsField([
      workflow({ usage: { input: 4_000_000, output: 200_000 } })
    ])!
    expect(kept.usage).toEqual({ input: 4_000_000, output: 200_000 })
  })

  it('renders fine without usage, as from an older host', () => {
    const [kept] = normalizeWorkflowsField([workflow()])!
    expect(kept).not.toHaveProperty('usage')
  })

  it('drops malformed usage but keeps the workflow', () => {
    for (const bad of [
      null,
      'x',
      {},
      { input: 1 },
      { input: 'a', output: 2 },
      { input: -1, output: 2 }
    ]) {
      const [kept] = normalizeWorkflowsField([{ ...workflow(), usage: bad }])!
      expect(kept.id).toBe('toolu_1')
      expect(kept).not.toHaveProperty('usage')
    }
  })

  it('floors and bounds the counts', () => {
    const [kept] = normalizeWorkflowsField([
      { ...workflow(), usage: { input: 10.9, output: 1e30 } }
    ])!
    expect(kept.usage).toEqual({ input: 10, output: 1e12 })
  })

  it('compares usage in workflow equality', () => {
    const a = workflow({ usage: { input: 1, output: 2 } })
    expect(agentWorkflowsEqual([a], [workflow({ usage: { input: 1, output: 2 } })])).toBe(true)
    expect(agentWorkflowsEqual([a], [workflow({ usage: { input: 1, output: 3 } })])).toBe(false)
    expect(agentWorkflowsEqual([a], [workflow({ usage: { input: 9, output: 2 } })])).toBe(false)
    expect(agentWorkflowsEqual([a], [workflow()])).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import {
  AGENT_STATUS_MAX_BACKGROUND_COMMANDS,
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

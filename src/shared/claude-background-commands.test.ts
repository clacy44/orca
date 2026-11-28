import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_MAX_BACKGROUND_COMMANDS } from './agent-status-workflows'
import { readClaudeBackgroundCommands } from './claude-background-task-inventory'

const RUNNING_SHELL = {
  id: 'b8rs2wmxg',
  type: 'shell',
  status: 'running',
  description: 'Sleep for 15 seconds',
  command: 'sleep 15'
}

describe('readClaudeBackgroundCommands', () => {
  it('returns undefined when the inventory is absent or malformed', () => {
    expect(readClaudeBackgroundCommands({})).toBeUndefined()
    expect(readClaudeBackgroundCommands({ background_tasks: 'x' })).toBeUndefined()
  })

  it('lists running non-agent tasks, preferring the description as the label', () => {
    expect(
      readClaudeBackgroundCommands({
        background_tasks: [
          RUNNING_SHELL,
          { id: 'm1', type: 'monitor', status: 'pending', command: 'tail -f log' }
        ]
      })
    ).toEqual([
      {
        id: 'b8rs2wmxg',
        kind: 'shell',
        label: 'Sleep for 15 seconds',
        command: 'sleep 15',
        description: 'Sleep for 15 seconds'
      },
      { id: 'm1', kind: 'monitor', label: 'tail -f log', command: 'tail -f log' }
    ])
  })

  it('skips agent tasks, terminal tasks, and entries without an id or label', () => {
    expect(
      readClaudeBackgroundCommands({
        background_tasks: [
          { id: 'a1', type: 'subagent', status: 'running', description: 'agent' },
          { id: 'a2', type: 'teammate', status: 'running', description: 'mate' },
          { ...RUNNING_SHELL, id: 's2', status: 'completed' },
          { ...RUNNING_SHELL, id: 's3', status: 'killed' },
          { ...RUNNING_SHELL, id: 42 },
          { ...RUNNING_SHELL, id: '  ' },
          { id: 's4', type: 'shell', status: 'running' },
          null,
          'junk'
        ]
      })
    ).toEqual([])
  })

  it('leaves workflow entries out but keeps monitors and unknown non-agent types', () => {
    expect(
      readClaudeBackgroundCommands({
        background_tasks: [
          { id: 'w1', type: 'workflow', status: 'running', description: 'Release', name: 'ship' },
          { id: 'm1', type: 'monitor', status: 'running', description: 'watch' },
          { id: 'x1', type: 'future-kind', status: 'running', description: 'novel' }
        ]
      })
    ).toEqual([
      { id: 'm1', kind: 'monitor', label: 'watch', description: 'watch' },
      { id: 'x1', kind: 'future-kind', label: 'novel', description: 'novel' }
    ])
  })

  it('caps the list', () => {
    const tasks = Array.from({ length: AGENT_STATUS_MAX_BACKGROUND_COMMANDS + 5 }, (_, i) => ({
      ...RUNNING_SHELL,
      id: `s${i}`
    }))
    expect(readClaudeBackgroundCommands({ background_tasks: tasks })).toHaveLength(
      AGENT_STATUS_MAX_BACKGROUND_COMMANDS
    )
  })
})

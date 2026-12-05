// ─── Claude workflow + background-command snapshots ─────────────────────────
// Per-pane, hook-derived detail carried next to `subagents` so a later UI can
// draw the chair's workflows and non-agent background commands. Every field is
// bounded and single-line: the wire is untrusted (relay, SSH, restored cache).

import { AGENT_MODEL_MAX_LENGTH, normalizeOptionalField } from './agent-status-field-normalization'
import {
  agentWorkflowUsageEqual,
  normalizeWorkflowUsage,
  type AgentWorkflowUsage
} from './agent-status-workflow-usage'

export type { AgentWorkflowUsage } from './agent-status-workflow-usage'

export type AgentWorkflowState = 'running' | 'done' | 'failed'

/** One agent of a workflow run, read from the run directory's sidecars so it outlives the live roster. */
export type AgentWorkflowAgentSnapshot = {
  /** Provider agent id (from the sidecar file name). */
  id: string
  /** The agent's label (sidecar `description`). */
  label: string
  /** Index into the workflow's `phases`, when its phase title matches one. */
  phaseIndex?: number
  model?: string
  state: 'running' | 'done'
}

export type AgentWorkflowSnapshot = {
  /** The Workflow tool call's `tool_use_id`. */
  id: string
  name: string
  description?: string
  phases: { title: string }[]
  state: AgentWorkflowState
  /** Timestamp (ms) when the workflow tool call was first observed. */
  startedAt: number
  /** Timestamp (ms) when the workflow finished or failed. */
  endedAt?: number
  /** Per-run title from the matched background task, when it differs from `description`. */
  taskDescription?: string
  /** Agents of this run, in directory order. Absent until the run directory is read. */
  agents?: AgentWorkflowAgentSnapshot[]
  /** Run-wide token total, counting agents beyond the display cap. Absent until read, or on older hosts. */
  usage?: AgentWorkflowUsage
}

export type AgentBackgroundCommandSnapshot = {
  /** Provider-assigned background task id. */
  id: string
  label: string
  /** The inventory `type` of the task (e.g. `shell`, `monitor`). */
  kind: string
  /** Timestamp (ms) when this command was first observed in an inventory. */
  startedAt: number
  /** The raw command line, when the inventory carried one. */
  command?: string
  /** The task's own description, kept apart from `command` (`label` is description ?? command). */
  description?: string
}

export const AGENT_STATUS_MAX_WORKFLOWS = 8
export const AGENT_STATUS_MAX_WORKFLOW_PHASES = 12
export const AGENT_STATUS_MAX_WORKFLOW_AGENTS = 32
export const AGENT_STATUS_MAX_BACKGROUND_COMMANDS = 8
export const AGENT_WORKFLOW_AGENT_LABEL_MAX_LENGTH = 80
export const AGENT_WORKFLOW_TASK_DESCRIPTION_MAX_LENGTH = 160
export const AGENT_BACKGROUND_COMMAND_COMMAND_MAX_LENGTH = 400
export const AGENT_BACKGROUND_COMMAND_DESCRIPTION_MAX_LENGTH = 200
const AGENT_WORKFLOW_AGENT_ID_MAX_LENGTH = 64
export const AGENT_WORKFLOW_PHASE_TITLE_MAX_LENGTH = 60
export const AGENT_WORKFLOW_NAME_MAX_LENGTH = 80
export const AGENT_WORKFLOW_DESCRIPTION_MAX_LENGTH = 160
export const AGENT_BACKGROUND_COMMAND_LABEL_MAX_LENGTH = 200
const AGENT_WORKFLOW_ID_MAX_LENGTH = 128
const AGENT_BACKGROUND_COMMAND_KIND_MAX_LENGTH = 40

function readId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const id = value.trim()
  return id.length > 0 && id.length <= AGENT_WORKFLOW_ID_MAX_LENGTH ? id : null
}

function readTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizePhases(value: unknown): { title: string }[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const phases: { title: string }[] = []
  for (const item of value) {
    if (phases.length >= AGENT_STATUS_MAX_WORKFLOW_PHASES) {
      break
    }
    const title =
      typeof item === 'object' && item !== null
        ? normalizeOptionalField(
            (item as Record<string, unknown>).title,
            AGENT_WORKFLOW_PHASE_TITLE_MAX_LENGTH
          )
        : undefined
    if (title !== undefined) {
      phases.push({ title })
    }
  }
  return phases
}

function normalizeAgents(value: unknown): AgentWorkflowAgentSnapshot[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const agents: AgentWorkflowAgentSnapshot[] = []
  for (const item of value) {
    if (agents.length >= AGENT_STATUS_MAX_WORKFLOW_AGENTS) {
      break
    }
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const obj = item as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const label = normalizeOptionalField(obj.label, AGENT_WORKFLOW_AGENT_LABEL_MAX_LENGTH)
    if (
      id.length === 0 ||
      id.length > AGENT_WORKFLOW_AGENT_ID_MAX_LENGTH ||
      label === undefined ||
      (obj.state !== 'running' && obj.state !== 'done')
    ) {
      continue
    }
    const model = normalizeOptionalField(obj.model, AGENT_MODEL_MAX_LENGTH)
    const phaseIndex = obj.phaseIndex
    agents.push({
      id,
      label,
      ...(typeof phaseIndex === 'number' &&
      Number.isInteger(phaseIndex) &&
      phaseIndex >= 0 &&
      phaseIndex < AGENT_STATUS_MAX_WORKFLOW_PHASES
        ? { phaseIndex }
        : {}),
      ...(model !== undefined ? { model } : {}),
      state: obj.state
    })
  }
  return agents.length > 0 ? agents : undefined
}

function normalizeWorkflowSnapshot(value: unknown): AgentWorkflowSnapshot | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const obj = value as Record<string, unknown>
  const id = readId(obj.id)
  const name = normalizeOptionalField(obj.name, AGENT_WORKFLOW_NAME_MAX_LENGTH)
  const phases = normalizePhases(obj.phases)
  if (
    id === null ||
    name === undefined ||
    phases === null ||
    (obj.state !== 'running' && obj.state !== 'done' && obj.state !== 'failed')
  ) {
    return null
  }
  const description = normalizeOptionalField(obj.description, AGENT_WORKFLOW_DESCRIPTION_MAX_LENGTH)
  const endedAt = readTimestamp(obj.endedAt)
  const taskDescription = normalizeOptionalField(
    obj.taskDescription,
    AGENT_WORKFLOW_TASK_DESCRIPTION_MAX_LENGTH
  )
  const agents = normalizeAgents(obj.agents)
  const usage = normalizeWorkflowUsage(obj.usage)
  return {
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    phases,
    state: obj.state,
    startedAt: readTimestamp(obj.startedAt) ?? 0,
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(taskDescription !== undefined ? { taskDescription } : {}),
    ...(agents !== undefined ? { agents } : {}),
    ...(usage !== undefined ? { usage } : {})
  }
}

export function normalizeWorkflowsField(value: unknown): AgentWorkflowSnapshot[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined
  }
  const normalized: AgentWorkflowSnapshot[] = []
  for (const item of value) {
    const snapshot = normalizeWorkflowSnapshot(item)
    if (snapshot) {
      normalized.push(snapshot)
      if (normalized.length >= AGENT_STATUS_MAX_WORKFLOWS) {
        break
      }
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

function normalizeBackgroundCommandSnapshot(value: unknown): AgentBackgroundCommandSnapshot | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const obj = value as Record<string, unknown>
  const id = readId(obj.id)
  const label = normalizeOptionalField(obj.label, AGENT_BACKGROUND_COMMAND_LABEL_MAX_LENGTH)
  const kind = normalizeOptionalField(obj.kind, AGENT_BACKGROUND_COMMAND_KIND_MAX_LENGTH)
  if (id === null || label === undefined || kind === undefined) {
    return null
  }
  const command = normalizeOptionalField(obj.command, AGENT_BACKGROUND_COMMAND_COMMAND_MAX_LENGTH)
  const description = normalizeOptionalField(
    obj.description,
    AGENT_BACKGROUND_COMMAND_DESCRIPTION_MAX_LENGTH
  )
  return {
    id,
    label,
    kind,
    startedAt: readTimestamp(obj.startedAt) ?? 0,
    ...(command !== undefined ? { command } : {}),
    ...(description !== undefined ? { description } : {})
  }
}

export function normalizeBackgroundCommandsField(
  value: unknown
): AgentBackgroundCommandSnapshot[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined
  }
  const normalized: AgentBackgroundCommandSnapshot[] = []
  for (const item of value) {
    const snapshot = normalizeBackgroundCommandSnapshot(item)
    if (snapshot) {
      normalized.push(snapshot)
      if (normalized.length >= AGENT_STATUS_MAX_BACKGROUND_COMMANDS) {
        break
      }
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

function workflowAgentsEqual(
  a: AgentWorkflowAgentSnapshot[] | undefined,
  b: AgentWorkflowAgentSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return !a && !b
  }
  return a.every((agent, index) => {
    const other = b[index]
    return (
      agent.id === other.id &&
      agent.label === other.label &&
      agent.phaseIndex === other.phaseIndex &&
      agent.model === other.model &&
      agent.state === other.state
    )
  })
}

function workflowEqual(x: AgentWorkflowSnapshot, y: AgentWorkflowSnapshot): boolean {
  if (
    x.id !== y.id ||
    x.name !== y.name ||
    x.description !== y.description ||
    x.state !== y.state ||
    x.startedAt !== y.startedAt ||
    x.endedAt !== y.endedAt ||
    x.taskDescription !== y.taskDescription ||
    !agentWorkflowUsageEqual(x.usage, y.usage) ||
    x.phases.length !== y.phases.length
  ) {
    return false
  }
  return (
    x.phases.every((phase, index) => phase.title === y.phases[index].title) &&
    workflowAgentsEqual(x.agents, y.agents)
  )
}

/** Structural equality so stores can reuse the previous array reference. */
export function agentWorkflowsEqual(
  a: AgentWorkflowSnapshot[] | undefined,
  b: AgentWorkflowSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return !a && !b
  }
  return a.every((workflow, index) => workflowEqual(workflow, b[index]))
}

export function agentBackgroundCommandsEqual(
  a: AgentBackgroundCommandSnapshot[] | undefined,
  b: AgentBackgroundCommandSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return !a && !b
  }
  return a.every((command, index) => {
    const other = b[index]
    return (
      command.id === other.id &&
      command.label === other.label &&
      command.kind === other.kind &&
      command.startedAt === other.startedAt &&
      command.command === other.command &&
      command.description === other.description
    )
  })
}

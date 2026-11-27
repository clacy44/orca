// ─── Claude workflow + background-command snapshots ─────────────────────────
// Per-pane, hook-derived detail carried next to `subagents` so a later UI can
// draw the chair's workflows and non-agent background commands. Every field is
// bounded and single-line: the wire is untrusted (relay, SSH, restored cache).

import { normalizeOptionalField } from './agent-status-field-normalization'

export type AgentWorkflowState = 'running' | 'done' | 'failed'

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
}

export type AgentBackgroundCommandSnapshot = {
  /** Provider-assigned background task id. */
  id: string
  label: string
  /** The inventory `type` of the task (e.g. `shell`, `monitor`). */
  kind: string
  /** Timestamp (ms) when this command was first observed in an inventory. */
  startedAt: number
}

export const AGENT_STATUS_MAX_WORKFLOWS = 8
export const AGENT_STATUS_MAX_WORKFLOW_PHASES = 12
export const AGENT_STATUS_MAX_BACKGROUND_COMMANDS = 8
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
  return {
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    phases,
    state: obj.state,
    startedAt: readTimestamp(obj.startedAt) ?? 0,
    ...(endedAt !== undefined ? { endedAt } : {})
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
  return { id, label, kind, startedAt: readTimestamp(obj.startedAt) ?? 0 }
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

function workflowEqual(x: AgentWorkflowSnapshot, y: AgentWorkflowSnapshot): boolean {
  if (
    x.id !== y.id ||
    x.name !== y.name ||
    x.description !== y.description ||
    x.state !== y.state ||
    x.startedAt !== y.startedAt ||
    x.endedAt !== y.endedAt ||
    x.phases.length !== y.phases.length
  ) {
    return false
  }
  return x.phases.every((phase, index) => phase.title === y.phases[index].title)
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
      command.startedAt === other.startedAt
    )
  })
}

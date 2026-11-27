// ─── Subagent snapshot normalization ────────────────────────────────────────
// Wire-boundary validation + structural equality for `AgentSubagentSnapshot`
// lists. Split out of agent-status-types.ts, which owns the snapshot shape and
// re-exports these so existing importers are unaffected.

import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeOptionalField
} from './agent-status-field-normalization'
import { AGENT_STATUS_MAX_WORKFLOW_PHASES } from './agent-status-workflows'
import type { AgentSubagentSnapshot } from './agent-status-types'

/** Maximum subagent child rows carried per status entry. Bounds per-pane cache
 *  and IPC fanout against a runaway spawner. */
export const AGENT_STATUS_MAX_SUBAGENTS = 32
const AGENT_SUBAGENT_ID_MAX_LENGTH = 64
const AGENT_SUBAGENT_WORKFLOW_ID_MAX_LENGTH = 128

function normalizeSubagentSnapshot(value: unknown): AgentSubagentSnapshot | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const obj = value as Record<string, unknown>
  if (typeof obj.id !== 'string') {
    return null
  }
  const id = obj.id.trim()
  if (id.length === 0 || id.length > AGENT_SUBAGENT_ID_MAX_LENGTH) {
    return null
  }
  if (
    obj.state !== 'working' &&
    obj.state !== 'blocked' &&
    obj.state !== 'waiting' &&
    obj.state !== 'idle'
  ) {
    return null
  }
  const workflowId = normalizeOptionalField(obj.workflowId, AGENT_SUBAGENT_WORKFLOW_ID_MAX_LENGTH)
  const phaseIndex = obj.phaseIndex
  return {
    id,
    state: obj.state,
    startedAt:
      typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt) ? obj.startedAt : 0,
    agentType: normalizeOptionalField(obj.agentType, AGENT_TYPE_MAX_LENGTH),
    model: normalizeOptionalField(obj.model, AGENT_MODEL_MAX_LENGTH),
    description: normalizeOptionalField(obj.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH),
    ...(workflowId !== undefined ? { workflowId } : {}),
    ...(typeof phaseIndex === 'number' &&
    Number.isInteger(phaseIndex) &&
    phaseIndex >= 0 &&
    phaseIndex < AGENT_STATUS_MAX_WORKFLOW_PHASES
      ? { phaseIndex }
      : {})
  }
}

export function normalizeSubagentsField(value: unknown): AgentSubagentSnapshot[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined
  }
  const normalized: AgentSubagentSnapshot[] = []
  for (const item of value) {
    const snapshot = normalizeSubagentSnapshot(item)
    if (snapshot) {
      normalized.push(snapshot)
      if (normalized.length >= AGENT_STATUS_MAX_SUBAGENTS) {
        break
      }
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

/** Structural equality for subagent lists so stores can reuse the previous
 *  array reference (and skip fanout) when nothing actually changed. */
export function agentSubagentsEqual(
  a: AgentSubagentSnapshot[] | undefined,
  b: AgentSubagentSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return !a && !b
  }
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.state !== y.state ||
      x.startedAt !== y.startedAt ||
      x.agentType !== y.agentType ||
      x.model !== y.model ||
      x.description !== y.description ||
      x.workflowId !== y.workflowId ||
      x.phaseIndex !== y.phaseIndex
    ) {
      return false
    }
  }
  return true
}

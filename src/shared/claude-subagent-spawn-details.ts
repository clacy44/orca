// Resolves a Claude subagent's task description and model. SubagentStart carries
// neither, so the lead's Agent/Task PreToolUse spawns are remembered per pane and
// the child's own meta.json is read as the authoritative source.

import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from './agent-status-field-normalization'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

export const CLAUDE_PENDING_SPAWNS_MAX = 32
const META_MAX_BYTES = 4096
const SUBAGENT_TYPE_MAX_LENGTH = 120
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const WORKFLOW_RUN_ID_PATTERN = /^wf_[a-z0-9-]{6,64}$/
const WORKFLOW_SIDECAR_PROBES_MAX = 8
const JSONL_SUFFIX = '.jsonl'

export type ClaudePendingSpawn = {
  description?: string
  subagentType?: string
  model?: string
  at: number
}

/** tool_use_id -> the Agent/Task call that has not yet been matched to a SubagentStart. */
export type ClaudePendingSpawns = Map<string, ClaudePendingSpawn>

export type ClaudeSubagentMeta = {
  description?: string
  toolUseId?: string
  model?: string
  /** Phase title of a workflow agent. */
  workflowPhase?: string
}

export type ClaudeSubagentSpawnDetails = {
  description?: string
  model?: string
  workflowId?: string
  phaseIndex?: number
  /** Which route produced the description: meta.json is authoritative, a lead spawn is a guess. */
  descriptionSource?: 'meta' | 'spawn'
}

function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function recordClaudeAgentToolSpawn(
  pending: ClaudePendingSpawns,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  now: number
): void {
  const toolName = hookPayload['tool_name']
  if (eventName !== 'PreToolUse' || (toolName !== 'Agent' && toolName !== 'Task')) {
    return
  }
  const toolUseId =
    readStringField(hookPayload, 'tool_use_id') ?? readStringField(hookPayload, 'toolUseId')
  const input = hookPayload['tool_input']
  if (!toolUseId || typeof input !== 'object' || input === null) {
    return
  }
  const fields = input as Record<string, unknown>
  const description = normalizeOptionalField(fields.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  const subagentType = normalizeOptionalField(fields.subagent_type, SUBAGENT_TYPE_MAX_LENGTH)
  const model = normalizeOptionalField(fields.model, AGENT_MODEL_MAX_LENGTH)
  // Delete first so a re-recorded id moves to the newest slot.
  pending.delete(toolUseId)
  pending.set(toolUseId, {
    ...(description !== undefined ? { description } : {}),
    ...(subagentType !== undefined ? { subagentType } : {}),
    ...(model !== undefined ? { model } : {}),
    at: now
  })
  while (pending.size > CLAUDE_PENDING_SPAWNS_MAX) {
    pending.delete(pending.keys().next().value as string)
  }
}

function resolveMetaPath(hookPayload: Record<string, unknown>, agentId: string): string | null {
  // Inferred field: newer Claude builds may hand us the child's own transcript path.
  const agentTranscript = hookPayload['agent_transcript_path']
  if (typeof agentTranscript === 'string') {
    return isAbsolute(agentTranscript) && agentTranscript.endsWith(JSONL_SUFFIX)
      ? `${agentTranscript.slice(0, -JSONL_SUFFIX.length)}.meta.json`
      : null
  }
  const transcript = hookPayload['transcript_path']
  if (
    typeof transcript !== 'string' ||
    !isAbsolute(transcript) ||
    !transcript.endsWith(JSONL_SUFFIX)
  ) {
    return null
  }
  return join(
    dirname(transcript),
    basename(transcript, JSONL_SUFFIX),
    'subagents',
    `agent-${agentId}.meta.json`
  )
}

function readMetaFile(metaPath: string): ClaudeSubagentMeta {
  const stat = statSync(metaPath)
  if (!stat.isFile() || stat.size > META_MAX_BYTES) {
    return {}
  }
  const parsed: unknown = JSON.parse(readFileSync(metaPath, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {}
  }
  const record = parsed as Record<string, unknown>
  const description = normalizeOptionalField(record.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  const model = normalizeOptionalField(record.model, AGENT_MODEL_MAX_LENGTH)
  const workflowPhase = normalizeOptionalField(
    record.workflowPhase,
    AGENT_STATUS_TOOL_INPUT_MAX_LENGTH
  )
  const toolUseId = readStringField(record, 'toolUseId')
  return {
    ...(description !== undefined ? { description } : {}),
    ...(toolUseId !== undefined ? { toolUseId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(workflowPhase !== undefined ? { workflowPhase } : {})
  }
}

/** Reads the child's meta.json; never throws, and returns {} on any failure. */
export function readClaudeSubagentMeta(
  hookPayload: Record<string, unknown>,
  agentId: string
): ClaudeSubagentMeta {
  try {
    if (!AGENT_ID_PATTERN.test(agentId)) {
      return {}
    }
    const metaPath = resolveMetaPath(hookPayload, agentId)
    return metaPath === null ? {} : readMetaFile(metaPath)
  } catch {
    return {}
  }
}

/** Workflow agents write `<session dir>/subagents/workflows/<runId>/agent-<id>.meta.json`; find theirs through the tracked runs. */
function readWorkflowAgentDetails(
  hookPayload: Record<string, unknown>,
  agentId: string,
  workflows: readonly TrackedClaudeWorkflow[] | undefined
): ClaudeSubagentSpawnDetails | null {
  const transcript = hookPayload['transcript_path']
  if (
    !workflows ||
    !AGENT_ID_PATTERN.test(agentId) ||
    typeof transcript !== 'string' ||
    !isAbsolute(transcript) ||
    !transcript.endsWith(JSONL_SUFFIX)
  ) {
    return null
  }
  const sessionDir = join(dirname(transcript), basename(transcript, JSONL_SUFFIX))
  let probes = 0
  for (const workflow of workflows) {
    if (workflow.runId === undefined || !WORKFLOW_RUN_ID_PATTERN.test(workflow.runId)) {
      continue
    }
    if (probes >= WORKFLOW_SIDECAR_PROBES_MAX) {
      break
    }
    probes += 1
    let meta: ClaudeSubagentMeta
    try {
      meta = readMetaFile(
        join(sessionDir, 'subagents', 'workflows', workflow.runId, `agent-${agentId}.meta.json`)
      )
    } catch {
      continue
    }
    if (meta.description === undefined) {
      continue
    }
    const phaseIndex = workflow.phases.findIndex((phase) => phase.title === meta.workflowPhase)
    return {
      description: meta.description,
      ...(meta.model !== undefined ? { model: meta.model } : {}),
      workflowId: workflow.id,
      ...(phaseIndex !== -1 ? { phaseIndex } : {})
    }
  }
  return null
}

/** meta.json route: the description it names, plus the model of the spawn call it points at. A matched spawn is consumed. */
export function resolveClaudeSubagentMetaDetails(
  pending: ClaudePendingSpawns,
  hookPayload: Record<string, unknown>,
  agentId: string,
  workflows?: readonly TrackedClaudeWorkflow[]
): ClaudeSubagentSpawnDetails | null {
  const meta = readClaudeSubagentMeta(hookPayload, agentId)
  if (meta.description === undefined) {
    const fromWorkflow = readWorkflowAgentDetails(hookPayload, agentId, workflows)
    return fromWorkflow && { ...fromWorkflow, descriptionSource: 'meta' }
  }
  const spawn = meta.toolUseId !== undefined ? pending.get(meta.toolUseId) : undefined
  if (meta.toolUseId !== undefined) {
    pending.delete(meta.toolUseId)
  }
  return {
    description: meta.description,
    descriptionSource: 'meta',
    ...(spawn?.model !== undefined
      ? { model: spawn.model }
      : meta.model !== undefined
        ? { model: meta.model }
        : {})
  }
}

/** First match wins: meta.json, then the only pending spawn of the child's type. A matched spawn is consumed. */
export function resolveClaudeSubagentSpawnDetails(
  pending: ClaudePendingSpawns,
  hookPayload: Record<string, unknown>,
  agentId: string,
  agentType: string | undefined,
  workflows?: readonly TrackedClaudeWorkflow[]
): ClaudeSubagentSpawnDetails {
  const fromMeta = resolveClaudeSubagentMetaDetails(pending, hookPayload, agentId, workflows)
  if (fromMeta) {
    return fromMeta
  }
  const type = normalizeOptionalField(agentType, SUBAGENT_TYPE_MAX_LENGTH)
  if (type === undefined) {
    return {}
  }
  const matches = [...pending].filter(([, spawn]) => spawn.subagentType === type)
  if (matches.length !== 1) {
    return {}
  }
  const [toolUseId, spawn] = matches[0]
  pending.delete(toolUseId)
  return {
    ...(spawn.description !== undefined ? { description: spawn.description } : {}),
    ...(spawn.model !== undefined ? { model: spawn.model } : {}),
    descriptionSource: 'spawn'
  }
}

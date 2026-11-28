// Tracks a Claude chair's Workflow tool calls from hook events. Script metadata
// comes from the bounded, eval-free reader in claude-workflow-script-meta.ts.
// The Workflow tool runs in the background: its PostToolUse fires at launch, so
// completion comes from the `background_tasks` inventory, never from PostToolUse.

import { basename } from 'node:path'
import { AGENT_STATUS_MAX_WORKFLOWS, type AgentWorkflowSnapshot } from './agent-status-workflows'
import { parseWorkflowScriptMeta } from './claude-workflow-script-meta'

export { parseWorkflowScriptMeta } from './claude-workflow-script-meta'

/** Wire snapshot plus the listener-only ids that tie it to a run and its inventory entry. */
export type TrackedClaudeWorkflow = AgentWorkflowSnapshot & {
  /** `wf_...` run id from the launch tool_response; locates its agents' sidecars. */
  runId?: string
  /** Background task id from the launch tool_response. */
  taskId?: string
  /** `background_tasks` entry id this workflow was matched to. */
  entryId?: string
  /** The Workflow tool call returned (PostToolUse); distinguishes a real launch from a ghost. */
  launched?: true
  /** Last run-directory scan time, for throttling (see claude-workflow-agents.ts). */
  agentsScannedAt?: number
  /** The one rescan after the workflow finished has happened. */
  agentsFinalScanned?: true
  /** `phases` were derived from agent sidecars (the script declared none). */
  phasesDerived?: true
  /** Agent ids observed live in the roster, so a later absence reads as finished. */
  seenAgentIds?: Set<string>
  /** `runId` was inferred from the session's workflow scripts (see claude-workflow-relink.ts), not read from a launch. */
  relinked?: true
  /** Last time the relink pass looked for this workflow's run, for throttling. */
  relinkCheckedAt?: number
  /** The lead transcript was searched once for this workflow's launch line (see claude-workflow-launch-lookup.ts). */
  launchLookupDone?: true
  /** Failed reads of the lead transcript so far; the lookup gives up after a few. */
  launchLookupAttempts?: number
  /** When the relink pass first saw the result file of this workflow's inferred run. */
  resultSeenAt?: number
}

const RESPONSE_SCAN_LIMIT = 8 * 1024
const RUN_ID_IN_TEXT = /wf_[a-z0-9-]{6,64}/
const TASK_ID_IN_TEXT = /"task_?[iI]d"\s*:\s*"([A-Za-z0-9_-]{1,64})"/
const TASK_ID_VALUE = /^[A-Za-z0-9_-]{1,64}$/
const DONE_STATUSES = new Set(['completed', 'complete', 'done', 'success', 'succeeded', 'finished'])
const FAILED_STATUSES = new Set([
  'failed',
  'killed',
  'error',
  'aborted',
  'cancelled',
  'canceled',
  'terminated',
  'crashed',
  'timed_out',
  'expired'
])

function readToolUseId(hookPayload: Record<string, unknown>): string | undefined {
  for (const key of ['tool_use_id', 'toolUseId']) {
    const value = hookPayload[key]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function startWorkflow(
  workflows: TrackedClaudeWorkflow[],
  id: string,
  input: Record<string, unknown>,
  now: number
): void {
  const script = nonEmptyString(input.script)
  const meta = script === undefined ? null : parseWorkflowScriptMeta(script)
  const scriptPath = nonEmptyString(input.scriptPath)
  const name =
    meta?.name ??
    nonEmptyString(input.name) ??
    (scriptPath === undefined ? undefined : basename(scriptPath)) ??
    'Workflow'
  if (workflows.length >= AGENT_STATUS_MAX_WORKFLOWS) {
    const finished = workflows.findIndex((workflow) => workflow.state !== 'running')
    workflows.splice(finished === -1 ? 0 : finished, 1)
  }
  workflows.push({
    id,
    name,
    ...(meta?.description !== undefined ? { description: meta.description } : {}),
    phases: meta?.phases ?? [],
    state: 'running',
    startedAt: now
  })
}

function readLaunchIds(toolResponse: unknown): { runId?: string; taskId?: string } {
  let text: string
  try {
    text = (
      typeof toolResponse === 'string' ? toolResponse : (JSON.stringify(toolResponse) ?? '')
    ).slice(0, RESPONSE_SCAN_LIMIT)
  } catch {
    return {}
  }
  const record =
    typeof toolResponse === 'object' && toolResponse !== null
      ? (toolResponse as Record<string, unknown>)
      : {}
  const fieldTaskId = [record.taskId, record.task_id].find(
    (value): value is string => typeof value === 'string' && TASK_ID_VALUE.test(value)
  )
  // Why: JSON nested in a string field is escaped once by stringify, so retry on the unescaped text.
  const taskId =
    fieldTaskId ??
    TASK_ID_IN_TEXT.exec(text)?.[1] ??
    TASK_ID_IN_TEXT.exec(text.replaceAll('\\"', '"'))?.[1]
  const runId = RUN_ID_IN_TEXT.exec(text)?.[0]
  return {
    ...(runId !== undefined ? { runId } : {}),
    ...(taskId !== undefined ? { taskId } : {})
  }
}

/** Forgets an inferred run and everything scanned from it, so the workflow reads as unlinked again. */
export function resetInferredRun(workflow: TrackedClaudeWorkflow): void {
  delete workflow.runId
  delete workflow.relinked
  delete workflow.agents
  delete workflow.agentsScannedAt
  delete workflow.agentsFinalScanned
  delete workflow.seenAgentIds
  delete workflow.relinkCheckedAt
  delete workflow.resultSeenAt
  if (workflow.phasesDerived === true) {
    workflow.phases = []
    delete workflow.phasesDerived
  }
}

/** A launch response is authoritative: take its run back from a workflow that only inferred it. */
function releaseRelinkedRun(
  workflows: TrackedClaudeWorkflow[],
  owner: TrackedClaudeWorkflow,
  runId: string
): void {
  for (const other of workflows) {
    if (other !== owner && other.runId === runId && other.relinked === true) {
      resetInferredRun(other)
    }
  }
}

/** Applies a lead Workflow tool hook to the pane's workflow list in place. */
export function recordClaudeWorkflowToolEvent(
  workflows: TrackedClaudeWorkflow[],
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  now: number
): void {
  const id = readToolUseId(hookPayload)
  if (hookPayload['tool_name'] !== 'Workflow' || id === undefined) {
    return
  }
  const existing = workflows.find((workflow) => workflow.id === id)
  if (eventName === 'PreToolUse') {
    const input = hookPayload['tool_input']
    if (!existing) {
      startWorkflow(
        workflows,
        id,
        typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {},
        now
      )
    }
  } else if (existing?.state === 'running') {
    if (eventName === 'PostToolUse') {
      // Why: the tool returns at launch while the run continues; only the inventory can finish it.
      existing.launched = true
      const ids = readLaunchIds(hookPayload['tool_response'])
      if (ids.runId !== undefined) {
        // Why: a launch response outranks a guess, including this workflow's own guess of another run.
        if (existing.runId !== undefined && existing.runId !== ids.runId) {
          resetInferredRun(existing)
        }
        delete existing.relinked
        releaseRelinkedRun(workflows, existing, ids.runId)
      }
      Object.assign(existing, ids)
    } else if (eventName === 'PostToolUseFailure') {
      existing.state = 'failed'
      existing.endedAt = now
    }
  }
}

export const CLAUDE_FINISHED_WORKFLOW_TTL_MS = 15 * 60 * 1000

export const CLAUDE_WORKFLOW_TOMBSTONES_MAX = 32

/** Remembers pruned entry ids (oldest dropped past the cap) so a still-listed entry is not re-added. */
export function addClaudeWorkflowTombstones(tombstones: Set<string>, ids: readonly string[]): void {
  for (const id of ids) {
    tombstones.delete(id)
    tombstones.add(id)
  }
  while (tombstones.size > CLAUDE_WORKFLOW_TOMBSTONES_MAX) {
    tombstones.delete(tombstones.values().next().value as string)
  }
}

/** Drops done/failed workflows finished longer ago than the retention window; returns the task/entry ids they carried. */
export function pruneFinishedClaudeWorkflows(
  workflows: TrackedClaudeWorkflow[],
  now: number
): string[] {
  const prunedIds: string[] = []
  for (let index = workflows.length - 1; index >= 0; index--) {
    const workflow = workflows[index]
    if (workflow.state === 'running') {
      continue
    }
    workflow.endedAt ??= now
    if (now - workflow.endedAt > CLAUDE_FINISHED_WORKFLOW_TTL_MS) {
      workflows.splice(index, 1)
      for (const id of [workflow.taskId, workflow.entryId]) {
        if (id !== undefined && !prunedIds.includes(id)) {
          prunedIds.push(id)
        }
      }
    }
  }
  return prunedIds
}

function workflowStateForStatus(status: unknown): AgentWorkflowSnapshot['state'] {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : ''
  return DONE_STATUSES.has(normalized)
    ? 'done'
    : FAILED_STATUSES.has(normalized)
      ? 'failed'
      : 'running'
}

function finishWorkflow(
  workflow: TrackedClaudeWorkflow,
  state: AgentWorkflowSnapshot['state'],
  now: number
): void {
  if (workflow.state === 'running' && state !== 'running') {
    workflow.state = state
    workflow.endedAt = now
  }
}

/** Folds the `workflow` entries of a hook's `background_tasks` into the tracked list; defensive about every field. */
export function foldClaudeBackgroundTasksIntoWorkflows(
  workflows: TrackedClaudeWorkflow[],
  rawTasks: unknown,
  now: number,
  options: { authoritativeAbsence?: boolean; tombstones?: ReadonlySet<string> } = {}
): void {
  if (!Array.isArray(rawTasks)) {
    return
  }
  const listedIds = new Set<string>()
  let complete = true
  for (const raw of rawTasks) {
    const task = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
    if (task === null || typeof task.type !== 'string') {
      complete = false
      continue
    }
    if (task.type.trim().toLowerCase() !== 'workflow' || typeof task.id !== 'string') {
      continue
    }
    const entryId = task.id.trim()
    if (entryId.length === 0) {
      continue
    }
    listedIds.add(entryId)
    const name = nonEmptyString(task.name)
    const state = workflowStateForStatus(task.status)
    const matched =
      workflows.find((workflow) => workflow.entryId === entryId || workflow.taskId === entryId) ??
      (name === undefined
        ? undefined
        : workflows.find(
            (workflow) =>
              workflow.state === 'running' &&
              workflow.entryId === undefined &&
              workflow.name === name
          ))
    if (matched) {
      matched.entryId = entryId
      // Why: parallel runs of one saved workflow only differ by the per-run title, when there is one.
      const taskDescription = nonEmptyString(task.description)?.trim().slice(0, 400)
      if (taskDescription !== undefined && taskDescription !== matched.description?.trim()) {
        matched.taskDescription = taskDescription
      } else {
        delete matched.taskDescription
      }
      finishWorkflow(matched, state, now)
      continue
    }
    // Why: a pruned run Claude still lists would otherwise reappear as a fresh done workflow.
    if (options.tombstones?.has(entryId)) {
      continue
    }
    if (workflows.length >= AGENT_STATUS_MAX_WORKFLOWS) {
      const finished = workflows.findIndex((workflow) => workflow.state !== 'running')
      workflows.splice(finished === -1 ? 0 : finished, 1)
    }
    const description = nonEmptyString(task.description)
    workflows.push({
      id: entryId,
      name: name ?? 'Workflow',
      ...(description !== undefined ? { description } : {}),
      phases: [],
      state,
      startedAt: now,
      ...(state !== 'running' ? { endedAt: now } : {}),
      entryId
    })
  }
  // Why: a partial inventory (child events, malformed rows) cannot prove a run is gone.
  if (complete && options.authoritativeAbsence !== false) {
    for (const workflow of workflows) {
      if (workflow.entryId !== undefined && !listedIds.has(workflow.entryId)) {
        finishWorkflow(workflow, 'done', now)
      } else if (workflow.entryId === undefined && workflow.launched !== true) {
        // Why: a Workflow call that never returned and is in no complete inventory failed to start.
        finishWorkflow(workflow, 'failed', now)
      }
    }
  }
}

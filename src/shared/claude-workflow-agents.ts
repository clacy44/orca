// Per-run agent list for a Claude workflow, read from the run directory's
// sidecars (`<session dir>/subagents/workflows/<runId>/agent-<id>.meta.json`).
// Finished workflow agents leave the live roster, so the directory is the only
// place the whole run stays visible.

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  AGENT_STATUS_MAX_WORKFLOW_AGENTS,
  AGENT_STATUS_MAX_WORKFLOW_PHASES,
  type AgentWorkflowAgentSnapshot
} from './agent-status-workflows'
import type { ClaudeSubagentRoster, TrackedClaudeSubagent } from './claude-subagent-roster'
import { claudeWorkflowRunDir, readClaudeSidecarMeta } from './claude-subagent-spawn-details'
import { refreshClaudeWorkflowUsage } from './claude-workflow-run-usage'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

export const CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS = 5000
const SIDECAR_FILE = /^agent-([A-Za-z0-9_-]{1,64})\.meta\.json$/

/** Records an agent seen live, so its later absence from the roster reads as finished. */
export function noteClaudeWorkflowAgentSeen(
  workflow: TrackedClaudeWorkflow,
  agentId: string
): void {
  const seen = (workflow.seenAgentIds ??= new Set())
  seen.delete(agentId)
  seen.add(agentId)
  // Why: stops of unrelated agents are recorded too; keep only the newest so the set stays bounded.
  while (seen.size > AGENT_STATUS_MAX_WORKFLOW_AGENTS * 2) {
    seen.delete(seen.values().next().value as string)
  }
}

const MAX_LISTED_FILES = 256

type RunAgentSidecar = {
  id: string
  meta: NonNullable<ReturnType<typeof readClaudeSidecarMeta>>
}

/** Sort key for a sidecar: when it was created (spawn order), falling back to its mtime. */
function sidecarAge(path: string): number {
  try {
    const stat = statSync(path)
    return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
}

/** Oldest sidecar first, capped; null when the run directory cannot be listed. */
function readRunSidecars(runDir: string): RunAgentSidecar[] | null {
  let names: string[]
  try {
    names = readdirSync(runDir)
  } catch {
    return null
  }
  const files = names
    .filter((name) => SIDECAR_FILE.test(name))
    .sort()
    .slice(0, MAX_LISTED_FILES)
    .map((name) => ({ name, age: sidecarAge(join(runDir, name)) }))
    .sort((a, b) => a.age - b.age || (a.name < b.name ? -1 : 1))
    .slice(0, AGENT_STATUS_MAX_WORKFLOW_AGENTS)
  const sidecars: RunAgentSidecar[] = []
  for (const { name } of files) {
    const id = SIDECAR_FILE.exec(name)?.[1]
    try {
      const meta = readClaudeSidecarMeta(join(runDir, name))
      if (id !== undefined && meta !== null) {
        sidecars.push({ id, meta })
      }
    } catch {
      continue
    }
  }
  return sidecars
}

/** Declared phases win; otherwise titles come from the agents in first-seen order. */
function deriveWorkflowPhases(workflow: TrackedClaudeWorkflow, sidecars: RunAgentSidecar[]): void {
  if (workflow.phases.length > 0 && workflow.phasesDerived !== true) {
    return
  }
  const titles = workflow.phases.map((phase) => phase.title)
  for (const { meta } of sidecars) {
    const title = meta.workflowPhase
    if (
      title !== undefined &&
      !titles.includes(title) &&
      titles.length < AGENT_STATUS_MAX_WORKFLOW_PHASES
    ) {
      titles.push(title)
    }
  }
  if (titles.length > workflow.phases.length) {
    workflow.phases = titles.map((title) => ({ title }))
    workflow.phasesDerived = true
  }
}

/** Why: the run directory is the authority on membership; a restart leaves rows unlinked or pointing at a vanished workflow. */
function claimRosterRow(
  row: TrackedClaudeSubagent,
  workflow: TrackedClaudeWorkflow,
  meta: RunAgentSidecar['meta'],
  phaseIndex: number
): void {
  if (row.workflowId !== workflow.id) {
    row.workflowId = workflow.id
    // Why: a phase index from the old run would point at the wrong phase of this one.
    delete row.phaseIndex
  }
  if (meta.description !== undefined && (!row.description || row.descriptionSource === 'spawn')) {
    row.description = meta.description
    row.descriptionSource = 'meta'
  }
  if (phaseIndex !== -1) {
    row.phaseIndex = phaseIndex
  }
  if (!row.model && meta.model !== undefined) {
    row.model = meta.model
  }
}

function buildRunAgents(
  workflow: TrackedClaudeWorkflow,
  sidecars: RunAgentSidecar[],
  roster: ClaudeSubagentRoster | undefined
): AgentWorkflowAgentSnapshot[] {
  deriveWorkflowPhases(workflow, sidecars)
  const previous = new Map(workflow.agents?.map((agent) => [agent.id, agent.state]))
  return sidecars.map(({ id, meta }) => {
    const row = roster?.get(id)
    if (row !== undefined && row.state !== 'idle') {
      noteClaudeWorkflowAgentSeen(workflow, id)
    }
    // Why: `finished` is a bonus signal, not a requirement — older or newer Claude may not write it.
    // Why: once done, an agent stays done even if the bounded seen set evicted it; only a live roster row revives it.
    const running =
      meta.finished !== true &&
      (row?.state === 'working' ||
        (workflow.seenAgentIds?.has(id) !== true && previous.get(id) !== 'done'))
    const phaseIndex = workflow.phases.findIndex((phase) => phase.title === meta.workflowPhase)
    if (row !== undefined) {
      claimRosterRow(row, workflow, meta, phaseIndex)
    }
    return {
      id,
      label: meta.description ?? id,
      ...(phaseIndex !== -1 ? { phaseIndex } : {}),
      ...(meta.model !== undefined ? { model: meta.model } : {}),
      state: running ? ('running' as const) : ('done' as const)
    }
  })
}

/** SubagentStop: the agent is finished whether or not it is linked or listed yet. */
export function markClaudeWorkflowAgentStopped(
  workflow: TrackedClaudeWorkflow,
  agentId: string
): void {
  noteClaudeWorkflowAgentSeen(workflow, agentId)
  const agent = workflow.agents?.find((candidate) => candidate.id === agentId)
  if (agent) {
    agent.state = 'done'
  }
}

/** Rescans the run directory (throttled while running, once more when finished). Never throws. */
export function refreshClaudeWorkflowAgents(
  workflow: TrackedClaudeWorkflow,
  transcriptPath: unknown,
  roster: ClaudeSubagentRoster | undefined,
  now: number
): void {
  const runDir = claudeWorkflowRunDir(transcriptPath, workflow.runId)
  if (runDir === null) {
    return
  }
  // Why: usage reads are async and self-throttled; the hook path only starts them.
  refreshClaudeWorkflowUsage(workflow, runDir, now, CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS)
  const finished = workflow.state !== 'running'
  if (finished ? workflow.agentsFinalScanned === true : isThrottled(workflow, now)) {
    return
  }
  workflow.agentsScannedAt = now
  const sidecars = readRunSidecars(runDir)
  const agents = sidecars ? buildRunAgents(workflow, sidecars, roster) : workflow.agents
  if (finished) {
    workflow.agentsFinalScanned = true
    // A finished run has no running agents, whatever the sidecars say.
    workflow.agents = agents?.map((agent) => ({ ...agent, state: 'done' as const }))
  } else {
    workflow.agents = agents && agents.length > 0 ? agents : undefined
  }
  if (workflow.agents?.length === 0) {
    delete workflow.agents
  }
}

function isThrottled(workflow: TrackedClaudeWorkflow, now: number): boolean {
  const last = workflow.agentsScannedAt
  return last !== undefined && now >= last && now - last < CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS
}

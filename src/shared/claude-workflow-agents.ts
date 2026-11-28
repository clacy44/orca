// Per-run agent list for a Claude workflow, read from the run directory's
// sidecars (`<session dir>/subagents/workflows/<runId>/agent-<id>.meta.json`).
// Finished workflow agents leave the live roster, so the directory is the only
// place the whole run stays visible.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  AGENT_STATUS_MAX_WORKFLOW_AGENTS,
  type AgentWorkflowAgentSnapshot
} from './agent-status-workflows'
import type { ClaudeSubagentRoster } from './claude-subagent-roster'
import { claudeWorkflowRunDir, readClaudeSidecarMeta } from './claude-subagent-spawn-details'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

export const CLAUDE_WORKFLOW_AGENT_SCAN_INTERVAL_MS = 5000
const SIDECAR_FILE = /^agent-([A-Za-z0-9_-]{1,64})\.meta\.json$/

/** Records an agent seen live, so its later absence from the roster reads as finished. */
export function noteClaudeWorkflowAgentSeen(
  workflow: TrackedClaudeWorkflow,
  agentId: string
): void {
  const seen = (workflow.seenAgentIds ??= new Set())
  if (seen.size < AGENT_STATUS_MAX_WORKFLOW_AGENTS * 2) {
    seen.add(agentId)
  }
}

function readRunAgents(
  runDir: string,
  workflow: TrackedClaudeWorkflow,
  roster: ClaudeSubagentRoster | undefined
): AgentWorkflowAgentSnapshot[] | null {
  let names: string[]
  try {
    names = readdirSync(runDir)
  } catch {
    return null
  }
  const files = names
    .filter((name) => SIDECAR_FILE.test(name))
    .sort()
    .slice(0, AGENT_STATUS_MAX_WORKFLOW_AGENTS)
  const agents: AgentWorkflowAgentSnapshot[] = []
  for (const file of files) {
    const id = SIDECAR_FILE.exec(file)?.[1]
    let meta: ReturnType<typeof readClaudeSidecarMeta>
    try {
      meta = readClaudeSidecarMeta(join(runDir, file))
    } catch {
      continue
    }
    if (id === undefined || meta === null) {
      continue
    }
    const row = roster?.get(id)
    if (row !== undefined && row.state !== 'idle') {
      noteClaudeWorkflowAgentSeen(workflow, id)
    }
    // Why: `finished` is a bonus signal, not a requirement — older or newer Claude may not write it.
    const running =
      meta.finished !== true &&
      (row?.state === 'working' || workflow.seenAgentIds?.has(id) !== true)
    const phaseIndex = workflow.phases.findIndex((phase) => phase.title === meta.workflowPhase)
    agents.push({
      id,
      label: meta.description ?? id,
      ...(phaseIndex !== -1 ? { phaseIndex } : {}),
      ...(meta.model !== undefined ? { model: meta.model } : {}),
      state: running ? 'running' : 'done'
    })
  }
  return agents
}

/** Rescans the run directory (throttled while running, once more when finished). Never throws. */
export function refreshClaudeWorkflowAgents(
  workflow: TrackedClaudeWorkflow,
  transcriptPath: unknown,
  roster: ClaudeSubagentRoster | undefined,
  now: number
): void {
  const finished = workflow.state !== 'running'
  if (finished ? workflow.agentsFinalScanned === true : isThrottled(workflow, now)) {
    return
  }
  const runDir = claudeWorkflowRunDir(transcriptPath, workflow.runId)
  if (runDir === null) {
    return
  }
  workflow.agentsScannedAt = now
  const agents = readRunAgents(runDir, workflow, roster) ?? workflow.agents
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

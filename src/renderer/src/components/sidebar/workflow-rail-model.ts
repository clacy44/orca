import type { AgentWorkflowSnapshot } from '../../../../shared/agent-status-workflows'

export type WorkflowRailTickState = 'done' | 'running' | 'pending' | 'failed'
export type WorkflowRailTone = 'muted' | 'danger'

export type WorkflowRailTick = {
  state: WorkflowRailTickState
  /** True on the first tick of every phase group after the first. */
  gapBefore: boolean
}

export type WorkflowRail = {
  ticks: WorkflowRailTick[]
  phaseText: string
  tone: WorkflowRailTone
}

/** The slice of a workflow agent the rail needs. */
export type WorkflowRailAgent = {
  state: 'running' | 'done'
  phaseIndex?: number
}

type PhaseGroup = {
  /** Index into the workflow's phases; undefined for the trailing unphased group. */
  phaseIndex: number | undefined
  agents: WorkflowRailAgent[]
}

function groupAgentsByPhase(
  agents: readonly WorkflowRailAgent[],
  phaseCount: number
): PhaseGroup[] {
  const byPhase = new Map<number, WorkflowRailAgent[]>()
  const unphased: WorkflowRailAgent[] = []
  for (const agent of agents) {
    const index = agent.phaseIndex
    // Why: an index past the declared phases has no title to show, so it joins the unphased group.
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= phaseCount) {
      unphased.push(agent)
      continue
    }
    const group = byPhase.get(index)
    if (group) {
      group.push(agent)
    } else {
      byPhase.set(index, [agent])
    }
  }
  const groups: PhaseGroup[] = [...byPhase.entries()]
    .sort(([a], [b]) => a - b)
    .map(([phaseIndex, groupAgents]) => ({ phaseIndex, agents: groupAgents }))
  if (unphased.length > 0) {
    groups.push({ phaseIndex: undefined, agents: unphased })
  }
  return groups
}

function isRunning(agent: WorkflowRailAgent): boolean {
  return agent.state === 'running'
}

function describeCurrentPhase(workflow: AgentWorkflowSnapshot, groups: PhaseGroup[]): string {
  const group = groups.find((candidate) => candidate.agents.some(isRunning)) ?? groups.at(-1)
  // Why: the run label already says "Starting"; a second line would repeat it.
  if (!group) {
    return ''
  }
  const done = group.agents.filter((agent) => !isRunning(agent)).length
  if (group.phaseIndex === undefined) {
    return `Agents ${done} of ${group.agents.length} done`
  }
  const title = workflow.phases[group.phaseIndex]?.title.trim() || `Phase ${group.phaseIndex + 1}`
  const base = `${title} ${done} of ${group.agents.length} done`
  return workflow.phases.length > 1
    ? `${base}, phase ${group.phaseIndex + 1} of ${workflow.phases.length}`
    : base
}

/**
 * One tick per agent of a run, grouped by phase in phase order, plus the
 * one-line progress text beside the rail.
 */
export function buildWorkflowRail(
  workflow: AgentWorkflowSnapshot,
  agents: readonly WorkflowRailAgent[]
): WorkflowRail {
  const failed = workflow.state === 'failed'
  const groups = groupAgentsByPhase(agents, workflow.phases.length)
  const ticks: WorkflowRailTick[] = groups.flatMap((group, groupIndex) =>
    group.agents.map((agent, agentIndex) => ({
      // Why: a failed run's unfinished agents will never finish, so they read as failed.
      state: isRunning(agent) ? (failed ? 'failed' : 'running') : 'done',
      gapBefore: groupIndex > 0 && agentIndex === 0
    }))
  )
  return {
    ticks,
    phaseText: describeCurrentPhase(workflow, groups),
    tone: failed ? 'danger' : 'muted'
  }
}

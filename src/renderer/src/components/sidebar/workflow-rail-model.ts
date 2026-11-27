import type { AgentSubagentState } from '../../../../shared/agent-status-types'
import type { AgentWorkflowSnapshot } from '../../../../shared/agent-status-workflows'

export type WorkflowRailTickState = 'done' | 'running' | 'pending' | 'failed'
export type WorkflowRailTone = 'muted' | 'success' | 'danger'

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

/** The slice of a workflow-linked agent the rail needs. */
export type WorkflowRailAgent = {
  state: AgentSubagentState
  phaseIndex?: number
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

type PhaseGroup = {
  /** Index into the workflow's phases; undefined for the trailing unassigned group. */
  phaseIndex: number | undefined
  agents: WorkflowRailAgent[]
}

function groupAgentsByPhase(
  agents: readonly WorkflowRailAgent[],
  phaseCount: number
): PhaseGroup[] {
  const byPhase = new Map<number, WorkflowRailAgent[]>()
  const unassigned: WorkflowRailAgent[] = []
  for (const agent of agents) {
    const index = agent.phaseIndex
    // Why: an index past the declared phases has no title to show, so it joins the unphased group.
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= phaseCount) {
      unassigned.push(agent)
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
  if (unassigned.length > 0) {
    groups.push({ phaseIndex: undefined, agents: unassigned })
  }
  return groups
}

function isDone(agent: WorkflowRailAgent): boolean {
  return agent.state === 'idle'
}

function tickState(agent: WorkflowRailAgent, workflowFailed: boolean): WorkflowRailTickState {
  if (isDone(agent)) {
    return 'done'
  }
  // Why: a failed workflow's unfinished agents will never finish, so they read as failed.
  return workflowFailed ? 'failed' : 'running'
}

function describeCurrentPhase(workflow: AgentWorkflowSnapshot, groups: PhaseGroup[]): string {
  const current = groups.find((group) => group.agents.some((agent) => !isDone(agent)))
  const group = current ?? groups.at(-1)
  if (!group) {
    return ''
  }
  const done = group.agents.filter(isDone).length
  if (group.phaseIndex === undefined) {
    return `Agents ${done}/${group.agents.length}`
  }
  const title = workflow.phases[group.phaseIndex]?.title.trim() || `Phase ${group.phaseIndex + 1}`
  const base = `${title} ${done}/${group.agents.length}`
  return workflow.phases.length > 1
    ? `${base}, phase ${group.phaseIndex + 1} of ${workflow.phases.length}`
    : base
}

/**
 * One tick per workflow-linked agent, grouped by phase in phase order, plus the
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
      state: tickState(agent, failed),
      gapBefore: groupIndex > 0 && agentIndex === 0
    }))
  )
  const agentCount = agents.length

  if (workflow.state === 'done') {
    return {
      ticks,
      phaseText: agentCount > 0 ? `Done, ${plural(agentCount, 'agent', 'agents')}` : 'Done',
      tone: 'success'
    }
  }
  if (failed) {
    return {
      ticks,
      phaseText: agentCount > 0 ? `Failed, ${plural(agentCount, 'agent', 'agents')}` : 'Failed',
      tone: 'danger'
    }
  }
  if (agentCount === 0) {
    return {
      ticks,
      phaseText:
        workflow.phases.length > 0 ? plural(workflow.phases.length, 'phase', 'phases') : 'Starting',
      tone: 'muted'
    }
  }
  return { ticks, phaseText: describeCurrentPhase(workflow, groups), tone: 'muted' }
}

import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import type {
  AgentWorkflowAgentSnapshot,
  AgentWorkflowSnapshot
} from '../../../../shared/agent-status-workflows'
import type { AgentSubagentSnapshot } from '../../../../shared/agent-status-types'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { clean, formatShortAge, subagentIdOf, toHelper } from './chair-block-helpers'
import { getAgentDotState } from './worktree-card-agent-summary'
import { buildWorkflowRail, type WorkflowRail } from './workflow-rail-model'

export const FINISHED_RUN_WINDOW_LABEL = 'in the last 15 minutes'

export type ChairWorkflowRunModel = {
  id: string
  label: string
  age: string
  /** "4.2M tok" for the whole run; absent until its transcripts are read. */
  tokens?: string
  rail: WorkflowRail
  /** A live roster child of this run waits on the user. */
  needsYou: boolean
}

export type ChairFinishedRunModel = {
  id: string
  label: string
  age: string
  tokens?: string
  failed: boolean
}

export type ChairWorkflowGroupModel = {
  name: string
  /** "4 running, 3 done" with zero parts omitted. */
  countText: string
  /** Runs of this group with a live child waiting on the user. */
  needsYou: number
  runs: ChairWorkflowRunModel[]
  finished: ChairFinishedRunModel[]
  finishedLabel: string
}

const MAX_LABELLED_AGENTS = 2
const FINISHED_RUN_WINDOW_MS = 15 * 60_000
const STARTING_WINDOW_MS = 60_000

function endedLabel(workflow: AgentWorkflowSnapshot): string {
  return workflow.state === 'running' ? '' : workflow.state === 'failed' ? 'Failed' : 'Finished'
}

function runLabel(
  workflow: AgentWorkflowSnapshot,
  agents: readonly RunAgent[],
  now: number
): string {
  const running = agents.filter((agent) => agent.state === 'running' && agent.label.length > 0)
  if (running.length > 0) {
    const shown = running.slice(0, MAX_LABELLED_AGENTS).map((agent) => agent.label)
    const extra = running.length - shown.length
    return extra > 0 ? `${shown.join(', ')} +${extra}` : shown.join(', ')
  }
  return (
    agents.findLast((agent) => agent.label.length > 0)?.label ||
    clean(workflow.taskDescription) ||
    endedLabel(workflow) ||
    // Why: a run that has been up a while is not "starting", even before its agents are listed.
    (now - workflow.startedAt < STARTING_WINDOW_MS ? 'Starting' : 'Running')
  )
}

type RunAgent = Pick<AgentWorkflowAgentSnapshot, 'label' | 'state' | 'phaseIndex'>

function runAgents(
  workflow: AgentWorkflowSnapshot,
  linked: readonly DashboardAgentRow[],
  snapshotsById: ReadonlyMap<string, AgentSubagentSnapshot>,
  now: number
): RunAgent[] {
  if (workflow.agents?.length) {
    return workflow.agents.map((agent) => ({
      label: clean(agent.label),
      state: agent.state,
      phaseIndex: agent.phaseIndex
    }))
  }
  // Why: runs whose directory has not been read yet still show their live roster children.
  return linked.map((row) => {
    const id = subagentIdOf(row)
    const snapshot = id ? snapshotsById.get(id) : undefined
    return {
      label: toHelper(row, snapshot, now).task,
      state: row.state === 'idle' ? 'done' : 'running',
      phaseIndex: snapshot?.phaseIndex
    }
  })
}

function runTokens(workflow: AgentWorkflowSnapshot): Pick<ChairWorkflowRunModel, 'tokens'> {
  const total = (workflow.usage?.input ?? 0) + (workflow.usage?.output ?? 0)
  return total > 0 ? { tokens: `${formatCompactTokenCount(total)} tok` } : {}
}

function countText(running: number, done: number, failed: number): string {
  const parts: string[] = []
  if (running > 0) {
    parts.push(`${running} running`)
  }
  if (done > 0) {
    parts.push(`${done} done`)
  }
  if (failed > 0) {
    parts.push(`${failed} failed`)
  }
  return parts.join(', ')
}

export function buildWorkflowGroups(args: {
  workflows: readonly AgentWorkflowSnapshot[]
  linkedByWorkflowId: ReadonlyMap<string, readonly DashboardAgentRow[]>
  snapshotsById: ReadonlyMap<string, AgentSubagentSnapshot>
  now: number
}): ChairWorkflowGroupModel[] {
  const { workflows, linkedByWorkflowId, snapshotsById, now } = args
  const byName = new Map<string, AgentWorkflowSnapshot[]>()
  for (const workflow of workflows) {
    byName.set(workflow.name, [...(byName.get(workflow.name) ?? []), workflow])
  }
  const earliestStart = new Map(
    [...byName.entries()].map(([name, members]) => [
      name,
      Math.min(...members.map((w) => w.startedAt))
    ])
  )
  const groups = [...byName.entries()].map(([name, members]): ChairWorkflowGroupModel => {
    const live = members
      .filter((w) => w.state === 'running')
      .sort((a, b) => a.startedAt - b.startedAt)
    const ended = members
      // Why: the data layer prunes only on the next lead event, so a quiet chair can still hold older runs.
      .filter(
        (w) => w.state !== 'running' && now - (w.endedAt ?? w.startedAt) <= FINISHED_RUN_WINDOW_MS
      )
      .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
    const runs = live.map((workflow): ChairWorkflowRunModel => {
      const linked = linkedByWorkflowId.get(workflow.id) ?? []
      const agents = runAgents(workflow, linked, snapshotsById, now)
      return {
        id: workflow.id,
        label: runLabel(workflow, agents, now),
        age: formatShortAge(workflow.startedAt, now),
        ...runTokens(workflow),
        rail: buildWorkflowRail(workflow, agents),
        needsYou: linked.some((row) => {
          const dot = getAgentDotState(row)
          return dot === 'waiting' || dot === 'blocked'
        })
      }
    })
    const finished = ended.map(
      (workflow): ChairFinishedRunModel => ({
        id: workflow.id,
        label: runLabel(
          workflow,
          runAgents(workflow, linkedByWorkflowId.get(workflow.id) ?? [], snapshotsById, now),
          now
        ),
        age: formatShortAge(workflow.endedAt ?? workflow.startedAt, now),
        ...runTokens(workflow),
        failed: workflow.state === 'failed'
      })
    )
    const failedCount = finished.filter((run) => run.failed).length
    return {
      name,
      needsYou: runs.filter((run) => run.needsYou).length,
      countText: countText(runs.length, finished.length - failedCount, failedCount),
      runs,
      finished,
      finishedLabel: `${finished.length} finished ${FINISHED_RUN_WINDOW_LABEL}`
    }
  })
  // Why: live groups first, then oldest start, then name, so groups keep their place as snapshot order changes.
  const startOf = (group: ChairWorkflowGroupModel): number =>
    earliestStart.get(group.name) ?? Number.MAX_SAFE_INTEGER
  return groups
    .filter((group) => group.runs.length > 0 || group.finished.length > 0)
    .sort(
      (a, b) =>
        Number(b.runs.length > 0) - Number(a.runs.length > 0) ||
        startOf(a) - startOf(b) ||
        a.name.localeCompare(b.name)
    )
}

export function countRunningRuns(groups: readonly ChairWorkflowGroupModel[]): number {
  return groups.reduce((sum, group) => sum + group.runs.length, 0)
}

export function countFinishedRuns(groups: readonly ChairWorkflowGroupModel[]): number {
  return groups.reduce((sum, group) => sum + group.finished.length, 0)
}

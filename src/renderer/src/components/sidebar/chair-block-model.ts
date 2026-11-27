import type { AgentDotState } from '@/components/AgentStateDot'
import { agentStateLabel } from '@/components/AgentStateDot'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { lastEnteredDoneAt } from '@/components/dashboard/agent-finished-timestamp'
import { getAgentRowPrimaryText } from '@/lib/agent-row-primary-text'
import type { AgentSubagentSnapshot } from '../../../../shared/agent-status-types'
import type { AgentWorkflowSnapshot } from '../../../../shared/agent-status-workflows'
import { getAgentDotState } from './worktree-card-agent-summary'
import { buildWorkflowRail, type WorkflowRail } from './workflow-rail-model'

export type ChairNowTone = 'muted' | 'attention'

export type ChairHelperModel = {
  key: string
  task: string
  agentType: string
  model: string
  age: string
  state: 'running' | 'done'
}

export type ChairWorkflowModel = {
  id: string
  name: string
  description: string
  age: string
  rail: WorkflowRail
  agents: ChairHelperModel[]
}

export type ChairBackgroundModel = {
  key: string
  label: string
  kind: string
  age: string
}

export type ChairBlockModel = {
  name: string
  age: string
  dot: AgentDotState
  now: { text: string; tone: ChairNowTone }
  summary: string
  workflows: ChairWorkflowModel[]
  running: ChairHelperModel[]
  finished: ChairHelperModel[]
  background: ChairBackgroundModel[]
  /** Non-subagent children (spawned agent panes); the view renders each as its own block. */
  nested: DashboardAgentRow[]
  canDismiss: boolean
}

const SUBAGENT_TASK_ID_PREFIX = 'subagent:'
const SUBAGENT_NAME_FROM_ID = /^a(.+)-[0-9a-f]{4,}$/i

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export const runningHelpersLabel = (count: number): string =>
  `${plural(count, 'helper', 'helpers')} running`
export const finishedHelpersLabel = (count: number): string => `${count} finished`
export const backgroundCommandsLabel = (count: number): string =>
  plural(count, 'background command', 'background commands')

export function formatShortAge(ts: number, now: number): string {
  if (ts <= 0) {
    return ''
  }
  const delta = now - ts
  if (delta < 60_000) {
    return 'now'
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

function clean(value: string | undefined): string {
  return value?.trim() ?? ''
}

function subagentIdOf(row: DashboardAgentRow): string | undefined {
  const taskId = row.entry.orchestration?.taskId
  return taskId?.startsWith(SUBAGENT_TASK_ID_PREFIX)
    ? taskId.slice(SUBAGENT_TASK_ID_PREFIX.length)
    : undefined
}

function helperTask(id: string | undefined, description: string, agentType: string): string {
  if (description) {
    return description
  }
  const parsed = id ? SUBAGENT_NAME_FROM_ID.exec(id)?.[1]?.trim() : undefined
  return parsed || agentType || 'Helper'
}

function toHelper(
  row: DashboardAgentRow,
  snapshot: AgentSubagentSnapshot | undefined,
  now: number
): ChairHelperModel {
  const id = snapshot?.id ?? subagentIdOf(row)
  const rawType = clean(snapshot?.agentType) || (row.agentType === 'unknown' ? '' : row.agentType)
  const description = clean(snapshot?.description) || clean(row.entry.orchestration?.displayName)
  return {
    key: row.paneKey,
    task: helperTask(id, description, rawType),
    agentType: rawType,
    model: clean(snapshot?.model) || clean(row.entry.model),
    age: formatShortAge(row.startedAt, now),
    state: row.state === 'idle' ? 'done' : 'running'
  }
}

function toolSummary(entry: DashboardAgentRow['entry']): string {
  const toolName = clean(entry.toolName)
  const toolInput = clean(entry.toolInput)
  return toolName && toolInput ? `${toolName}: ${toolInput}` : toolName
}

function describeNow(
  chair: DashboardAgentRow,
  primary: string,
  counts: { helpers: number; openWork: number }
): ChairBlockModel['now'] {
  const entry = chair.entry
  const lastMessage = clean(entry.lastAssistantMessage)
  const tool = toolSummary(entry)
  if (entry.interrupted === true) {
    return { text: 'Interrupted by user', tone: 'muted' }
  }
  if (chair.state === 'waiting' || chair.state === 'blocked') {
    const fallback = chair.state === 'waiting' ? 'a reply' : 'a decision'
    const reason = tool ? `${chair.state === 'blocked' ? 'allow ' : ''}${tool}` : lastMessage
    return { text: `Needs you: ${reason || fallback}`, tone: 'attention' }
  }
  if (chair.state === 'working') {
    return { text: tool ? `Running ${tool}` : lastMessage || primary || 'Working', tone: 'muted' }
  }
  if (chair.state === 'done') {
    if (lastMessage) {
      return { text: lastMessage, tone: 'muted' }
    }
    if (counts.openWork > 0) {
      return { text: `Finished its turn, ${counts.openWork} still running`, tone: 'muted' }
    }
    return {
      text:
        counts.helpers > 0
          ? `Finished: ${plural(counts.helpers, 'helper', 'helpers')}, no open work`
          : 'Finished',
      tone: 'muted'
    }
  }
  return { text: lastMessage || primary || agentStateLabel('idle'), tone: 'muted' }
}

function describeSummary(counts: {
  workflows: number
  running: number
  finished: number
  background: number
}): string {
  const parts: string[] = []
  if (counts.workflows > 0) {
    parts.push(plural(counts.workflows, 'workflow', 'workflows'))
  }
  if (counts.running > 0) {
    parts.push(runningHelpersLabel(counts.running))
  }
  if (counts.finished > 0) {
    parts.push(finishedHelpersLabel(counts.finished))
  }
  if (counts.background > 0) {
    parts.push(backgroundCommandsLabel(counts.background))
  }
  return parts.join(', ')
}

function sortWorkflows(workflows: readonly AgentWorkflowSnapshot[]): AgentWorkflowSnapshot[] {
  return [...workflows].sort((a, b) => {
    const aRunning = a.state === 'running' ? 0 : 1
    const bRunning = b.state === 'running' ? 0 : 1
    return aRunning - bRunning || a.startedAt - b.startedAt
  })
}

function byStartedAt<T extends { startedAt: number }>(a: T, b: T): number {
  return a.startedAt - b.startedAt
}

export function buildChairBlockModel(args: {
  chair: DashboardAgentRow
  children: readonly DashboardAgentRow[]
  conversationName: string | null
  now: number
}): ChairBlockModel {
  const { chair, children, conversationName, now } = args
  const snapshotsById = new Map((chair.entry.subagents ?? []).map((s) => [s.id, s]))
  const workflowSnapshots = chair.entry.workflows ?? []
  const workflowIds = new Set(workflowSnapshots.map((w) => w.id))

  const running: DashboardAgentRow[] = []
  const finished: DashboardAgentRow[] = []
  const linked = new Map<string, DashboardAgentRow[]>()
  const nested: DashboardAgentRow[] = []
  for (const child of children) {
    if (child.rowSource !== 'subagent') {
      nested.push(child)
      continue
    }
    const id = subagentIdOf(child)
    const workflowId = id ? snapshotsById.get(id)?.workflowId : undefined
    if (workflowId && workflowIds.has(workflowId)) {
      linked.set(workflowId, [...(linked.get(workflowId) ?? []), child])
    } else {
      ;(child.state === 'idle' ? finished : running).push(child)
    }
  }

  const helperOf = (row: DashboardAgentRow): ChairHelperModel => {
    const id = subagentIdOf(row)
    return toHelper(row, id ? snapshotsById.get(id) : undefined, now)
  }
  const workflows: ChairWorkflowModel[] = sortWorkflows(workflowSnapshots).map((workflow) => {
    const rows = [...(linked.get(workflow.id) ?? [])].sort(byStartedAt)
    const rail = buildWorkflowRail(
      workflow,
      rows.map((row) => {
        const id = subagentIdOf(row)
        const snapshot = id ? snapshotsById.get(id) : undefined
        return {
          state: row.state === 'idle' ? 'idle' : 'working',
          phaseIndex: snapshot?.phaseIndex
        }
      })
    )
    const ended = workflow.state !== 'running' && workflow.endedAt !== undefined
    return {
      id: workflow.id,
      name: workflow.name,
      description: clean(workflow.description),
      age: formatShortAge(ended ? (workflow.endedAt ?? 0) : workflow.startedAt, now),
      rail,
      agents: rows.map(helperOf)
    }
  })

  const runningHelpers = running.sort(byStartedAt).map(helperOf)
  const finishedHelpers = finished.sort(byStartedAt).map(helperOf)
  const background: ChairBackgroundModel[] = [...(chair.entry.backgroundCommands ?? [])]
    .sort(byStartedAt)
    .map((command) => ({
      key: command.id,
      label: command.label,
      kind: command.kind,
      age: formatShortAge(command.startedAt, now)
    }))

  const primary = conversationName ?? getAgentRowPrimaryText(chair.entry)
  const doneAt = lastEnteredDoneAt(chair)
  const startedAt = chair.startedAt > 0 ? chair.startedAt : chair.entry.stateStartedAt
  const subagentCount = children.length - nested.length
  const openWork =
    runningHelpers.length +
    workflowSnapshots.filter((w) => w.state === 'running').length +
    background.length
  return {
    name: primary || agentStateLabel(getAgentDotState(chair)),
    age: formatShortAge(doneAt ?? startedAt, now),
    dot: getAgentDotState(chair),
    // Why: without a conversation name the prompt already is the title, so repeating it adds nothing.
    now: describeNow(chair, conversationName ? getAgentRowPrimaryText(chair.entry) : '', {
      helpers: subagentCount,
      openWork
    }),
    summary: describeSummary({
      workflows: workflows.length,
      running: runningHelpers.length,
      finished: finishedHelpers.length,
      background: background.length
    }),
    workflows,
    running: runningHelpers,
    finished: finishedHelpers,
    background,
    nested,
    canDismiss: chair.rowSource === 'retained'
  }
}

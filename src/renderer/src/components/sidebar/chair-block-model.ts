import type { AgentDotState } from '@/components/AgentStateDot'
import { agentStateLabel } from '@/components/AgentStateDot'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { lastEnteredDoneAt } from '@/components/dashboard/agent-finished-timestamp'
import { getAgentRowPrimaryText } from '@/lib/agent-row-primary-text'
import { getAgentDotState } from './worktree-card-agent-summary'
import {
  buildWorkflowGroups,
  countFinishedRuns,
  countRunningRuns,
  type ChairWorkflowGroupModel
} from './workflow-group-model'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { describeBackgroundCommand } from '../../../../shared/background-command-description'
import {
  clean,
  formatShortAge,
  subagentIdOf,
  toHelper,
  type ChairHelperModel
} from './chair-block-helpers'
import { plural, countNeedsYou, describeSummary, needsYouLabel } from './chair-block-summary'

export type { ChairHelperModel } from './chair-block-helpers'

export type ChairNowTone = 'muted' | 'attention'

/** Live context size at or above which the header turns amber. */
export const CHAIR_CONTEXT_WARN_TOKENS = 450_000

export type ChairBackgroundModel = {
  key: string
  /** Readable title from the command's description or script name. */
  title: string
  context?: string
  /** The full (already redacted) command, else the label; shown on hover. */
  full: string
  age: string
}

export type ChairBlockModel = {
  name: string
  age: string
  dot: AgentDotState
  /** "ctx 312k"; absent when the pane reports no context (SSH, WSL, user-owned statusline). */
  context?: { text: string; warn: boolean }
  now: { text: string; tone: ChairNowTone }
  summary: string
  /** Leading "N needs you" part of `summary`, or '' when nothing waits on the user. */
  summaryAttention: string
  workflowGroups: ChairWorkflowGroupModel[]
  running: ChairHelperModel[]
  finished: ChairHelperModel[]
  background: ChairBackgroundModel[]
  /** Non-subagent children (spawned agent panes); the view renders each as its own block. */
  nested: DashboardAgentRow[]
  canDismiss: boolean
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

function byStartedAt<T extends { startedAt: number }>(a: T, b: T): number {
  return a.startedAt - b.startedAt
}

export function buildChairBlockModel(args: {
  chair: DashboardAgentRow
  children: readonly DashboardAgentRow[]
  conversationName: string | null
  now: number
  /** Lets the summary count attention in rows below the direct children. */
  childrenByParentPaneKey?: ReadonlyMap<string, readonly DashboardAgentRow[]>
}): ChairBlockModel {
  const { chair, children, conversationName, now, childrenByParentPaneKey } = args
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
  const workflowGroups = buildWorkflowGroups({
    workflows: workflowSnapshots,
    linkedByWorkflowId: linked,
    snapshotsById,
    now
  })
  const runningRuns = countRunningRuns(workflowGroups)

  const runningHelpers = running.sort(byStartedAt).map(helperOf)
  const finishedHelpers = finished.sort(byStartedAt).map(helperOf)
  const background: ChairBackgroundModel[] = [...(chair.entry.backgroundCommands ?? [])]
    .sort((a, b) => b.startedAt - a.startedAt)
    .map((command) => {
      const { title, context } = describeBackgroundCommand({
        description: command.description,
        command: command.command,
        kind: command.kind
      })
      return {
        key: command.id,
        title,
        ...(context ? { context } : {}),
        full: clean(command.command) || command.label,
        age: formatShortAge(command.startedAt, now)
      }
    })

  const primary = conversationName ?? getAgentRowPrimaryText(chair.entry)
  const doneAt = lastEnteredDoneAt(chair)
  const startedAt = chair.startedAt > 0 ? chair.startedAt : chair.entry.stateStartedAt
  const subagentCount = children.length - nested.length
  const needsYou = countNeedsYou(
    [...nested, ...running, ...[...linked.values()].flat()],
    childrenByParentPaneKey,
    chair.paneKey
  )
  const openWork =
    runningHelpers.length +
    workflowSnapshots.filter((w) => w.state === 'running').length +
    background.length
  return {
    name: primary || agentStateLabel(getAgentDotState(chair)),
    age: formatShortAge(doneAt ?? startedAt, now),
    dot: getAgentDotState(chair),
    ...(chair.entry.context
      ? {
          context: {
            text: `ctx ${formatCompactTokenCount(chair.entry.context.tokens)}`,
            warn: chair.entry.context.tokens >= CHAIR_CONTEXT_WARN_TOKENS
          }
        }
      : {}),
    // Why: without a conversation name the prompt already is the title, so repeating it adds nothing.
    now: describeNow(chair, conversationName ? getAgentRowPrimaryText(chair.entry) : '', {
      helpers: subagentCount,
      openWork
    }),
    summary: describeSummary({
      needsYou,
      workflowsRunning: runningRuns,
      workflowsFinished: countFinishedRuns(workflowGroups),
      running: runningHelpers.length,
      nested: nested.length,
      finished: finishedHelpers.length,
      background: background.length
    }),
    summaryAttention: needsYou > 0 ? needsYouLabel(needsYou) : '',
    workflowGroups,
    running: runningHelpers,
    finished: finishedHelpers,
    background,
    nested,
    canDismiss: chair.rowSource === 'retained'
  }
}

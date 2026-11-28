import type { AgentDotState } from '@/components/AgentStateDot'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import type { AgentSubagentSnapshot } from '../../../../shared/agent-status-types'
import { getAgentDotState } from './worktree-card-agent-summary'

export type ChairHelperModel = {
  key: string
  task: string
  agentType: string
  model: string
  age: string
  /** Bucket: running covers working, blocked and waiting; done is idle. */
  state: 'running' | 'done'
  /** What the row's dot shows, so a blocked or waiting helper keeps its attention glyph. */
  dot: AgentDotState
}

const SUBAGENT_TASK_ID_PREFIX = 'subagent:'
const SUBAGENT_NAME_FROM_ID = /^a(.+)-[0-9a-f]{4,}$/i

/** The type line under a helper row; undefined when it would add nothing (empty, or the title itself). */
export function helperTypeLine(helper: ChairHelperModel): string | undefined {
  const type = helper.agentType.trim()
  return type === '' || type.toLowerCase() === helper.task.trim().toLowerCase()
    ? undefined
    : helper.agentType
}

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

export function clean(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function subagentIdOf(row: DashboardAgentRow): string | undefined {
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

export function toHelper(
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
    state: row.state === 'idle' ? 'done' : 'running',
    dot: getAgentDotState(row)
  }
}

import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import { getAgentDotState } from './worktree-card-agent-summary'

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export const runningHelpersLabel = (count: number): string =>
  `${plural(count, 'helper', 'helpers')} running`
export const finishedHelpersLabel = (count: number): string => `${count} finished`
export const backgroundCommandsLabel = (count: number): string =>
  plural(count, 'background command', 'background commands')

export const needsYouLabel = (count: number): string =>
  `${count} ${count === 1 ? 'needs' : 'need'} you`

/** Rows, and every row beneath them, that wait on the user (waiting or blocked). */
export function countNeedsYou(
  rows: readonly DashboardAgentRow[],
  childrenByParentPaneKey?: ReadonlyMap<string, readonly DashboardAgentRow[]>,
  /** The owning chair; a malformed loop back to it must not count it. */
  ownerPaneKey?: string
): number {
  const seen = new Set<string>(ownerPaneKey === undefined ? [] : [ownerPaneKey])
  const visit = (row: DashboardAgentRow): number => {
    if (seen.has(row.paneKey)) {
      return 0
    }
    seen.add(row.paneKey)
    const dot = getAgentDotState(row)
    const own = dot === 'waiting' || dot === 'blocked' ? 1 : 0
    return (childrenByParentPaneKey?.get(row.paneKey) ?? []).reduce(
      (sum, child) => sum + visit(child),
      own
    )
  }
  return rows.reduce((sum, row) => sum + visit(row), 0)
}

export function describeSummary(counts: {
  needsYou: number
  workflowsRunning: number
  running: number
  nested: number
  finished: number
  background: number
  workflowsFinished: number
}): string {
  const parts: string[] = []
  if (counts.needsYou > 0) {
    parts.push(needsYouLabel(counts.needsYou))
  }
  if (counts.workflowsRunning > 0) {
    parts.push(`${plural(counts.workflowsRunning, 'workflow', 'workflows')} running`)
  }
  if (counts.running > 0) {
    parts.push(runningHelpersLabel(counts.running))
  }
  if (counts.nested > 0) {
    parts.push(plural(counts.nested, 'agent', 'agents'))
  }
  if (counts.finished > 0) {
    parts.push(finishedHelpersLabel(counts.finished))
  }
  if (counts.background > 0) {
    parts.push(backgroundCommandsLabel(counts.background))
  }
  if (counts.workflowsFinished > 0) {
    parts.push(`${plural(counts.workflowsFinished, 'workflow', 'workflows')} finished`)
  }
  return parts.join(', ')
}

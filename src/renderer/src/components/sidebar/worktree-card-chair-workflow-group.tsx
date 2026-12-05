import React, { useCallback } from 'react'
import { ChevronRight } from 'lucide-react'
import { AgentStateDot } from '@/components/AgentStateDot'
import { cn } from '@/lib/utils'
import { stopActivationKeyPropagation } from './chair-block-key-handling'
import { needsYouLabel } from './chair-block-summary'
import type { ChairFinishedRunModel, ChairWorkflowGroupModel } from './workflow-group-model'
import type { WorkflowRailTickState, WorkflowRailTone } from './workflow-rail-model'

const TICK_CLASS: Record<WorkflowRailTickState, string> = {
  done: 'bg-workflow-accent',
  running: 'bg-workflow-accent/50',
  pending: 'bg-border',
  failed: 'bg-destructive'
}

const TONE_CLASS: Record<WorkflowRailTone, string> = {
  muted: 'text-muted-foreground',
  danger: 'text-destructive'
}

const TOGGLE_CLASS = cn(
  'rounded-sm text-left hover:bg-worktree-sidebar-accent/55 dark:hover:bg-worktree-sidebar-foreground/[0.035]',
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
)

type ToggleHandler = (e: React.MouseEvent<HTMLButtonElement>) => void

function useToggleHandler(onToggle: () => void): ToggleHandler {
  return useCallback(
    (e) => {
      e.preventDefault()
      e.stopPropagation()
      onToggle()
    },
    [onToggle]
  )
}

function FinishedRunRow({ run }: { run: ChairFinishedRunModel }): React.JSX.Element {
  return (
    <div
      className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 text-foreground/80"
      data-finished-run={run.failed ? 'failed' : 'done'}
      title={run.label}
    >
      <span className="flex items-center justify-center">
        {run.failed ? (
          <span className="block size-[9px] rounded-full bg-destructive" aria-hidden />
        ) : (
          <AgentStateDot state="done" size="sm" />
        )}
      </span>
      <span className="truncate">{run.label}</span>
      <span className="flex items-center gap-1.5 text-[10px] tabular-nums text-muted-foreground">
        {run.failed && <span className="text-destructive">Failed</span>}
        {run.tokens && <span data-run-tokens>{run.tokens}</span>}
        {run.age}
      </span>
    </div>
  )
}

type ChairWorkflowGroupProps = {
  group: ChairWorkflowGroupModel
  expanded: boolean
  finishedExpanded: boolean
  onToggle: () => void
  onToggleFinished: () => void
  /** Focuses the chair pane; runs have no pane of their own. */
  onActivate: () => void
}

/** One saved workflow, however many times it runs: header, live runs, folded finished runs. */
export function ChairWorkflowGroup({
  group,
  expanded,
  finishedExpanded,
  onToggle,
  onToggleFinished,
  onActivate
}: ChairWorkflowGroupProps): React.JSX.Element {
  const handleToggle = useToggleHandler(onToggle)
  const handleToggleFinished = useToggleHandler(onToggleFinished)
  return (
    <div className="flex flex-col gap-0.5" data-chair-workflow-group={group.name}>
      <button
        type="button"
        draggable={false}
        aria-expanded={expanded}
        onClick={handleToggle}
        onKeyDown={stopActivationKeyPropagation}
        onMouseDown={(e) => e.stopPropagation()}
        className={cn(
          TOGGLE_CLASS,
          'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 px-1 py-px'
        )}
      >
        <span className="flex items-center justify-center">
          <span className="block size-[7px] rotate-45 bg-workflow-accent" aria-hidden />
        </span>
        <span className="truncate text-workflow-accent">{group.name}</span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          {group.needsYou > 0 && (
            <span className="flex items-center gap-1 text-agent-question-text" data-group-needs-you>
              <AgentStateDot state="waiting" size="sm" />
              {needsYouLabel(group.needsYou)}
            </span>
          )}
          {group.countText}
          <ChevronRight
            className={cn('size-3 transition-transform duration-150', expanded && 'rotate-90')}
            aria-hidden
          />
        </span>
      </button>
      {expanded && (
        <div className="ml-6 flex flex-col gap-1 border-l border-workflow-accent/35 pl-2">
          {group.runs.map((run) => (
            <div
              key={run.id}
              className="grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-px rounded-sm worktree-agent-row-hover"
              data-workflow-run={run.id}
              onClick={(e) => {
                e.stopPropagation()
                onActivate()
              }}
            >
              <span className="flex min-w-0 items-center gap-1">
                {run.needsYou && <AgentStateDot state="waiting" size="sm" />}
                <span className="truncate" title={run.label}>
                  {run.label}
                </span>
              </span>
              <span className="flex items-center gap-1.5 text-[10px] tabular-nums text-muted-foreground">
                {run.tokens && <span data-run-tokens>{run.tokens}</span>}
                {run.age}
              </span>
              {(run.rail.ticks.length > 0 || run.rail.phaseText) && (
                <span className="flex min-w-0 items-center gap-2" data-workflow-rail>
                  {run.rail.ticks.length > 0 && (
                    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
                      {run.rail.ticks.map((tick, index) => (
                        <span
                          key={index}
                          data-tick={tick.state}
                          className={cn(
                            'block h-[5px] w-[10px] rounded-[1px]',
                            TICK_CLASS[tick.state],
                            tick.gapBefore && 'ml-1.5'
                          )}
                        />
                      ))}
                    </span>
                  )}
                  {run.rail.phaseText && (
                    <span className={cn('min-w-0 truncate text-[11px]', TONE_CLASS[run.rail.tone])}>
                      {run.rail.phaseText}
                    </span>
                  )}
                </span>
              )}
            </div>
          ))}
          {group.finished.length > 0 && (
            <>
              <button
                type="button"
                draggable={false}
                aria-expanded={finishedExpanded}
                onClick={handleToggleFinished}
                onKeyDown={stopActivationKeyPropagation}
                onMouseDown={(e) => e.stopPropagation()}
                className={cn(
                  TOGGLE_CLASS,
                  'flex items-center gap-1.5 py-px text-muted-foreground'
                )}
              >
                <ChevronRight
                  className={cn(
                    'size-3 shrink-0 transition-transform duration-150',
                    finishedExpanded && 'rotate-90'
                  )}
                  aria-hidden
                />
                <span className="truncate">{group.finishedLabel}</span>
              </button>
              {finishedExpanded &&
                group.finished.map((run) => <FinishedRunRow key={run.id} run={run} />)}
            </>
          )}
        </div>
      )}
    </div>
  )
}

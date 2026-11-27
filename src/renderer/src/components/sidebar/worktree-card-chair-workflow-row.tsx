import React, { useCallback } from 'react'
import { ChevronRight } from 'lucide-react'
import { AgentStateDot } from '@/components/AgentStateDot'
import { cn } from '@/lib/utils'
import { stopActivationKeyPropagation } from './chair-block-key-handling'
import type { ChairWorkflowModel } from './chair-block-model'
import type { WorkflowRailTickState, WorkflowRailTone } from './workflow-rail-model'

const TICK_CLASS: Record<WorkflowRailTickState, string> = {
  done: 'bg-workflow-accent',
  running: 'bg-workflow-accent/50',
  pending: 'bg-border',
  failed: 'bg-destructive'
}

const TONE_CLASS: Record<WorkflowRailTone, string> = {
  muted: 'text-muted-foreground',
  success: 'text-status-success',
  danger: 'text-destructive'
}

type ChairWorkflowRowProps = {
  workflow: ChairWorkflowModel
  expanded: boolean
  onToggle: () => void
  /** Focuses the chair pane; workflow agents have no pane of their own. */
  onActivate: () => void
}

export function ChairWorkflowRow({
  workflow,
  expanded,
  onToggle,
  onActivate
}: ChairWorkflowRowProps): React.JSX.Element {
  const handleToggle = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()
      onToggle()
    },
    [onToggle]
  )
  const { rail } = workflow
  return (
    <div className="flex flex-col gap-0.5" data-chair-workflow={workflow.id}>
      <button
        type="button"
        draggable={false}
        aria-expanded={expanded}
        onClick={handleToggle}
        onKeyDown={stopActivationKeyPropagation}
        onMouseDown={(e) => e.stopPropagation()}
        className={cn(
          'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-sm px-1 py-px text-left',
          'hover:bg-worktree-sidebar-accent/55 dark:hover:bg-worktree-sidebar-foreground/[0.035]',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
        )}
      >
        <span className="flex items-center justify-center">
          <span className="block size-[7px] rotate-45 bg-workflow-accent" aria-hidden />
        </span>
        <span className="truncate text-workflow-accent">{workflow.name}</span>
        <span className="flex items-center gap-1.5 text-[10px] tabular-nums text-muted-foreground">
          {workflow.age}
          <ChevronRight
            className={cn('size-3 transition-transform duration-150', expanded && 'rotate-90')}
            aria-hidden
          />
        </span>
      </button>
      <div className="flex items-center gap-2 pl-6 pr-1" data-workflow-rail>
        {rail.ticks.length > 0 && (
          <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
            {rail.ticks.map((tick, index) => (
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
        <span className={cn('min-w-0 truncate', TONE_CLASS[rail.tone])}>{rail.phaseText}</span>
      </div>
      {expanded && (
        <>
          {workflow.description && (
            <div className="px-1 pl-6 text-muted-foreground">{workflow.description}</div>
          )}
          {workflow.agents.length > 0 && (
            <div className="ml-6 flex flex-col gap-px border-l border-workflow-accent/35 pl-2">
              {workflow.agents.map((agent) => (
                <div
                  key={agent.key}
                  className="grid cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-sm py-px worktree-agent-row-hover"
                  data-workflow-agent={agent.state}
                  onClick={(e) => {
                    e.stopPropagation()
                    onActivate()
                  }}
                >
                  <span className="flex items-center justify-center">
                    <AgentStateDot
                      state={agent.state === 'running' ? 'working' : 'done'}
                      size="sm"
                    />
                  </span>
                  <span className="truncate text-foreground/90">{agent.task}</span>
                  {agent.model && (
                    <span className="max-w-24 truncate text-[10px] text-muted-foreground">
                      {agent.model}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

import React, { useCallback } from 'react'
import { ChevronRight, SquareTerminal } from 'lucide-react'
import { AgentStateDot } from '@/components/AgentStateDot'
import { cn } from '@/lib/utils'
import { helperTypeLine } from './chair-block-helpers'
import { stopActivationKeyPropagation } from './chair-block-key-handling'
import type { ChairBackgroundModel, ChairHelperModel } from './chair-block-model'
import {
  backgroundCommandsLabel,
  finishedHelpersLabel,
  runningHelpersLabel
} from './chair-block-summary'

const ROW_GRID = 'grid grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 px-1 py-px'

type SectionToggleProps = {
  label: string
  expanded: boolean
  onToggle: () => void
}

function SectionToggle({ label, expanded, onToggle }: SectionToggleProps): React.JSX.Element {
  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()
      onToggle()
    },
    [onToggle]
  )
  return (
    <button
      type="button"
      draggable={false}
      aria-expanded={expanded}
      onClick={handleClick}
      onKeyDown={stopActivationKeyPropagation}
      onMouseDown={(e) => e.stopPropagation()}
      className={cn(
        'flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1 py-px text-left text-muted-foreground',
        'hover:bg-worktree-sidebar-accent/55 dark:hover:bg-worktree-sidebar-foreground/[0.035]',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
      )}
    >
      <ChevronRight
        className={cn('size-3 shrink-0 transition-transform duration-150', expanded && 'rotate-90')}
        aria-hidden
      />
      <span className="min-w-0 truncate">{label}</span>
    </button>
  )
}

type HelperRowsProps = {
  rows: readonly ChairHelperModel[]
  onActivate: () => void
}

function RunningHelperRow({
  helper,
  onActivate
}: {
  helper: ChairHelperModel
  onActivate: () => void
}): React.JSX.Element {
  const typeLine = helperTypeLine(helper)
  return (
    <div
      className={cn(ROW_GRID, 'cursor-pointer items-start rounded-sm worktree-agent-row-hover')}
      data-chair-helper="running"
      onClick={(e) => {
        e.stopPropagation()
        onActivate()
      }}
    >
      <span className="flex h-[17px] items-center justify-center">
        <AgentStateDot state={helper.dot} size="sm" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-foreground/90" title={helper.task}>
          {helper.task}
        </span>
        {typeLine && <span className="truncate text-[10px] text-muted-foreground">{typeLine}</span>}
      </span>
      <span className="text-[10px] tabular-nums text-muted-foreground">{helper.age}</span>
    </div>
  )
}

function FinishedHelperRows({ rows, onActivate }: HelperRowsProps): React.JSX.Element {
  return (
    <>
      {rows.map((helper) => (
        <div
          key={helper.key}
          title={helper.agentType || undefined}
          className={cn(ROW_GRID, 'cursor-pointer rounded-sm worktree-agent-row-hover')}
          data-chair-helper="finished"
          onClick={(e) => {
            e.stopPropagation()
            onActivate()
          }}
        >
          <span className="flex items-center justify-center">
            <AgentStateDot state="done" size="sm" />
          </span>
          <span className="truncate text-foreground/80">{helper.task}</span>
          <span className="text-[10px] tabular-nums text-muted-foreground">{helper.age}</span>
        </div>
      ))}
    </>
  )
}

type ChairHelperSectionsProps = {
  chairPaneKey: string
  running: readonly ChairHelperModel[]
  finished: readonly ChairHelperModel[]
  background: readonly ChairBackgroundModel[]
  openKeys: ReadonlySet<string>
  onToggleOpenKey: (key: string) => void
  onActivate: () => void
}

/** Running helpers (task first), then the folded finished list and background commands. */
export function ChairHelperSections({
  chairPaneKey,
  running,
  finished,
  background,
  openKeys,
  onToggleOpenKey,
  onActivate
}: ChairHelperSectionsProps): React.JSX.Element | null {
  const finishedKey = `finished:${chairPaneKey}`
  const backgroundKey = `bg:${chairPaneKey}`
  const finishedOpen = openKeys.has(finishedKey)
  const backgroundOpen = openKeys.has(backgroundKey)
  const toggleFinished = useCallback(
    () => onToggleOpenKey(finishedKey),
    [finishedKey, onToggleOpenKey]
  )
  const toggleBackground = useCallback(
    () => onToggleOpenKey(backgroundKey),
    [backgroundKey, onToggleOpenKey]
  )
  if (running.length === 0 && finished.length === 0 && background.length === 0) {
    return null
  }
  return (
    <>
      {running.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <div className="px-1 text-muted-foreground">{runningHelpersLabel(running.length)}</div>
          {running.map((helper) => (
            <RunningHelperRow key={helper.key} helper={helper} onActivate={onActivate} />
          ))}
        </div>
      )}
      {finished.length > 0 && (
        <div className="flex flex-col">
          <SectionToggle
            label={finishedHelpersLabel(finished.length)}
            expanded={finishedOpen}
            onToggle={toggleFinished}
          />
          {finishedOpen && <FinishedHelperRows rows={finished} onActivate={onActivate} />}
        </div>
      )}
      {background.length > 0 && (
        <div className="flex flex-col">
          <SectionToggle
            label={backgroundCommandsLabel(background.length)}
            expanded={backgroundOpen}
            onToggle={toggleBackground}
          />
          {backgroundOpen &&
            background.map((command) => (
              <div
                key={command.key}
                className={cn(ROW_GRID, 'items-start')}
                title={command.full}
                data-background-command
              >
                <span className="flex h-[17px] items-center justify-center text-muted-foreground">
                  <SquareTerminal className="size-2.5" aria-hidden />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-foreground/80">{command.title}</span>
                  {command.context && (
                    <span className="truncate text-[10px] text-muted-foreground">
                      {command.context}
                    </span>
                  )}
                </span>
                <span className="text-[10px] tabular-nums text-muted-foreground">
                  {command.age}
                </span>
              </div>
            ))}
        </div>
      )}
    </>
  )
}

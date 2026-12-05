import React, { useCallback, useMemo } from 'react'
import { ChevronRight, X } from 'lucide-react'
import { AgentStateDot } from '@/components/AgentStateDot'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/components/dashboard/useDashboardData'
import { useAgentRowConversationName } from '@/components/dashboard/use-agent-row-conversation-name'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import CacheTimer, { usePromptCacheCountdownForPane } from './CacheTimer'
import { stopActivationKeyPropagation } from './chair-block-key-handling'
import { buildChairBlockModel } from './chair-block-model'
import { ChairHelperSections } from './worktree-card-chair-helper-sections'
import { ChairWorkflowGroup } from './worktree-card-chair-workflow-group'

type ChairBlockProps = {
  chair: DashboardAgentRowData
  childrenByParentPaneKey: ReadonlyMap<string, DashboardAgentRowData[]>
  ancestorPaneKeys?: ReadonlySet<string>
  now: number
  openKeys: ReadonlySet<string>
  onToggleOpenKey: (key: string) => void
  onActivateAgent: (agent: DashboardAgentRowData) => void
  onDismiss: (paneKey: string) => void
  focusedAgentPaneKey: string | null
  cacheTimerActive?: boolean
}

const EMPTY_ANCESTORS: ReadonlySet<string> = new Set()
const NO_CHILDREN: DashboardAgentRowData[] = []

const HOVER_BG =
  'hover:bg-worktree-sidebar-accent/55 dark:hover:bg-worktree-sidebar-foreground/[0.035]'
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'

/** One chair: what it is doing, its workflows, running helpers and folded history. */
export const ChairBlock = React.memo(function ChairBlock({
  chair,
  childrenByParentPaneKey,
  ancestorPaneKeys = EMPTY_ANCESTORS,
  now,
  openKeys,
  onToggleOpenKey,
  onActivateAgent,
  onDismiss,
  focusedAgentPaneKey,
  cacheTimerActive = true
}: ChairBlockProps) {
  const conversationName = useAgentRowConversationName(chair)
  const children = childrenByParentPaneKey.get(chair.paneKey) ?? NO_CHILDREN
  const model = useMemo(
    () => buildChairBlockModel({ chair, children, conversationName, now, childrenByParentPaneKey }),
    [chair, children, conversationName, now, childrenByParentPaneKey]
  )
  const cacheTimer = usePromptCacheCountdownForPane(chair.paneKey, cacheTimerActive)

  const chairKey = `chair:${chair.paneKey}`
  const open = openKeys.has(chairKey)
  const descendantAncestors = useMemo(
    () => new Set(ancestorPaneKeys).add(chair.paneKey),
    [ancestorPaneKeys, chair.paneKey]
  )
  // Why: orchestration metadata is external; skip a child that is already an ancestor so a cycle cannot recurse.
  const nested = model.nested.filter((row) => !descendantAncestors.has(row.paneKey))
  const hasContent =
    model.workflowGroups.length > 0 ||
    model.running.length > 0 ||
    model.finished.length > 0 ||
    model.background.length > 0 ||
    nested.length > 0
  const isFocusedPane = chair.paneKey === focusedAgentPaneKey

  const activatePane = useCallback(() => onActivateAgent(chair), [chair, onActivateAgent])
  const handleRowClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      activatePane()
    },
    [activatePane]
  )
  const toggleChair = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      onToggleOpenKey(chairKey)
    },
    [chairKey, onToggleOpenKey]
  )
  const handleDismiss = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onDismiss(chair.paneKey)
    },
    [chair.paneKey, onDismiss]
  )
  const stopMouseDown = useCallback((e: React.MouseEvent) => e.stopPropagation(), [])
  const toggleLabel = `${open ? 'Collapse' : 'Expand'} ${model.name}`

  return (
    <div
      className="flex min-w-0 flex-col gap-0.5 text-[11px] leading-snug"
      data-chair-block={chair.paneKey}
    >
      <div
        draggable={false}
        className={cn(
          'group/chair-header worktree-agent-row-hover flex min-h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1',
          isFocusedPane && 'bg-worktree-sidebar-accent'
        )}
        data-focused-agent-pane={isFocusedPane ? 'true' : undefined}
        onClick={handleRowClick}
        onMouseDown={stopMouseDown}
        onPointerDown={stopMouseDown}
        onDragStart={stopMouseDown}
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center">
          <AgentStateDot state={model.dot} size="sm" />
        </span>
        <button
          type="button"
          draggable={false}
          className={cn(
            'min-w-0 flex-1 truncate rounded-sm text-left text-[12px] font-semibold text-foreground',
            FOCUS_RING
          )}
          title={model.name}
          onKeyDown={stopActivationKeyPropagation}
        >
          {model.name}
        </button>
        {model.context && (
          <span
            className={cn(
              'shrink-0 text-[10px] tabular-nums',
              model.context.warn ? 'text-amber-600 dark:text-amber-300' : 'text-muted-foreground'
            )}
            data-chair-context={model.context.warn ? 'warn' : 'ok'}
          >
            {model.context.text}
          </span>
        )}
        {cacheTimer && <CacheTimer startedAt={cacheTimer.startedAt} ttlMs={cacheTimer.ttlMs} />}
        {model.canDismiss ? (
          <span className="relative grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
            {model.age && (
              <span
                className={cn(
                  '[grid-area:1/1] pointer-events-none text-[10px] leading-none tabular-nums text-muted-foreground',
                  'transition-opacity duration-150',
                  'group-hover/chair-header:opacity-0 [@media(hover:none)]:opacity-0'
                )}
                aria-hidden
              >
                {model.age}
              </span>
            )}
            <button
              type="button"
              onClick={handleDismiss}
              onMouseDown={stopMouseDown}
              onKeyDown={stopActivationKeyPropagation}
              className={cn(
                '[grid-area:1/1] inline-flex items-center justify-center text-muted-foreground/70 hover:text-foreground',
                'can-hover:opacity-0 transition-opacity duration-150',
                'group-hover/chair-header:opacity-100 focus-visible:opacity-100'
              )}
              aria-label={translate(
                'auto.components.dashboard.DashboardAgentRow.b06e13fcf7',
                'Dismiss agent'
              )}
              title={translate('auto.components.dashboard.DashboardAgentRow.5ae84475cc', 'Dismiss')}
            >
              <X className="size-3.5" />
            </button>
          </span>
        ) : (
          model.age && (
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {model.age}
            </span>
          )
        )}
        {hasContent && (
          <button
            type="button"
            draggable={false}
            aria-expanded={open}
            aria-label={toggleLabel}
            onClick={toggleChair}
            onKeyDown={stopActivationKeyPropagation}
            className={cn(
              'flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground',
              FOCUS_RING
            )}
          >
            <ChevronRight
              className={cn('size-3 transition-transform duration-150', open && 'rotate-90')}
              aria-hidden
            />
          </button>
        )}
      </div>
      <div
        className={cn(
          'truncate pl-[26px] pr-1',
          model.now.tone === 'attention' ? 'text-agent-question-text' : 'text-muted-foreground'
        )}
        title={model.now.text}
        data-chair-now={model.now.tone}
      >
        {model.now.text}
      </div>
      {!open && hasContent && model.summary && (
        <button
          type="button"
          draggable={false}
          aria-expanded={false}
          // Why: the coloured attention span splits the text; keep one clean accessible name.
          aria-label={model.summary}
          onClick={toggleChair}
          onKeyDown={stopActivationKeyPropagation}
          onMouseDown={stopMouseDown}
          className={cn(
            'min-w-0 truncate rounded-sm py-px pl-[26px] pr-1 text-left text-[10px] text-muted-foreground',
            HOVER_BG,
            FOCUS_RING
          )}
        >
          {model.summaryAttention ? (
            <>
              <span className="text-agent-question-text" data-chair-summary-attention>
                {model.summaryAttention}
              </span>
              {model.summary.slice(model.summaryAttention.length)}
            </>
          ) : (
            model.summary
          )}
        </button>
      )}
      {open && hasContent && (
        <div className="flex flex-col gap-1.5 pb-1 pl-3 pt-1">
          {model.workflowGroups.map((group) => {
            const groupKey = `wfg:${chair.paneKey}:${group.name}`
            const finishedKey = `wfd:${chair.paneKey}:${group.name}`
            return (
              <ChairWorkflowGroup
                key={group.name}
                group={group}
                expanded={openKeys.has(groupKey)}
                finishedExpanded={openKeys.has(finishedKey)}
                onToggle={() => onToggleOpenKey(groupKey)}
                onToggleFinished={() => onToggleOpenKey(finishedKey)}
                onActivate={activatePane}
              />
            )
          })}
          <ChairHelperSections
            chairPaneKey={chair.paneKey}
            running={model.running}
            finished={model.finished}
            background={model.background}
            openKeys={openKeys}
            onToggleOpenKey={onToggleOpenKey}
            onActivate={activatePane}
          />
          {nested.map((row) => (
            <ChairBlock
              key={row.paneKey}
              chair={row}
              childrenByParentPaneKey={childrenByParentPaneKey}
              ancestorPaneKeys={descendantAncestors}
              now={now}
              openKeys={openKeys}
              onToggleOpenKey={onToggleOpenKey}
              onActivateAgent={onActivateAgent}
              onDismiss={onDismiss}
              focusedAgentPaneKey={focusedAgentPaneKey}
              cacheTimerActive={cacheTimerActive}
            />
          ))}
        </div>
      )}
    </div>
  )
})

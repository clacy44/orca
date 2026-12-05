// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'

import { useState } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/components/dashboard/useDashboardData'
import { ChairBlock } from './worktree-card-chair-block'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      settings: {
        tabAutoGenerateTitle: false,
        promptCacheTimerEnabled: false,
        promptCacheTtlMs: 0
      },
      tabsByWorktree: {},
      cacheTimerByKey: {}
    })
}))

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback,
  i18n: { language: 'en' }
}))

afterEach(() => {
  cleanup()
})

const NOW = 10_000_000
const MIN = 60_000
const CHAIR_KEY = 'tab-1:leaf-1'

const tab: TerminalTab = {
  id: 'tab-1',
  ptyId: null,
  worktreeId: 'wt-1',
  title: 'payload',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

function makeChair(
  entryOverrides: Partial<AgentStatusEntry> = {},
  rowOverrides: Partial<DashboardAgentRowData> = {}
): DashboardAgentRowData {
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: 'Fix the payout bug',
    updatedAt: NOW,
    stateStartedAt: NOW - 12 * MIN,
    agentType: 'claude',
    paneKey: CHAIR_KEY,
    stateHistory: [],
    subagents: [
      {
        id: 'wf-a',
        state: 'working',
        startedAt: NOW - 2 * MIN,
        description: 'design-int64-a',
        model: 'Opus',
        workflowId: 'wf-1',
        phaseIndex: 0
      },
      {
        id: 'run-1',
        state: 'working',
        startedAt: NOW - 5 * MIN,
        description: 'Prove the crate-address fix',
        agentType: 'fast-worker-high'
      },
      {
        id: 'fin-1',
        state: 'idle',
        startedAt: NOW - 20 * MIN,
        description: 'Count the local docs commits',
        agentType: 'fast-worker'
      }
    ],
    workflows: [
      {
        id: 'wf-1',
        name: 'engine-owner-lines-designs',
        description: 'Designs for the owner lines',
        phases: [{ title: 'Design' }],
        state: 'running',
        startedAt: NOW - 39_000
      },
      {
        id: 'wf-2',
        name: 'engine-owner-lines-designs',
        description: 'Designs for the owner lines',
        phases: [{ title: 'Design' }],
        state: 'done',
        startedAt: NOW - 9 * MIN,
        endedAt: NOW - 3 * MIN,
        agents: [{ id: 'old-seat', label: 'owner-lines-census', state: 'done' }]
      }
    ],
    backgroundCommands: [
      {
        id: 'bg-1',
        label: 'gradle test on LuckyCommons',
        kind: 'shell',
        startedAt: NOW - 3 * MIN,
        command: 'cd skyblock-core && gradle test'
      }
    ],
    ...entryOverrides
  }
  return {
    paneKey: CHAIR_KEY,
    entry,
    tab,
    agentType: 'claude',
    state: entry.state,
    startedAt: NOW - 12 * MIN,
    rowSource: 'live',
    ...rowOverrides
  }
}

function subagentChildren(chair: DashboardAgentRowData): DashboardAgentRowData[] {
  return (chair.entry.subagents ?? []).map((s) => {
    const paneKey = `${chair.paneKey}\u0000subagent:${s.id}`
    return {
      paneKey,
      entry: {
        state: s.state === 'idle' ? 'done' : s.state,
        prompt: s.description ?? '',
        updatedAt: NOW,
        stateStartedAt: s.startedAt,
        agentType: s.agentType,
        paneKey,
        stateHistory: [],
        orchestration: {
          taskId: `subagent:${s.id}`,
          dispatchId: `subagent:${s.id}`,
          displayName: s.description,
          parentPaneKey: chair.paneKey
        }
      },
      tab,
      agentType: s.agentType ?? 'unknown',
      rowSource: 'subagent',
      state: s.state,
      activationPaneKey: chair.paneKey,
      startedAt: s.startedAt
    } as DashboardAgentRowData
  })
}

type HarnessProps = {
  chair: DashboardAgentRowData
  onActivateAgent?: (agent: DashboardAgentRowData) => void
  onDismiss?: (paneKey: string) => void
  onRowKeyDown?: () => void
  extraChildren?: DashboardAgentRowData[]
  initialOpen?: string[]
}

function Harness({
  chair,
  onActivateAgent = vi.fn(),
  onDismiss = vi.fn(),
  onRowKeyDown,
  extraChildren,
  initialOpen
}: HarnessProps) {
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(new Set(initialOpen))
  const childrenByParentPaneKey = new Map<string, DashboardAgentRowData[]>([
    [chair.paneKey, [...subagentChildren(chair), ...(extraChildren ?? [])]]
  ])
  return (
    // The wrapper stands in for the worktree list row, which activates on Enter/Space.
    <div onKeyDown={onRowKeyDown} role="presentation">
      <ChairBlock
        chair={chair}
        childrenByParentPaneKey={childrenByParentPaneKey}
        now={NOW}
        openKeys={openKeys}
        onToggleOpenKey={(key) =>
          setOpenKeys((prev) => {
            const next = new Set(prev)
            if (!next.delete(key)) {
              next.add(key)
            }
            return next
          })
        }
        onActivateAgent={onActivateAgent}
        onDismiss={onDismiss}
        focusedAgentPaneKey={null}
      />
    </div>
  )
}

describe('ChairBlock', () => {
  it('shows the name, the now line and the summary when collapsed', () => {
    render(<Harness chair={makeChair({ toolName: 'Bash', toolInput: 'grep -rn foo' })} />)

    expect(screen.getByText('payload')).toBeInTheDocument()
    expect(screen.getByText('Running Bash: grep -rn foo')).toBeInTheDocument()
    expect(
      screen.getByText(
        '1 workflow running, 1 helper running, 1 finished, 1 background command, 1 workflow finished'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('engine-owner-lines-designs')).not.toBeInTheDocument()
  })

  it('flips aria-expanded on every toggle and reveals each section', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} />)

    for (const toggle of screen.getAllByRole('button', { expanded: false })) {
      expect(toggle.tagName).toBe('BUTTON')
    }

    await user.click(screen.getByRole('button', { name: 'Expand payload' }))
    expect(screen.getByRole('button', { name: 'Collapse payload' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    // The summary toggle is gone once the chair is open.
    expect(screen.queryByText(/1 workflow running, 1 helper running/)).not.toBeInTheDocument()

    const workflowToggle = screen.getByRole('button', { name: /engine-owner-lines-designs/ })
    expect(workflowToggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(workflowToggle)
    expect(workflowToggle).toHaveAttribute('aria-expanded', 'true')
    const runsToggle = screen.getByRole('button', { name: '1 finished in the last 15 minutes' })
    const finishedToggle = screen.getByRole('button', { name: '1 finished' })
    const backgroundToggle = screen.getByRole('button', { name: '1 background command' })
    for (const toggle of [runsToggle, finishedToggle, backgroundToggle]) {
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await user.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
    }
    await user.click(finishedToggle)
    expect(finishedToggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens the chair from the summary line too', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} />)

    const summary = screen.getByRole('button', { name: /1 workflow running, 1 helper running/ })
    expect(summary).toHaveAttribute('aria-expanded', 'false')
    await user.click(summary)
    expect(screen.getByRole('button', { name: 'Collapse payload' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
  })

  it('does not let Enter or Space on a toggle reach the worktree row', async () => {
    const user = userEvent.setup()
    const onRowKeyDown = vi.fn()
    render(<Harness chair={makeChair()} onRowKeyDown={onRowKeyDown} />)

    const toggle = screen.getByRole('button', { name: 'Expand payload' })
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Collapse payload' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await user.keyboard(' ')
    expect(screen.getByRole('button', { name: 'Expand payload' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(onRowKeyDown).not.toHaveBeenCalled()
  })

  it('activates the chair pane when its name is clicked', async () => {
    const user = userEvent.setup()
    const onActivateAgent = vi.fn()
    const chair = makeChair()
    render(<Harness chair={chair} onActivateAgent={onActivateAgent} />)

    await user.click(screen.getByText('payload'))

    expect(onActivateAgent).toHaveBeenCalledTimes(1)
    expect(onActivateAgent).toHaveBeenCalledWith(chair)
  })

  it('does not activate the pane when a toggle is clicked', async () => {
    const user = userEvent.setup()
    const onActivateAgent = vi.fn()
    render(<Harness chair={makeChair()} onActivateAgent={onActivateAgent} />)

    await user.click(screen.getByRole('button', { name: 'Expand payload' }))

    expect(onActivateAgent).not.toHaveBeenCalled()
  })

  it('lets a retained chair be dismissed without activating it', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    const onActivateAgent = vi.fn()
    render(
      <Harness
        chair={makeChair({ state: 'done' }, { rowSource: 'retained', paneKey: 'tab-9:leaf-2' })}
        onDismiss={onDismiss}
        onActivateAgent={onActivateAgent}
      />
    )

    await user.click(screen.getByRole('button', { name: 'Dismiss agent' }))

    expect(onDismiss).toHaveBeenCalledWith('tab-9:leaf-2')
    expect(onActivateAgent).not.toHaveBeenCalled()
  })

  it('offers no dismiss control on a live chair', () => {
    render(<Harness chair={makeChair()} />)

    expect(screen.queryByRole('button', { name: 'Dismiss agent' })).not.toBeInTheDocument()
  })

  it('groups runs under one header, never shows the workflow description, and folds finished runs', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} initialOpen={[`chair:${CHAIR_KEY}`]} />)

    const header = screen.getByRole('button', { name: /engine-owner-lines-designs/ })
    expect(header).toHaveTextContent('1 running, 1 done')
    expect(screen.queryByText('Design 0 of 1 done')).not.toBeInTheDocument()

    await user.click(header)

    expect(document.body.innerHTML).not.toContain('Designs for the owner lines')
    // The roster-linked agent labels the run and draws its rail.
    const run = screen.getByText('design-int64-a').closest('[data-workflow-run]')
    expect(run).not.toBeNull()
    expect(within(run as HTMLElement).getByText('Design 0 of 1 done')).toBeInTheDocument()
    expect(screen.queryByText('owner-lines-census')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '1 finished in the last 15 minutes' }))
    const done = screen.getByText('owner-lines-census').closest('[data-finished-run]')
    expect(done).toHaveAttribute('data-finished-run', 'done')
  })

  it('draws no rail row for a run whose agents are not listed yet', async () => {
    const user = userEvent.setup()
    const chair = makeChair({ subagents: [] })
    render(<Harness chair={chair} initialOpen={[`chair:${CHAIR_KEY}`]} />)
    await user.click(screen.getByRole('button', { name: /engine-owner-lines-designs/ }))

    const run = screen.getByText('Starting').closest('[data-workflow-run]') as HTMLElement
    expect(within(run).getAllByText('Starting')).toHaveLength(1)
    expect(run.querySelector('[data-workflow-rail]')).toBeNull()
  })

  it('shows a waiting run on the group header while the group is closed', () => {
    const chair = makeChair({
      subagents: [
        {
          id: 'wf-a',
          state: 'waiting',
          startedAt: NOW - 2 * MIN,
          description: 'design-int64-a',
          workflowId: 'wf-1',
          phaseIndex: 0
        }
      ]
    })
    render(<Harness chair={chair} initialOpen={[`chair:${CHAIR_KEY}`]} />)

    const header = screen.getByRole('button', { name: /engine-owner-lines-designs/ })
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(header).toHaveTextContent('1 needs you')
    expect(within(header).getByLabelText('Waiting for input')).toBeInTheDocument()
    expect(header.querySelector('[data-group-needs-you]')).toHaveClass('text-agent-question-text')
    expect(header).toHaveAccessibleName(/1 needs you/)
  })

  it('focuses the chair pane when a run row is clicked', async () => {
    const user = userEvent.setup()
    const onActivateAgent = vi.fn()
    const chair = makeChair()
    render(
      <Harness
        chair={chair}
        onActivateAgent={onActivateAgent}
        initialOpen={[`chair:${CHAIR_KEY}`, `wfg:${CHAIR_KEY}:engine-owner-lines-designs`]}
      />
    )

    await user.click(screen.getByText('design-int64-a'))

    expect(onActivateAgent).toHaveBeenCalledWith(chair)
  })

  it('lists running helpers task first and puts the agent type in the finished title', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} initialOpen={[`chair:${CHAIR_KEY}`]} />)

    expect(screen.getByText('1 helper running')).toBeInTheDocument()
    const running = screen.getByText('Prove the crate-address fix').closest('[data-chair-helper]')
    expect(running).toHaveTextContent('Prove the crate-address fix')
    expect(running).toHaveTextContent('fast-worker-high')
    // Workflow-linked agents stay out of the helpers section.
    expect(screen.queryByText('design-int64-a')).not.toBeInTheDocument()

    expect(screen.queryByText('Count the local docs commits')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '1 finished' }))
    const finished = screen.getByText('Count the local docs commits').closest('[data-chair-helper]')
    expect(finished).toHaveAttribute('title', 'fast-worker')
  })

  it('lists background commands once their fold is opened', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} initialOpen={[`chair:${CHAIR_KEY}`]} />)

    expect(screen.queryByText('gradle test')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '1 background command' }))
    const row = screen.getByText('gradle test').closest('[data-background-command]')
    expect(row).toHaveAttribute('title', 'cd skyblock-core && gradle test')
    expect(row).toHaveTextContent('skyblock-core')
  })

  it('focuses the chair pane when a helper row is clicked', async () => {
    const user = userEvent.setup()
    const onActivateAgent = vi.fn()
    const chair = makeChair()
    render(
      <Harness
        chair={chair}
        onActivateAgent={onActivateAgent}
        initialOpen={[`chair:${CHAIR_KEY}`]}
      />
    )

    await user.click(screen.getByText('Prove the crate-address fix'))

    expect(onActivateAgent).toHaveBeenCalledWith(chair)
  })

  it('renders a spawned agent pane as a nested block', async () => {
    const user = userEvent.setup()
    const chair = makeChair({ subagents: [], workflows: [], backgroundCommands: [] })
    const nested = makeChair(
      { subagents: [], workflows: [], backgroundCommands: [], prompt: 'worker-pane' },
      { paneKey: 'tab-2:leaf-2' }
    )
    render(<Harness chair={chair} extraChildren={[nested]} />)

    expect(screen.queryByText('worker-pane')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Expand payload' }))
    expect(screen.getByText('worker-pane')).toBeInTheDocument()
  })

  it('stops at an ancestor when orchestration metadata forms a cycle', () => {
    const bare = { subagents: [], workflows: [], backgroundCommands: [] }
    const a = makeChair({ ...bare, prompt: 'chair-a' }, { paneKey: 'tab-1:leaf-a' })
    const b = makeChair({ ...bare, prompt: 'chair-b' }, { paneKey: 'tab-2:leaf-b' })
    render(
      <ChairBlock
        chair={a}
        childrenByParentPaneKey={
          new Map([
            [a.paneKey, [b]],
            [b.paneKey, [a]]
          ])
        }
        now={NOW}
        openKeys={new Set([`chair:${a.paneKey}`, `chair:${b.paneKey}`])}
        onToggleOpenKey={vi.fn()}
        onActivateAgent={vi.fn()}
        onDismiss={vi.fn()}
        focusedAgentPaneKey={null}
      />
    )

    expect(screen.getAllByText('chair-a')).toHaveLength(1)
    expect(screen.getAllByText('chair-b')).toHaveLength(1)
  })

  it('summarizes a collapsed chair whose only child is a waiting spawned pane', () => {
    const bare = { subagents: [], workflows: [], backgroundCommands: [] }
    const chair = makeChair(bare)
    const waiting = makeChair(
      { ...bare, state: 'waiting', prompt: 'worker-pane' },
      { paneKey: 'tab-2:leaf-2' }
    )
    render(<Harness chair={chair} extraChildren={[waiting]} />)

    expect(screen.getByRole('button', { name: '1 needs you, 1 agent' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(screen.queryByText('worker-pane')).not.toBeInTheDocument()
  })

  it('colours only the needs-you part of the summary with the question colour', () => {
    const bare = { subagents: [], workflows: [], backgroundCommands: [] }
    const waiting = makeChair({ ...bare, state: 'waiting' }, { paneKey: 'tab-2:leaf-2' })
    render(<Harness chair={makeChair(bare)} extraChildren={[waiting]} />)

    const summary = screen.getByRole('button', { name: '1 needs you, 1 agent' })
    const attention = summary.querySelector('[data-chair-summary-attention]')
    expect(attention).toHaveTextContent('1 needs you')
    expect(attention).toHaveClass('text-agent-question-text')
    expect(summary).toHaveClass('text-muted-foreground')
    expect(summary).not.toHaveClass('text-agent-question-text')
  })

  it('renders no attention span when nothing waits on the user', () => {
    render(<Harness chair={makeChair()} />)

    const summary = screen.getByRole('button', { name: /1 workflow running, 1 helper running/ })
    expect(summary.querySelector('[data-chair-summary-attention]')).toBeNull()
    expect(summary.querySelector('.text-agent-question-text')).toBeNull()
  })

  it('draws a blocked helper with its own dot and flags a run whose agent waits on the user', async () => {
    const user = userEvent.setup()
    const chair = makeChair({
      subagents: [
        { id: 'b1', state: 'blocked', startedAt: NOW - MIN, description: 'Needs a decision' },
        { id: 'w1', state: 'waiting', startedAt: NOW - MIN, description: 'Asks a question' },
        {
          id: 'wf-a',
          state: 'waiting',
          startedAt: NOW - MIN,
          description: 'wf-agent',
          workflowId: 'wf-1',
          phaseIndex: 0
        }
      ],
      backgroundCommands: []
    })
    render(<Harness chair={chair} initialOpen={[`chair:${CHAIR_KEY}`]} />)

    const blocked = screen.getByText('Needs a decision').closest('[data-chair-helper]')
    expect(within(blocked as HTMLElement).getByLabelText('Blocked')).toBeInTheDocument()
    expect(within(blocked as HTMLElement).queryByLabelText('Working')).not.toBeInTheDocument()
    const waiting = screen.getByText('Asks a question').closest('[data-chair-helper]')
    expect(within(waiting as HTMLElement).getByLabelText('Waiting for input')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /engine-owner-lines-designs/ }))
    const run = screen.getByText('wf-agent').closest('[data-workflow-run]')
    expect(within(run as HTMLElement).getByLabelText('Waiting for input')).toBeInTheDocument()
  })

  it('shows an attention now line for a chair waiting on the user', () => {
    render(
      <Harness
        chair={makeChair({ state: 'blocked', toolName: 'Bash', toolInput: 'rm -rf build' })}
      />
    )

    expect(screen.getByText('Needs you: allow Bash: rm -rf build')).toHaveAttribute(
      'data-chair-now',
      'attention'
    )
  })

  it('shows the live context size beside the name, muted below 450k and amber above', () => {
    const { unmount } = render(<Harness chair={makeChair({ context: { tokens: 312_345 } })} />)
    const muted = document.querySelector('[data-chair-context]') as HTMLElement
    expect(muted).toHaveTextContent('ctx 312k')
    expect(muted).toHaveAttribute('data-chair-context', 'ok')
    expect(muted).toHaveClass('text-muted-foreground')
    unmount()

    render(<Harness chair={makeChair({ context: { tokens: 460_000, windowSize: 1_000_000 } })} />)
    const warn = document.querySelector('[data-chair-context]') as HTMLElement
    expect(warn).toHaveTextContent('ctx 460k')
    expect(warn).toHaveAttribute('data-chair-context', 'warn')
    expect(warn).not.toHaveClass('text-muted-foreground')
    expect(warn.className).toContain('text-amber')
    expect(document.body.textContent).not.toContain('1M')
  })

  it('hides the context size when the pane reports none', () => {
    render(<Harness chair={makeChair()} />)
    expect(document.querySelector('[data-chair-context]')).toBeNull()
    expect(document.body.textContent).not.toContain('ctx')
  })

  it('shows a run total beside the age of a live run and of a finished run', async () => {
    const user = userEvent.setup()
    const base = makeChair()
    const workflows = (base.entry.workflows ?? []).map((w) => ({
      ...w,
      usage:
        w.state === 'running' ? { input: 4_000_000, output: 200_000 } : { input: 900, output: 50 }
    }))
    render(<Harness chair={makeChair({ workflows })} initialOpen={[`chair:${CHAIR_KEY}`]} />)
    await user.click(screen.getByRole('button', { name: /engine-owner-lines-designs/ }))
    const run = document.querySelector('[data-workflow-run="wf-1"]') as HTMLElement
    expect(within(run).getByText('4.2M tok')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '1 finished in the last 15 minutes' }))
    const done = document.querySelector('[data-finished-run]') as HTMLElement
    expect(within(done).getByText('950 tok')).toBeInTheDocument()
  })

  it('draws no token text on runs without usage', async () => {
    const user = userEvent.setup()
    render(<Harness chair={makeChair()} initialOpen={[`chair:${CHAIR_KEY}`]} />)
    await user.click(screen.getByRole('button', { name: /engine-owner-lines-designs/ }))
    expect(document.querySelector('[data-run-tokens]')).toBeNull()
    expect(document.body.textContent).not.toContain(' tok')
  })
})

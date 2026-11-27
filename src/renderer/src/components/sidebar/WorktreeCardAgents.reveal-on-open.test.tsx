// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWorktreeAgentExpansionStateForTests } from './worktree-card-agents-expansion-state'

const revealMock = vi.hoisted(() => ({ revealElementInScrollContainer: vi.fn() }))

vi.mock('./worktree-sidebar-reveal', () => ({
  revealElementInScrollContainer: revealMock.revealElementInScrollContainer
}))

const mockAgents: unknown[] = [
  {
    paneKey: 'tab-1:1',
    tab: { id: 'tab-1' },
    agentType: 'claude',
    rowSource: undefined,
    state: 'working',
    startedAt: 1000,
    entry: {
      prompt: 'Chair',
      state: 'working',
      stateStartedAt: 1000,
      stateHistory: [],
      workflows: [
        {
          id: 'wf-1',
          name: 'wf-one',
          phases: [{ title: 'Design' }],
          state: 'running',
          startedAt: 1
        }
      ]
    }
  }
]

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      agentActivityDisplayMode: 'compact',
      acknowledgedAgentsByPaneKey: {},
      cacheTimerByKey: {},
      dropAgentStatus: vi.fn(),
      dismissRetainedAgent: vi.fn(),
      agentSendPopoverTargetMode: null,
      agentStatusByPaneKey: {},
      agentStatusEpoch: 0,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      runtimePaneTitlesByTabId: {},
      sendPromptToSidebarAgentTarget: vi.fn(),
      settings: { promptCacheTimerEnabled: false, promptCacheTtlMs: 60_000 }
    })
}))

vi.mock('./useWorktreeAgentRows', () => ({
  useWorktreeAgentRows: vi.fn(() => mockAgents)
}))

vi.mock('@/components/dashboard/useNow', () => ({
  useNow: vi.fn(() => 2000)
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorktree: vi.fn()
}))

vi.mock('@/lib/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: vi.fn()
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

let root: Root | null = null
let sidebar: HTMLElement
let option: HTMLElement

async function mount(): Promise<HTMLElement> {
  sidebar = document.createElement('div')
  sidebar.setAttribute('data-worktree-sidebar', '')
  option = document.createElement('div')
  option.setAttribute('role', 'option')
  sidebar.append(option)
  document.body.append(sidebar)
  root = createRoot(option)
  const { default: WorktreeCardAgents } = await import('./WorktreeCardAgents')
  await act(async () => {
    root?.render(<WorktreeCardAgents worktreeId="wt-reveal" />)
  })
  return option
}

async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('WorktreeCardAgents reveal on open', () => {
  beforeEach(() => {
    clearWorktreeAgentExpansionStateForTests()
    revealMock.revealElementInScrollContainer.mockClear()
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    sidebar.remove()
    clearWorktreeAgentExpansionStateForTests()
  })

  it('does not reveal on first mount', async () => {
    await mount()
    await nextFrame()

    expect(revealMock.revealElementInScrollContainer).not.toHaveBeenCalled()
  })

  it('reveals the card, after suppressing list scroll adjustment, when a chair is opened', async () => {
    const suppress = vi.fn()
    window.addEventListener('orca-suppress-worktree-list-scroll-adjustment', suppress)
    const host = await mount()

    await click(host.querySelector('button[aria-label^="Expand"]')!)
    await nextFrame()

    expect(suppress).toHaveBeenCalled()
    expect(revealMock.revealElementInScrollContainer).toHaveBeenCalledTimes(1)
    expect(revealMock.revealElementInScrollContainer).toHaveBeenCalledWith(sidebar, option, 'auto')
    window.removeEventListener('orca-suppress-worktree-list-scroll-adjustment', suppress)
  })

  it('reveals again when a workflow is opened but not when something is closed', async () => {
    const host = await mount()
    await click(host.querySelector('button[aria-label^="Expand"]')!)
    await nextFrame()
    revealMock.revealElementInScrollContainer.mockClear()

    const workflowToggle = [...host.querySelectorAll('button[aria-expanded]')].find((button) =>
      button.textContent?.includes('wf-one')
    )!
    await click(workflowToggle)
    await nextFrame()
    expect(revealMock.revealElementInScrollContainer).toHaveBeenCalledTimes(1)
    revealMock.revealElementInScrollContainer.mockClear()

    await click(workflowToggle)
    await nextFrame()
    expect(revealMock.revealElementInScrollContainer).not.toHaveBeenCalled()
  })
})

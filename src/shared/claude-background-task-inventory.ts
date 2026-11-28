import { AGENT_STATUS_MAX_SUBAGENTS } from './agent-status-types'
import { AGENT_STATUS_MAX_BACKGROUND_COMMANDS } from './agent-status-workflows'
import { redactCommandSecrets } from './background-command-description'

const CLAUDE_TERMINAL_BACKGROUND_TASK_STATUSES = new Set([
  'idle',
  'done',
  'success',
  'succeeded',
  'complete',
  'completed',
  'finished',
  'failed',
  'error',
  'terminated',
  'exited',
  'aborted',
  'expired',
  'skipped',
  'crashed',
  'killed',
  'cancelled',
  'canceled',
  'timed_out'
])

/** One agent entry from the `background_tasks` array Claude attaches to Stop
 *  (and SubagentStop) hook payloads. Non-agent tasks do not become rows. */
export type ClaudeBackgroundAgentTask = {
  id: string
  agentType?: string
  description?: string
  running: boolean
  /** True for `type: "teammate"` entries. Their ids never match lifecycle
   *  agent_ids and they report "running" permanently — even after the named
   *  agent finished — so they carry no per-agent state at all. */
  teammate: boolean
}

/** Read the agent-typed entries of a hook payload's `background_tasks` field.
 *  `present: false` means the field was absent/malformed (older Claude builds),
 *  so callers must keep their tracked roster instead of clearing it. */
export function readClaudeBackgroundAgentTasks(hookPayload: Record<string, unknown>): {
  present: boolean
  tasks: ClaudeBackgroundAgentTask[]
  truncated: boolean
  hasRunningNonAgentTask: boolean
} {
  const raw = hookPayload['background_tasks']
  if (!Array.isArray(raw)) {
    return { present: false, tasks: [], truncated: false, hasRunningNonAgentTask: false }
  }
  const tasks: ClaudeBackgroundAgentTask[] = []
  let truncated = false
  let hasRunningNonAgentTask = false
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      truncated = true
      hasRunningNonAgentTask = true
      continue
    }
    const obj = item as Record<string, unknown>
    const taskType = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : ''
    const taskStatus = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : ''
    const isTerminal =
      taskStatus.length > 0 && CLAUDE_TERMINAL_BACKGROUND_TASK_STATUSES.has(taskStatus)
    if (taskType.length === 0) {
      truncated = true
      hasRunningNonAgentTask ||= !isTerminal
      continue
    }
    const isAgentTask = taskType === 'subagent' || taskType === 'teammate'
    // Why: future non-agent types and nonterminal labels must fail active; only typed agent rows or explicit terminal states can safely retire work.
    if (!isAgentTask && !isTerminal) {
      hasRunningNonAgentTask = true
    }
    if (!isAgentTask) {
      continue
    }
    if (typeof obj.id !== 'string' || obj.id.trim().length === 0) {
      truncated = true
      continue
    }
    if (tasks.length >= AGENT_STATUS_MAX_SUBAGENTS) {
      // Why: a capped inventory cannot prove a tracked id is absent; callers
      // must retain unlisted rows rather than deleting live overflow tasks.
      truncated = true
      continue
    }
    tasks.push({
      id: obj.id.trim(),
      agentType: typeof obj.agent_type === 'string' ? obj.agent_type : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
      running: !isTerminal,
      teammate: taskType === 'teammate'
    })
  }
  return { present: true, tasks, truncated, hasRunningNonAgentTask }
}

function readTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** A running non-agent background task (shell, monitor, ...) from `background_tasks`. */
export type ClaudeBackgroundCommand = {
  id: string
  kind: string
  label: string
  /** Raw command line and task description, kept apart so a UI can summarize the command. */
  command?: string
  description?: string
}

/** Running non-agent entries of `background_tasks`; undefined when the field is absent/malformed so callers keep what they tracked. */
export function readClaudeBackgroundCommands(
  hookPayload: Record<string, unknown>
): ClaudeBackgroundCommand[] | undefined {
  const raw = hookPayload['background_tasks']
  if (!Array.isArray(raw)) {
    return undefined
  }
  const commands: ClaudeBackgroundCommand[] = []
  for (const item of raw) {
    if (commands.length >= AGENT_STATUS_MAX_BACKGROUND_COMMANDS) {
      break
    }
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const obj = item as Record<string, unknown>
    const kind = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : ''
    const status = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : ''
    const rawDescription = readTrimmedString(obj.description)
    const description =
      rawDescription === undefined ? undefined : redactCommandSecrets(rawDescription)
    // Why: the raw command line leaves the listener; secrets in it must not.
    const rawCommand = readTrimmedString(obj.command)
    const command = rawCommand === undefined ? undefined : redactCommandSecrets(rawCommand)
    const label = description ?? command
    if (
      kind.length === 0 ||
      kind === 'subagent' ||
      kind === 'teammate' ||
      kind === 'workflow' ||
      CLAUDE_TERMINAL_BACKGROUND_TASK_STATUSES.has(status) ||
      typeof obj.id !== 'string' ||
      obj.id.trim().length === 0 ||
      label === undefined
    ) {
      continue
    }
    commands.push({
      id: obj.id.trim(),
      kind,
      label,
      ...(command !== undefined ? { command } : {}),
      ...(description !== undefined ? { description } : {})
    })
  }
  return commands
}

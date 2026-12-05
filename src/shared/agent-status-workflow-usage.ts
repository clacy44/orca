// Token total of a workflow run, carried as an optional field on its snapshot.

/** Tokens a run has used across all its agents, read from their transcripts. */
export type AgentWorkflowUsage = {
  /** Fresh input plus cache reads and cache writes. */
  input: number
  output: number
}

// Why: bounds an untrusted wire number well above any real run.
const MAX_USAGE_TOKENS = 1e12

function readCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), MAX_USAGE_TOKENS)
    : undefined
}

export function normalizeWorkflowUsage(value: unknown): AgentWorkflowUsage | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const obj = value as Record<string, unknown>
  const input = readCount(obj.input)
  const output = readCount(obj.output)
  return input === undefined || output === undefined ? undefined : { input, output }
}

export function agentWorkflowUsageEqual(
  a: AgentWorkflowUsage | undefined,
  b: AgentWorkflowUsage | undefined
): boolean {
  return a?.input === b?.input && a?.output === b?.output
}

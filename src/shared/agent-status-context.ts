// Live context-window size of a Claude chair, from the statusline's `context_window`.
// Carried as an optional status field; wire values are untrusted and bounded.

export type AgentContextSnapshot = {
  /** Tokens currently in the context window (`total_input_tokens`). */
  tokens: number
  /** Model window size, when reported. Kept for the wire only; the sidebar never shows a denominator. */
  windowSize?: number
}

// Why: bounds an untrusted number well above any real window.
const MAX_CONTEXT_TOKENS = 1e9

function readTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), MAX_CONTEXT_TOKENS)
    : undefined
}

export function normalizeContextField(value: unknown): AgentContextSnapshot | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const obj = value as Record<string, unknown>
  const tokens = readTokenCount(obj.tokens)
  if (tokens === undefined) {
    return undefined
  }
  const windowSize = readTokenCount(obj.windowSize)
  return { tokens, ...(windowSize ? { windowSize } : {}) }
}

export function agentContextEqual(
  a: AgentContextSnapshot | undefined,
  b: AgentContextSnapshot | undefined
): boolean {
  return a === b || (a?.tokens === b?.tokens && a?.windowSize === b?.windowSize)
}

import { describe, expect, it } from 'vitest'
import { agentContextEqual, normalizeContextField } from './agent-status-context'

describe('normalizeContextField', () => {
  it('keeps tokens and a positive window size', () => {
    expect(normalizeContextField({ tokens: 12, windowSize: 200_000 })).toEqual({
      tokens: 12,
      windowSize: 200_000
    })
  })

  it('drops a zero or invalid window size but keeps the tokens', () => {
    expect(normalizeContextField({ tokens: 12, windowSize: 0 })).toEqual({ tokens: 12 })
    expect(normalizeContextField({ tokens: 12, windowSize: 'big' })).toEqual({ tokens: 12 })
  })

  it('rejects anything without a finite non-negative token count', () => {
    for (const bad of [undefined, null, 'x', [], {}, { tokens: Number.NaN }, { tokens: -1 }]) {
      expect(normalizeContextField(bad)).toBeUndefined()
    }
  })
})

describe('agentContextEqual', () => {
  it('compares tokens and window size, treating two absences as equal', () => {
    expect(agentContextEqual(undefined, undefined)).toBe(true)
    expect(agentContextEqual({ tokens: 1 }, { tokens: 1 })).toBe(true)
    expect(agentContextEqual({ tokens: 1 }, { tokens: 2 })).toBe(false)
    expect(agentContextEqual({ tokens: 1 }, { tokens: 1, windowSize: 5 })).toBe(false)
    expect(agentContextEqual({ tokens: 1 }, undefined)).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { formatCompactTokenCount } from './format-token-count'

describe('formatCompactTokenCount', () => {
  it('keeps small counts exact', () => {
    expect(formatCompactTokenCount(0)).toBe('0')
    expect(formatCompactTokenCount(842)).toBe('842')
  })

  it('rounds thousands to whole k', () => {
    expect(formatCompactTokenCount(1000)).toBe('1k')
    expect(formatCompactTokenCount(312_345)).toBe('312k')
    expect(formatCompactTokenCount(450_000)).toBe('450k')
  })

  it('switches to millions with one decimal, dropping a trailing zero', () => {
    expect(formatCompactTokenCount(999_600)).toBe('1M')
    expect(formatCompactTokenCount(4_200_000)).toBe('4.2M')
    expect(formatCompactTokenCount(4_249_999)).toBe('4.2M')
    expect(formatCompactTokenCount(250_000_000)).toBe('250M')
  })

  it('clamps negatives', () => {
    expect(formatCompactTokenCount(-5)).toBe('0')
  })
})

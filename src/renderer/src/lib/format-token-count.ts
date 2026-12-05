/** Compact token count for tight sidebar rows: 842, 312k, 4.2M. */
export function formatCompactTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(tokens))
  if (n < 1000) {
    return String(n)
  }
  if (n < 999_500) {
    return `${Math.round(n / 1000)}k`
  }
  const millions = n / 1_000_000
  return `${millions >= 100 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`
}

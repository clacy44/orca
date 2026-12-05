// Number and table formatting shared by the agent-spend renderers.
export const fmtN = (n) => (n < 0 ? '-' + fmtN(-n) : n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));
export const fmtP = (x) => (x * 100).toFixed(1) + '%';
export const fmtC = (x) => '$' + x.toFixed(2);
export const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '~' : s);

export function table(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => (i === 0 ? String(c).padEnd(w[i]) : String(c).padStart(w[i]))).join('  ');
  return [line(head), w.map((x) => '-'.repeat(x)).join('  '), ...rows.map(line)].join('\n');
}

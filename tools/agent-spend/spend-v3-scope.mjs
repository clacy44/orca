// What meter v3 measures and what it cannot. The design's phase-0 measurement section quotes these lists.
export const METER_VERSION = 3;

export const V3_ITEMS = [
  'A per-main-session identity census: project dir, cwd, Claude Code version(s) per day, entrypoint, models, which root it came from, and per-root totals (the lanes delta).',
  'Chair write decomposition: growth writes against rewrite writes by cause, 5m against 1h, plus a TTL replay of 5m against 1h for main sessions.',
  'Compaction anatomy per chair: pre-compaction context, the first context after it, and the version on that day.',
  'Synthetic lines per main session per day, classified only by structural fields, never text; and the cost of the first real call after each synthetic burst or idle gap.',
  'Peaks and runaways: top 10 hours (tokens, cost, active transcripts), top 20 runs, peak concurrent subagents, p99 agents per run and cost per run.',
  'Thinking against visible output, if usage carries thinking tokens; otherwise "absent", with a count.',
  'Sibling cache sharing: the share of workflow agents\' first calls that read 50% or more of their context from cache.',
  'StructuredOutput retries: the count of StructuredOutput tool_use blocks per agent, tool names only.',
  'Price sensitivity: --read-multipliers to recompute the seat and model shares at other cache-read factors.',
];

export const NOT_MEASURABLE = [
  'first-call composition by tools, agents and skills (the system prompt is not stored)',
  'landed units of work (that needs Orca tasks or repo commits)',
  'limit consumption (that needs /usage and Orca\'s weekly %)',
];

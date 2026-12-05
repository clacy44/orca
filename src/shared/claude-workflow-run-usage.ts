// Token usage of a Claude workflow run, summed from every `agent-<id>.jsonl` in its run directory.
// Incremental by byte offset and fully async: the hook path only kicks a scan off and reads the last result.

import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentWorkflowUsage } from './agent-status-workflows'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

const TRANSCRIPT_FILE = /^agent-[A-Za-z0-9_-]{1,64}\.jsonl$/
const MAX_TRANSCRIPT_FILES = 2048
// Why: bounds the dedupe map; messages past the cap are not counted rather than risking unbounded memory.
const MAX_TRACKED_MESSAGES = 100_000
// Why: tool results can make one line huge; a line this long cannot be a usage record worth the memory.
const MAX_LINE_BYTES = 8 * 1024 * 1024
const READ_CHUNK_BYTES = 256 * 1024
const NEWLINE = 0x0a
const SYNTHETIC_MODEL = '<synthetic>'

type MessageUsage = { input: number; output: number }

export type ClaudeRunUsageScan = {
  runDir: string
  /** Bytes of each transcript already consumed, up to its last complete line. */
  offsets: Map<string, number>
  /** Last usage seen per message id; Claude rewrites a message's line as it streams. */
  messages: Map<string, MessageUsage>
  input: number
  output: number
  scannedAt?: number
  scanning?: true
  finalScanned?: true
}

export function createClaudeRunUsageScan(runDir: string): ClaudeRunUsageScan {
  return { runDir, offsets: new Map(), messages: new Map(), input: 0, output: 0 }
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Input includes cache reads and writes; null for synthetic, all-zero or id-less records (as the spend meter). */
function parseUsageLine(line: string): { id: string; usage: MessageUsage } | null {
  let record: unknown
  try {
    record = JSON.parse(line)
  } catch {
    return null
  }
  const message =
    typeof record === 'object' && record !== null
      ? (record as { message?: unknown }).message
      : undefined
  if (typeof message !== 'object' || message === null) {
    return null
  }
  const { id, model, usage } = message as { id?: unknown; model?: unknown; usage?: unknown }
  if (
    typeof id !== 'string' ||
    !id ||
    model === SYNTHETIC_MODEL ||
    typeof usage !== 'object' ||
    usage === null
  ) {
    return null
  }
  const raw = usage as Record<string, unknown>
  const parsed = {
    input:
      count(raw.input_tokens) +
      count(raw.cache_read_input_tokens) +
      count(raw.cache_creation_input_tokens),
    output: count(raw.output_tokens)
  }
  if (parsed.input === 0 && parsed.output === 0) {
    return null
  }
  return { id, usage: parsed }
}

function recordUsage(scan: ClaudeRunUsageScan, key: string, usage: MessageUsage): void {
  const previous = scan.messages.get(key)
  if (previous === undefined && scan.messages.size >= MAX_TRACKED_MESSAGES) {
    return
  }
  scan.input += usage.input - (previous?.input ?? 0)
  scan.output += usage.output - (previous?.output ?? 0)
  scan.messages.set(key, usage)
}

function consumeLine(scan: ClaudeRunUsageScan, line: Buffer): void {
  // Why: most lines carry no usage; skip them before paying for a decode and parse.
  if (!line.includes('"usage"')) {
    return
  }
  const parsed = parseUsageLine(line.toString('utf8'))
  if (parsed) {
    recordUsage(scan, parsed.id, parsed.usage)
  }
}

async function scanTranscript(scan: ClaudeRunUsageScan, file: string): Promise<void> {
  const handle = await open(join(scan.runDir, file), 'r')
  try {
    const { size } = await handle.stat()
    let position = scan.offsets.get(file) ?? 0
    if (size < position) {
      // Rewritten file: start over; per-id dedupe keeps the totals from doubling.
      position = 0
    }
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    // Why: pieces of the line still being read, joined once when its newline arrives.
    let pending: Buffer[] = []
    let pendingBytes = 0
    let pendingStart = position
    let skipping = false
    while (position < size) {
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(READ_CHUNK_BYTES, size - position),
        position
      )
      if (bytesRead === 0) {
        break
      }
      const chunkOffset = position
      position += bytesRead
      let start = 0
      for (;;) {
        const newline = chunk.subarray(0, bytesRead).indexOf(NEWLINE, start)
        if (newline === -1) {
          break
        }
        const tail = chunk.subarray(start, newline)
        if (!skipping) {
          const line = pending.length > 0 ? Buffer.concat([...pending, tail]) : tail
          consumeLine(scan, line)
        }
        pending = []
        pendingBytes = 0
        skipping = false
        start = newline + 1
        pendingStart = chunkOffset + start
      }
      if (!skipping && start < bytesRead) {
        pending.push(Buffer.from(chunk.subarray(start, bytesRead)))
        pendingBytes += bytesRead - start
        if (pendingBytes > MAX_LINE_BYTES) {
          pending = []
          pendingBytes = 0
          skipping = true
        }
      }
    }
    // Why: a trailing partial line is still being written; resume from its start.
    scan.offsets.set(file, skipping ? position : pendingStart)
  } finally {
    await handle.close()
  }
}

/** Reads what each transcript gained since the last scan. Never throws. */
export async function scanClaudeRunUsage(scan: ClaudeRunUsageScan): Promise<void> {
  let names: string[]
  try {
    names = await readdir(scan.runDir)
  } catch {
    return
  }
  const files = names
    .filter((name) => TRANSCRIPT_FILE.test(name))
    .sort()
    .slice(0, MAX_TRANSCRIPT_FILES)
  for (const file of files) {
    try {
      await scanTranscript(scan, file)
    } catch {
      continue
    }
  }
}

export function claudeRunUsageTotal(scan: ClaudeRunUsageScan): AgentWorkflowUsage | undefined {
  return scan.input > 0 || scan.output > 0 ? { input: scan.input, output: scan.output } : undefined
}

const scansByWorkflow = new WeakMap<TrackedClaudeWorkflow, ClaudeRunUsageScan>()

/** Starts a throttled background scan of the run directory; the total lands on `workflow.usage` for the next emission. */
export function refreshClaudeWorkflowUsage(
  workflow: TrackedClaudeWorkflow,
  runDir: string,
  now: number,
  intervalMs: number
): void {
  const existing = scansByWorkflow.get(workflow)
  const scan = existing?.runDir === runDir ? existing : createClaudeRunUsageScan(runDir)
  scansByWorkflow.set(workflow, scan)
  const finished = workflow.state !== 'running'
  const last = scan.scannedAt
  const throttled = last !== undefined && now >= last && now - last < intervalMs
  if (scan.scanning || (finished ? scan.finalScanned === true : throttled)) {
    return
  }
  scan.scanning = true
  scan.scannedAt = now
  void scanClaudeRunUsage(scan)
    .then(() => {
      const total = claudeRunUsageTotal(scan)
      if (total) {
        workflow.usage = total
      }
      if (finished) {
        scan.finalScanned = true
      }
    })
    .catch(() => undefined)
    .finally(() => {
      delete scan.scanning
    })
}

// Maps a workflow's background task id (its `background_tasks` entry id) to its run id
// from the launch result Claude persists in the lead transcript. Exact, unlike pairing
// run scripts, and the only route for a run launched with `scriptPath` (no script file).

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { claudeSessionDir } from './claude-subagent-spawn-details'

export const CLAUDE_LAUNCH_LOOKUP_MAX_BYTES = 32 * 1024 * 1024
const MAX_HITS_PER_ID = 64
const LINE_CLAMP_BYTES = 64 * 1024
const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/
const RUN_ID_FIELD = /"runId"\s*:\s*"(wf_[a-z0-9-]{6,64})(?![a-z0-9-])"/g
const RUN_ID_IN_DIR = /workflows(?:\\\\|\\|\/)+(wf_[a-z0-9-]{6,64})(?![a-z0-9-])/g
const TIMESTAMP_FIELD = /"timestamp"\s*:\s*"([^"]{10,40})"/
const NEWLINE = 0x0a

export type ClaudeWorkflowLaunch = { runId: string; launchedAt?: number }

type Line = { text: string; end: number; cutAtStart: boolean; cutAtEnd: boolean }
type Tail = { buffer: Buffer; partial: boolean }

function readTail(transcriptPath: string, maxBytes: number): Tail {
  const fd = openSync(transcriptPath, 'r')
  try {
    const size = fstatSync(fd).size
    const length = Math.min(size, maxBytes)
    const buffer = Buffer.allocUnsafe(length)
    let filled = 0
    while (filled < length) {
      const read = readSync(fd, buffer, filled, length - filled, size - length + filled)
      if (read <= 0) {
        break
      }
      filled += read
    }
    return {
      buffer: filled === length ? buffer : buffer.subarray(0, filled),
      // Why: with the head of the file unread, the launch line itself may be missing from the tail.
      partial: size > length
    }
  } finally {
    closeSync(fd)
  }
}

function lineAround(buffer: Buffer, at: number): Line {
  const previousBreak = at === 0 ? -1 : buffer.lastIndexOf(NEWLINE, at - 1)
  const nextBreak = buffer.indexOf(NEWLINE, at)
  const lineEnd = nextBreak === -1 ? buffer.length : nextBreak
  const start = Math.max(previousBreak + 1, at - LINE_CLAMP_BYTES, 0)
  const end = Math.min(lineEnd, at + LINE_CLAMP_BYTES)
  return {
    text: buffer.toString('utf8', start, end),
    end,
    cutAtStart: start > previousBreak + 1,
    cutAtEnd: end < lineEnd
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

type TaskIdShapes = { plain: RegExp; escaped: RegExp; text: RegExp }

/** The id as a task record's own `taskId` (plain or JSON-escaped) or as the tool text's `Task ID:`. */
function taskIdShapes(entryId: string): TaskIdShapes {
  const id = escapeRegex(entryId)
  return {
    plain: new RegExp(`"taskId"\\s*:\\s*"${id}"`),
    escaped: new RegExp(`\\\\"taskId\\\\"\\s*:\\s*\\\\"${id}\\\\"`),
    text: new RegExp(`Task ID: ${id}(?![A-Za-z0-9_-])`)
  }
}

/** Why: a partial read can start inside a later line, so only a line holding the whole launch pairing counts. */
function qualifies(line: Line, shapes: TaskIdShapes, partial: boolean): boolean {
  if (!partial) {
    return [shapes.plain, shapes.escaped, shapes.text].some((shape) => shape.test(line.text))
  }
  return (
    (shapes.plain.test(line.text) && line.text.search(RUN_ID_FIELD) !== -1) ||
    (shapes.text.test(line.text) && line.text.search(RUN_ID_IN_DIR) !== -1)
  )
}

/** Every distinct run id on the line; null when one may be cut by the line clamp. */
function runIdsOnLine(line: Line): Set<string> | null {
  // Why: ids beyond the left clamp are unseen, so the line may name a second run.
  if (line.cutAtStart) {
    return null
  }
  const runIds = new Set<string>()
  for (const pattern of [RUN_ID_FIELD, RUN_ID_IN_DIR]) {
    for (const match of line.text.matchAll(pattern)) {
      if (line.cutAtEnd && match.index + match[0].length === line.text.length) {
        return null
      }
      runIds.add(match[1])
    }
  }
  return runIds
}

function launchOnLine(line: Line): ClaudeWorkflowLaunch | null {
  const runIds = runIdsOnLine(line)
  // Why: a line naming two runs cannot say which one belongs to this task.
  if (runIds === null || runIds.size !== 1) {
    return null
  }
  const stamp = TIMESTAMP_FIELD.exec(line.text)?.[1]
  const launchedAt = stamp === undefined ? Number.NaN : Date.parse(stamp)
  return { runId: [...runIds][0], ...(Number.isFinite(launchedAt) ? { launchedAt } : {}) }
}

/** Oldest first: the task id is minted at launch, so the first qualifying line is the launch result. */
function findLaunch({ buffer, partial }: Tail, entryId: string): ClaudeWorkflowLaunch | null {
  const needle = Buffer.from(entryId)
  const shapes = taskIdShapes(entryId)
  let from = 0
  for (let hits = 0; hits < MAX_HITS_PER_ID; hits++) {
    const at = buffer.indexOf(needle, from)
    if (at === -1) {
      return null
    }
    const line = lineAround(buffer, at)
    const launch = qualifies(line, shapes, partial) ? launchOnLine(line) : null
    if (launch !== null) {
      return launch
    }
    from = Math.max(line.end, at + 1)
  }
  return null
}

/** Launch line per entry id from the transcript's tail; null when the file cannot be read. Never throws. */
export function findClaudeWorkflowRunIdsInTranscript(
  transcriptPath: unknown,
  entryIds: readonly string[],
  options: { maxBytes?: number } = {}
): Map<string, ClaudeWorkflowLaunch> | null {
  const found = new Map<string, ClaudeWorkflowLaunch>()
  try {
    const ids = [...new Set(entryIds)].filter((id) => ENTRY_ID.test(id))
    if (ids.length === 0 || claudeSessionDir(transcriptPath) === null) {
      return found
    }
    const maxBytes =
      options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : CLAUDE_LAUNCH_LOOKUP_MAX_BYTES
    const tail = readTail(transcriptPath as string, maxBytes)
    for (const id of ids) {
      const launch = findLaunch(tail, id)
      if (launch !== null) {
        found.set(id, launch)
      }
    }
  } catch {
    return null
  }
  return found
}

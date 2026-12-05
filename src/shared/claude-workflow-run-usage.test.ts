import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshClaudeWorkflowAgents } from './claude-workflow-agents'
import {
  claudeRunUsageTotal,
  createClaudeRunUsageScan,
  refreshClaudeWorkflowUsage,
  scanClaudeRunUsage
} from './claude-workflow-run-usage'
import type { TrackedClaudeWorkflow } from './claude-workflow-tracker'

const RUN_ID = 'wf_abc123'
const INTERVAL = 5000
let root: string
let runDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-run-usage-'))
  runDir = join(root, 'proj', 'sess-1', 'subagents', 'workflows', RUN_ID)
  mkdirSync(runDir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

type Usage = Record<string, number>

function record(
  id: string | undefined,
  usage: Usage | undefined,
  model = 'claude-opus-4-8'
): string {
  return JSON.stringify({
    type: 'assistant',
    message: { ...(id ? { id } : {}), model, ...(usage ? { usage } : {}) }
  })
}

function writeLines(agentId: string, lines: string[]): void {
  writeFileSync(join(runDir, `agent-${agentId}.jsonl`), `${lines.join('\n')}\n`)
}

async function total(): Promise<{ input: number; output: number } | undefined> {
  const scan = createClaudeRunUsageScan(runDir)
  await scanClaudeRunUsage(scan)
  return claudeRunUsageTotal(scan)
}

describe('scanClaudeRunUsage', () => {
  it('sums input, cache reads, cache writes and output across agents', async () => {
    writeLines('a1', [
      record('m1', {
        input_tokens: 10,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 200,
        output_tokens: 50
      })
    ])
    writeLines('a2', [record('m2', { input_tokens: 5, output_tokens: 7 })])
    expect(await total()).toEqual({ input: 1215, output: 57 })
  })

  it('counts every agent in the run, beyond the 32-agent display cap', async () => {
    for (let i = 0; i < 40; i++) {
      writeLines(`a${i}`, [record(`m${i}`, { input_tokens: 100, output_tokens: 10 })])
    }
    expect(await total()).toEqual({ input: 4000, output: 400 })
  })

  it('keeps only the last line per message id', async () => {
    writeLines('a1', [
      record('m1', { input_tokens: 10, output_tokens: 1 }),
      record('m2', { input_tokens: 20, output_tokens: 2 }),
      record('m1', { input_tokens: 10, output_tokens: 40 })
    ])
    expect(await total()).toEqual({ input: 30, output: 42 })
  })

  it('dedupes a message id across agent files', async () => {
    writeLines('a1', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    writeLines('a2', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    expect(await total()).toEqual({ input: 10, output: 5 })
  })

  it('ignores lines without a message id, as the spend meter does', async () => {
    writeLines('a1', [
      record(undefined, { input_tokens: 10, output_tokens: 1 }),
      record('m1', { input_tokens: 3, output_tokens: 2 })
    ])
    expect(await total()).toEqual({ input: 3, output: 2 })
  })

  it('drops synthetic and all-zero usage', async () => {
    writeLines('a1', [
      record('m1', { input_tokens: 999, output_tokens: 999 }, '<synthetic>'),
      record('m2', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }),
      record('m3', { input_tokens: 4, output_tokens: 6 })
    ])
    expect(await total()).toEqual({ input: 4, output: 6 })
  })

  it('ignores lines without usage, malformed lines, and non-numeric counts', async () => {
    writeLines('a1', [
      JSON.stringify({ type: 'user', message: { content: 'tell me about "usage" limits' } }),
      JSON.stringify({ type: 'user', toolUseResult: { usage: { input_tokens: 500 } } }),
      '{"message":{"usage":',
      record('m1', undefined),
      record('m2', { input_tokens: -5, output_tokens: Number.NaN }),
      record('m3', { input_tokens: 3, output_tokens: 4 })
    ])
    expect(await total()).toEqual({ input: 3, output: 4 })
  })

  it('reads only agent transcripts and returns undefined for an empty or missing run', async () => {
    writeFileSync(join(runDir, 'agent-a1.meta.json'), record('m1', { input_tokens: 9 }))
    writeFileSync(join(runDir, 'notes.jsonl'), `${record('m2', { input_tokens: 9 })}\n`)
    expect(await total()).toBeUndefined()
    const missing = createClaudeRunUsageScan(join(root, 'nope'))
    await scanClaudeRunUsage(missing)
    expect(claudeRunUsageTotal(missing)).toBeUndefined()
  })

  it('reads only what a transcript gained, and waits for a partial last line', async () => {
    const file = join(runDir, 'agent-a1.jsonl')
    writeFileSync(file, `${record('m1', { input_tokens: 10, output_tokens: 1 })}\n`)
    const scan = createClaudeRunUsageScan(runDir)
    await scanClaudeRunUsage(scan)
    expect(claudeRunUsageTotal(scan)).toEqual({ input: 10, output: 1 })

    const partial = record('m2', { input_tokens: 20, output_tokens: 2 })
    appendFileSync(file, partial.slice(0, 30))
    await scanClaudeRunUsage(scan)
    expect(claudeRunUsageTotal(scan)).toEqual({ input: 10, output: 1 })

    appendFileSync(file, `${partial.slice(30)}\n`)
    await scanClaudeRunUsage(scan)
    expect(claudeRunUsageTotal(scan)).toEqual({ input: 30, output: 3 })

    await scanClaudeRunUsage(scan)
    expect(claudeRunUsageTotal(scan)).toEqual({ input: 30, output: 3 })
  })

  it('reads lines that straddle read chunks', async () => {
    const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(300_000) } })
    writeLines('a1', [
      record('m1', { input_tokens: 1, output_tokens: 1 }),
      filler,
      record('m2', { input_tokens: 2, output_tokens: 2 }),
      filler,
      record('m3', { input_tokens: 4, output_tokens: 4 })
    ])
    expect(await total()).toEqual({ input: 7, output: 7 })
  })

  it('starts over when a transcript shrinks without double counting', async () => {
    const file = join(runDir, 'agent-a1.jsonl')
    writeFileSync(file, `${record('m1', { input_tokens: 10, output_tokens: 10 })}\n`)
    const scan = createClaudeRunUsageScan(runDir)
    await scanClaudeRunUsage(scan)
    writeFileSync(file, `${record('m1', { input_tokens: 10, output_tokens: 7 })}\n`)
    await scanClaudeRunUsage(scan)
    expect(claudeRunUsageTotal(scan)).toEqual({ input: 10, output: 7 })
  })
})

const workflow = (over: Partial<TrackedClaudeWorkflow> = {}): TrackedClaudeWorkflow => ({
  id: 'toolu_w1',
  name: 'seats',
  phases: [],
  state: 'running',
  startedAt: 1,
  launched: true,
  runId: RUN_ID,
  ...over
})

describe('refreshClaudeWorkflowUsage', () => {
  it('returns before reading and lands the total on the workflow afterwards', async () => {
    writeLines('a1', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    const wf = workflow()
    refreshClaudeWorkflowUsage(wf, runDir, 1000, INTERVAL)
    expect(wf.usage).toBeUndefined()
    await vi.waitFor(() => expect(wf.usage).toEqual({ input: 10, output: 5 }))
  })

  it('throttles a running workflow like the agent scan', async () => {
    writeLines('a1', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    const wf = workflow()
    refreshClaudeWorkflowUsage(wf, runDir, 1000, INTERVAL)
    await vi.waitFor(() => expect(wf.usage).toBeDefined())

    appendFileSync(join(runDir, 'agent-a1.jsonl'), `${record('m2', { input_tokens: 1 })}\n`)
    refreshClaudeWorkflowUsage(wf, runDir, 1000 + INTERVAL - 1, INTERVAL)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(wf.usage).toEqual({ input: 10, output: 5 })

    refreshClaudeWorkflowUsage(wf, runDir, 1000 + INTERVAL, INTERVAL)
    await vi.waitFor(() => expect(wf.usage).toEqual({ input: 11, output: 5 }))
  })

  it('scans once more after the run finishes, then stops', async () => {
    writeLines('a1', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    const wf = workflow()
    refreshClaudeWorkflowUsage(wf, runDir, 1000, INTERVAL)
    await vi.waitFor(() => expect(wf.usage).toBeDefined())

    appendFileSync(join(runDir, 'agent-a1.jsonl'), `${record('m2', { input_tokens: 1 })}\n`)
    wf.state = 'done'
    refreshClaudeWorkflowUsage(wf, runDir, 1001, INTERVAL)
    await vi.waitFor(() => expect(wf.usage).toEqual({ input: 11, output: 5 }))
    // The in-flight guard clears on a later tick; a finished run is then never scanned again.
    await new Promise((resolve) => setTimeout(resolve, 30))
    appendFileSync(join(runDir, 'agent-a1.jsonl'), `${record('m3', { input_tokens: 100 })}\n`)
    refreshClaudeWorkflowUsage(wf, runDir, 99_000, INTERVAL)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(wf.usage).toEqual({ input: 11, output: 5 })
  })

  it('is started by the agent refresh without waiting on it', async () => {
    writeLines('a1', [record('m1', { input_tokens: 10, output_tokens: 5 })])
    const wf = workflow()
    refreshClaudeWorkflowAgents(wf, join(root, 'proj', 'sess-1.jsonl'), undefined, 1000)
    expect(wf.usage).toBeUndefined()
    await vi.waitFor(() => expect(wf.usage).toEqual({ input: 10, output: 5 }))
  })

  it('leaves usage unset when the run has none', async () => {
    const wf = workflow()
    refreshClaudeWorkflowUsage(wf, runDir, 1000, INTERVAL)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(wf.usage).toBeUndefined()
  })
})

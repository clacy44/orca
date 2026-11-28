import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_LAUNCH_LOOKUP_MAX_BYTES,
  findClaudeWorkflowRunIdsInTranscript
} from './claude-workflow-launch-lookup'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, readSync: vi.fn(actual.readSync) }
})

let root: string
let transcriptPath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-launch-lookup-'))
  mkdirSync(join(root, 'proj'), { recursive: true })
  transcriptPath = join(root, 'proj', 'sess-1.jsonl')
  vi.mocked(fs.readSync).mockClear()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const structured = (taskId: string, runId: string, timestamp?: string) =>
  JSON.stringify({
    type: 'user',
    ...(timestamp ? { timestamp } : {}),
    toolUseResult: { taskId, runId }
  })

const write = (...lines: string[]) => writeFileSync(transcriptPath, `${lines.join('\n')}\n`)
const lookup = (ids: string[], maxBytes?: number) =>
  findClaudeWorkflowRunIdsInTranscript(transcriptPath, ids, maxBytes ? { maxBytes } : undefined)
const find = (ids: string[], maxBytes?: number) => lookup(ids, maxBytes) ?? new Map()

describe('findClaudeWorkflowRunIdsInTranscript', () => {
  it('reads the run id from the structured tool result next to the task id', () => {
    write('{"type":"noise"}', structured('wab12cd34', 'wf_abc123def456'))
    expect(find(['wab12cd34'])).toEqual(new Map([['wab12cd34', { runId: 'wf_abc123def456' }]]))
  })

  it('reads the run id from a text-only line with a JSON-escaped Windows transcript dir', () => {
    const dir = 'C:\\Users\\x\\proj\\sess-1\\subagents\\workflows\\wf_abc123def456'
    write(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'text', text: `Task ID: wab12cd34\nTranscripts: ${dir}` }] }
      })
    )
    expect(dir.includes('\\')).toBe(true)
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_abc123def456')
  })

  it('reads the run id from a posix transcript dir in the tool text', () => {
    write(
      JSON.stringify({
        text: 'Task ID: wab12cd34 dir /p/sess-1/subagents/workflows/wf_posix0000001'
      })
    )
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_posix0000001')
  })

  it('takes the oldest qualifying line, because the task id is minted at launch', () => {
    write(structured('wab12cd34', 'wf_launch000001'), structured('wab12cd34', 'wf_other0000002'))
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_launch000001')
  })

  it('skips lines that name the id without a run id and uses the next qualifying line', () => {
    write(
      JSON.stringify({ toolUseResult: { taskId: 'wab12cd34', status: 'running' } }),
      structured('wab12cd34', 'wf_launch000001')
    )
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_launch000001')
  })

  it('maps several entry ids in one read', () => {
    write(structured('waaaaaaaa', 'wf_run000000001'), structured('wbbbbbbbb', 'wf_run000000002'))
    const found = find(['waaaaaaaa', 'wbbbbbbbb', 'wcccccccc'])
    expect([...found].map(([id, launch]) => [id, launch.runId])).toEqual([
      ['waaaaaaaa', 'wf_run000000001'],
      ['wbbbbbbbb', 'wf_run000000002']
    ])
  })

  it('parses launchedAt from the line timestamp and omits it when unusable', () => {
    write(structured('wab12cd34', 'wf_abc123def456', '2026-11-28T10:00:00.000Z'))
    expect(find(['wab12cd34']).get('wab12cd34')?.launchedAt).toBe(
      Date.parse('2026-11-28T10:00:00Z')
    )
    write(structured('wab12cd34', 'wf_abc123def456', 'not-a-timestamp-at-all'))
    expect(find(['wab12cd34']).get('wab12cd34')).toEqual({ runId: 'wf_abc123def456' })
  })

  it('reads only the tail: a far-away line is not found and the file is not read in full', () => {
    const filler = JSON.stringify({ pad: 'x'.repeat(1000) })
    write(
      structured('wab12cd34', 'wf_abc123def456'),
      ...Array.from({ length: 400 }, () => filler),
      structured('wcd34ab12', 'wf_tail00000001')
    )
    const found = find(['wab12cd34', 'wcd34ab12'], 64 * 1024)
    expect([...found.keys()]).toEqual(['wcd34ab12'])
    const bytesRead = vi
      .mocked(fs.readSync)
      .mock.results.reduce(
        (sum, result) => sum + (result.type === 'return' ? Number(result.value) : 0),
        0
      )
    expect(bytesRead).toBeLessThanOrEqual(64 * 1024)
    expect(bytesRead).toBeGreaterThan(0)
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_abc123def456')
    expect(CLAUDE_LAUNCH_LOOKUP_MAX_BYTES).toBe(32 * 1024 * 1024)
  })

  it('does not map an id to another task record on the same later line (probe a)', () => {
    write(
      structured('waaaaaaaa', 'wf_run000000001'),
      structured('wbbbbbbbb', 'wf_run000000002'),
      JSON.stringify({
        tasks: [
          { taskId: 'waaaaaaaa', runId: 'wf_run000000001' },
          { taskId: 'wbbbbbbbb', runId: 'wf_run000000002' }
        ]
      })
    )
    const found = find(['waaaaaaaa', 'wbbbbbbbb'])
    expect(found.get('waaaaaaaa')?.runId).toBe('wf_run000000001')
    expect(found.get('wbbbbbbbb')?.runId).toBe('wf_run000000002')
    write(
      JSON.stringify({
        tasks: [
          { taskId: 'waaaaaaaa', runId: 'wf_run000000001' },
          { taskId: 'wbbbbbbbb', runId: 'wf_run000000002' }
        ]
      })
    )
    expect(find(['wbbbbbbbb']).size).toBe(0)
  })

  it('ignores chair text that names the id and another run after the launch (probe b)', () => {
    write(
      structured('waaaaaaaa', 'wf_run000000001'),
      JSON.stringify({
        type: 'assistant',
        text: 'waaaaaaaa is slow; compare /s/sess-1/subagents/workflows/wf_run000000009'
      })
    )
    expect(find(['waaaaaaaa']).get('waaaaaaaa')?.runId).toBe('wf_run000000001')
  })

  it('still finds the launch line behind many poll lines that name the id (probe c)', () => {
    const poll = JSON.stringify({ toolUseResult: { taskId: 'waaaaaaaa', status: 'running' } })
    write(structured('waaaaaaaa', 'wf_run000000001'), ...Array.from({ length: 20 }, () => poll))
    expect(find(['waaaaaaaa']).get('waaaaaaaa')?.runId).toBe('wf_run000000001')
  })

  it('does not accept a run id cut by the line clamp (probe d)', () => {
    const head = '{"text":"Task ID: '
    const dir = ' /s/sess-1/subagents/workflows/'
    // Why: the clamp window ends nine bytes into the run id, after `wf_abc123`.
    const pad = ' '.repeat(65536 - 9 - 9 - dir.length)
    write(`${head}wab12cd34${pad}${dir}wf_abc123def456"}`)
    expect(find(['wab12cd34']).size).toBe(0)
    write(`${head}wab12cd34${dir}wf_abc123def456"}`)
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_abc123def456')
  })

  it('skips a qualifying line with two distinct run ids and uses the next one (probe e)', () => {
    write(
      JSON.stringify({
        toolUseResult: {
          taskId: 'wab12cd34',
          runId: 'wf_run000000001',
          prev: '/x/workflows/wf_run000000002'
        }
      }),
      structured('wab12cd34', 'wf_run000000003')
    )
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_run000000003')
    write(
      structured('wab12cd34', 'wf_run000000001').replace(
        '}}',
        ',"again":"/workflows/wf_run000000001"}}'
      )
    )
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_run000000001')
  })

  describe('on a partial read', () => {
    const tail = 16 * 1024
    const filler = JSON.stringify({ pad: 'x'.repeat(1000) })
    const withHead = (...lines: string[]) =>
      write(...Array.from({ length: 40 }, () => filler), ...lines)

    it('refuses a later taskId line whose run comes only from a path (probe E)', () => {
      withHead(
        JSON.stringify({ taskId: 'wab12cd34', output: 'see /s/subagents/workflows/wf_other000001' })
      )
      expect(find(['wab12cd34'], tail).size).toBe(0)
      expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_other000001')
    })

    it('refuses chair text with the escaped taskId and a path (probe F), but links on a full read', () => {
      withHead(
        JSON.stringify({
          text: `${JSON.stringify({ taskId: 'wab12cd34' })} see /s/subagents/workflows/wf_other000001`
        })
      )
      expect(find(['wab12cd34'], tail).size).toBe(0)
      expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_other000001')
    })

    it('accepts the full launch pairing in either shape', () => {
      withHead(structured('waaaaaaaa', 'wf_run000000001'))
      expect(find(['waaaaaaaa'], tail).get('waaaaaaaa')?.runId).toBe('wf_run000000001')
      withHead(
        JSON.stringify({ text: 'Task ID: wbbbbbbbb dir /s/subagents/workflows/wf_run000000002' })
      )
      expect(find(['wbbbbbbbb'], tail).get('wbbbbbbbb')?.runId).toBe('wf_run000000002')
    })
  })

  it('rejects a line clamped at its start, which may hide a second run id (probe g)', () => {
    const old = '{"old":"/s/subagents/workflows/wf_run000000002","pad":"'
    const pad = 'x'.repeat(70_000)
    const record = `","taskId":"wab12cd34","runId":"wf_run000000001"}`
    write(`${old}${pad}${record}`)
    expect(find(['wab12cd34']).size).toBe(0)
    write(`${old.replace('wf_run000000002', 'wf_run000000001')}${'x'.repeat(100)}${record}`)
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_run000000001')
  })

  it('accepts the JSON-escaped taskId shape and refuses an id that merely starts with the entry id', () => {
    write(
      JSON.stringify({
        text: `${JSON.stringify({ taskId: 'wab12cd34' })} dir /s/subagents/workflows/wf_run000000001`
      }),
      JSON.stringify({ toolUseResult: { taskId: 'wab12cd34x', runId: 'wf_run000000002' } })
    )
    expect(find(['wab12cd34']).get('wab12cd34')?.runId).toBe('wf_run000000001')
    write(JSON.stringify({ toolUseResult: { taskId: 'wab12cd34x', runId: 'wf_run000000002' } }))
    expect(find(['wab12cd34']).size).toBe(0)
  })

  it('returns an empty map for an unusable path or an empty file, without throwing', () => {
    for (const bad of [undefined, 7, 'relative/sess.jsonl', '/abs/sess.txt']) {
      expect(findClaudeWorkflowRunIdsInTranscript(bad, ['wab12cd34'])?.size).toBe(0)
    }
    writeFileSync(transcriptPath, '')
    expect(lookup(['wab12cd34'])?.size).toBe(0)
  })

  it('returns null when the file cannot be read, so the caller can retry', () => {
    expect(lookup(['wab12cd34'])).toBeNull()
    mkdirSync(transcriptPath)
    expect(lookup(['wab12cd34'])).toBeNull()
  })

  it('skips hostile entry ids', () => {
    write(structured('wab12cd34', 'wf_abc123def456'))
    expect(find(['', 'a b', '../x', 'x'.repeat(65), 'wab12cd34\n']).size).toBe(0)
    expect(find(['../x', 'wab12cd34']).size).toBe(1)
  })
})

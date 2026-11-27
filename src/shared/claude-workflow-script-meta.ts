// Bounded, eval-free reader for a workflow script's `export const meta = {...}`
// literal. Scripts are untrusted: anything beyond plain data literals is rejected.

import { AGENT_STATUS_MAX_WORKFLOW_PHASES } from './agent-status-workflows'

const SCRIPT_SCAN_LIMIT = 16 * 1024
const MAX_PARSE_DEPTH = 6
const MAX_PARSE_TOKENS = 2000
const META_START = /export\s+const\s+meta\s*=\s*\{/
const IDENTIFIER_START = /[A-Za-z_$]/
const IDENTIFIER_PART = /[\w$]/
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const SIMPLE_ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
  '0': '\0'
}

class UnsupportedMeta extends Error {}

function fail(): never {
  throw new UnsupportedMeta()
}

class MetaParser {
  private pos = 0
  private tokens = 0

  constructor(private readonly src: string) {}

  /** Parses the object literal whose `{` is at `start`. */
  parseObjectAt(start: number): unknown {
    this.pos = start
    return this.parseValue(1)
  }

  private spend(): void {
    this.tokens += 1
    if (this.tokens > MAX_PARSE_TOKENS) {
      fail()
    }
  }

  private skipTrivia(): void {
    for (;;) {
      const ch = this.src[this.pos]
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos += 1
      } else if (ch === '/' && this.src[this.pos + 1] === '/') {
        const end = this.src.indexOf('\n', this.pos)
        this.pos = end === -1 ? this.src.length : end + 1
      } else if (ch === '/' && this.src[this.pos + 1] === '*') {
        const end = this.src.indexOf('*/', this.pos + 2)
        if (end === -1) {
          fail()
        }
        this.pos = end + 2
      } else {
        return
      }
    }
  }

  private expect(ch: string): void {
    this.skipTrivia()
    if (this.src[this.pos] !== ch) {
      fail()
    }
    this.pos += 1
    this.spend()
  }

  private parseValue(depth: number): unknown {
    this.skipTrivia()
    const ch = this.src[this.pos]
    if (ch === '{') {
      return this.parseObject(depth)
    }
    if (ch === '[') {
      return this.parseArray(depth)
    }
    this.spend()
    if (ch === '"' || ch === "'" || ch === '`') {
      return this.parseString(ch)
    }
    return this.parseWord()
  }

  private parseObject(depth: number): unknown {
    if (depth > MAX_PARSE_DEPTH) {
      fail()
    }
    this.expect('{')
    const result: Record<string, unknown> = Object.create(null)
    for (;;) {
      this.skipTrivia()
      if (this.src[this.pos] === '}') {
        this.expect('}')
        return result
      }
      const key = this.parseKey()
      this.expect(':')
      result[key] = this.parseValue(depth + 1)
      this.skipTrivia()
      if (this.src[this.pos] === ',') {
        this.expect(',')
      } else if (this.src[this.pos] !== '}') {
        fail()
      }
    }
  }

  private parseArray(depth: number): unknown {
    if (depth > MAX_PARSE_DEPTH) {
      fail()
    }
    this.expect('[')
    const result: unknown[] = []
    for (;;) {
      this.skipTrivia()
      if (this.src[this.pos] === ']') {
        this.expect(']')
        return result
      }
      result.push(this.parseValue(depth + 1))
      this.skipTrivia()
      if (this.src[this.pos] === ',') {
        this.expect(',')
      } else if (this.src[this.pos] !== ']') {
        fail()
      }
    }
  }

  private parseKey(): string {
    const ch = this.src[this.pos]
    this.spend()
    if (ch === '"' || ch === "'") {
      return this.parseString(ch)
    }
    if (ch === undefined || !IDENTIFIER_START.test(ch)) {
      fail()
    }
    const start = this.pos
    while (this.pos < this.src.length && IDENTIFIER_PART.test(this.src[this.pos])) {
      this.pos += 1
    }
    return this.src.slice(start, this.pos)
  }

  private parseString(quote: string): string {
    this.pos += 1
    let out = ''
    for (;;) {
      const ch = this.src[this.pos]
      if (ch === undefined) {
        fail()
      }
      if (ch === quote) {
        this.pos += 1
        return out
      }
      if (ch === '`' || (quote !== '`' && (ch === '\n' || ch === '\r'))) {
        fail()
      }
      if (quote === '`' && ch === '$' && this.src[this.pos + 1] === '{') {
        fail()
      }
      if (ch === '\\') {
        out += this.parseEscape()
        continue
      }
      out += ch
      this.pos += 1
    }
  }

  private parseEscape(): string {
    const esc = this.src[this.pos + 1]
    if (esc === undefined) {
      fail()
    }
    if (esc === 'u' || esc === 'x') {
      const width = esc === 'u' ? 4 : 2
      const hex = this.src.slice(this.pos + 2, this.pos + 2 + width)
      if (hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) {
        fail()
      }
      this.pos += 2 + width
      return String.fromCharCode(Number.parseInt(hex, 16))
    }
    this.pos += 2
    return SIMPLE_ESCAPES[esc] ?? esc
  }

  private parseWord(): unknown {
    NUMBER.lastIndex = this.pos
    const number = NUMBER.exec(this.src)
    if (number) {
      this.pos += number[0].length
      return Number(number[0])
    }
    for (const [word, value] of [
      ['true', true],
      ['false', false],
      ['null', null]
    ] as const) {
      const next = this.src[this.pos + word.length]
      if (
        this.src.startsWith(word, this.pos) &&
        (next === undefined || !IDENTIFIER_PART.test(next))
      ) {
        this.pos += word.length
        return value
      }
    }
    return fail()
  }
}

export type WorkflowScriptMeta = {
  name?: string
  description?: string
  phases: { title: string }[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads `export const meta = {...}` from the first 16 KB; null when absent or not a plain literal. */
export function parseWorkflowScriptMeta(script: string): WorkflowScriptMeta | null {
  const head = script.slice(0, SCRIPT_SCAN_LIMIT)
  const match = META_START.exec(head)
  if (!match) {
    return null
  }
  try {
    const meta = new MetaParser(head).parseObjectAt(match.index + match[0].length - 1)
    if (!isPlainObject(meta)) {
      return null
    }
    const phases: { title: string }[] = []
    if (Array.isArray(meta.phases)) {
      for (const phase of meta.phases) {
        if (isPlainObject(phase) && typeof phase.title === 'string') {
          phases.push({ title: phase.title })
        }
      }
    }
    return {
      ...(typeof meta.name === 'string' ? { name: meta.name } : {}),
      ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
      phases: phases.slice(0, AGENT_STATUS_MAX_WORKFLOW_PHASES)
    }
  } catch {
    return null
  }
}

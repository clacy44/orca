// Turns a background command's raw description/command pair into a short,
// readable title plus an optional context line. Pure, bounded, never throws.

const MAX_PARSE_LENGTH = 2000
const MAX_TITLE_LENGTH = 60
const MAX_CONTEXT_LENGTH = 100
const MAX_ENV_LISTED = 3
const MAX_SCRIPT_ARGS = 2
const MAX_ARG_LENGTH = 24
const CD_PREFIX = /^cd\s+(?:"([^"]*)"|'([^']*)'|([^\s;&]+))\s*(?:&&|;)\s*/
const ENV_PREFIX = /^([A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s"']*))(?:\s+|$)/
const TOKEN = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g
const SCRIPT_RUNNERS = new Set([
  'bash',
  'sh',
  'zsh',
  'pwsh',
  'powershell',
  'node',
  'python',
  'python3',
  'npx',
  'pnpm',
  'npm',
  'uv',
  'deno',
  'bun'
])
const SCRIPT_EXTENSION = /\.(?:sh|bash|zsh|ps1|js|mjs|cjs|ts|py|rb|pl|cmd|bat)$/i
const INLINE_CODE_FLAGS = new Set([
  '-c',
  '-e',
  '-p',
  '-command',
  '-encodedcommand',
  '-eval',
  '--eval'
])
const SHELL_OPERATOR = /^(?:&&|\|\|?|;|>>?|<|\d?>&?\d?)$/

const SECRET_NAME = /key|token|secret|pass|pwd|auth|cred|cookie|session|private/i
const MAX_SECRET_VALUE_LENGTH = 24
const REDACTED = '…'
const VALUE = String.raw`"[^"]*"|'[^']*'|[^\s"';&|]*`
const ENV_ASSIGNMENT = new RegExp(String.raw`(^|[\s;&|(:])([A-Za-z_][A-Za-z0-9_]*)=(${VALUE})`, 'g')
// PowerShell `$env:NAME = 'value'` may put spaces around `=`.
const PS_ENV_ASSIGNMENT = new RegExp(
  String.raw`(\$env:)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(${VALUE})`,
  'gi'
)
// Flag names are matched as one bounded token, then tested, so no pattern backtracks across the name.
const LONG_FLAG = /(--[\w-]+)(=|\s+)("[^"]*"|'[^']*'|\S+)/g
const SECRET_FLAG_NAME = /token|password|passwd|secret|api[-_]?key|auth|credential/i
const SECRET_HEADER_NAME = /auth|token|api[-_]?key|cookie|secret/i
const HEADER_FLAG = /(^|\s)(-H|--header)(=|\s+)(["']?)([\w-]+)(\s*:\s*)[^"'\n]*/gi
const USER_FLAG = /(^|\s)(-u|--user)(=|\s+)("[^"]*"|'[^']*'|\S+)/g
const URL_CREDENTIALS = /(\w+:\/\/)[^\s/@:]+:[^\s/@]+@/g

export type BackgroundCommandDescription = { title: string; context?: string }

function unquote(token: string): string {
  const match = /^(["'])(.*)\1$/.exec(token)
  return match ? match[2] : token
}

function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part.length > 0)
}

function lastSegment(path: string): string {
  return pathSegments(path).at(-1) ?? ''
}

function isTempPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  return (
    normalized.startsWith('/tmp/') ||
    /\/appdata\/local\/temp\//i.test(normalized) ||
    /\/temp\//i.test(normalized)
  )
}

function parentFolderName(path: string): string {
  return pathSegments(path).at(-2) ?? ''
}

/** Replaces secret-looking values (env assignments, --token/--password/--api-key/--secret flags) with `…`; bounded, never throws. */
export function redactCommandSecrets(text: string): string {
  try {
    return text
      .slice(0, MAX_PARSE_LENGTH)
      .replace(ENV_ASSIGNMENT, (match, lead: string, name: string) =>
        SECRET_NAME.test(name) ? `${lead}${name}=${REDACTED}` : match
      )
      .replace(PS_ENV_ASSIGNMENT, (match, lead: string, name: string, equals: string) =>
        SECRET_NAME.test(name) ? `${lead}${name}${equals}${REDACTED}` : match
      )
      .replace(LONG_FLAG, (match, flag: string, joint: string) =>
        SECRET_FLAG_NAME.test(flag) ? `${flag}${joint}${REDACTED}` : match
      )
      .replace(
        HEADER_FLAG,
        (
          match,
          lead: string,
          flag: string,
          joint: string,
          quote: string,
          name: string,
          colon: string
        ) =>
          SECRET_HEADER_NAME.test(name)
            ? `${lead}${flag}${joint}${quote}${name}${colon}${REDACTED}`
            : match
      )
      .replace(USER_FLAG, (match, lead: string, flag: string, joint: string, value: string) =>
        value.includes(':') ? `${lead}${flag}${joint}${REDACTED}` : match
      )
      .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
  } catch {
    return ''
  }
}

function envContext(assignments: string[]): string {
  const shown = assignments.map((assignment) => {
    const split = assignment.indexOf('=')
    const name = assignment.slice(0, split)
    const value = assignment.slice(split + 1)
    return SECRET_NAME.test(name) || value.length > MAX_SECRET_VALUE_LENGTH
      ? `${name}=${REDACTED}`
      : assignment
  })
  const listed = shown.slice(0, MAX_ENV_LISTED).join(', ')
  const more = shown.length - MAX_ENV_LISTED
  return more > 0 ? `${listed}, +${more} more` : listed
}

function scriptTitle(tokens: string[]): { title: string; temp?: string } | null {
  const head = lastSegment(unquote(tokens[0]))
    .toLowerCase()
    .replace(/\.exe$/, '')
  if (!SCRIPT_RUNNERS.has(head)) {
    return null
  }
  let index = 1
  while (index < tokens.length && tokens[index].startsWith('-')) {
    if (INLINE_CODE_FLAGS.has(tokens[index].toLowerCase())) {
      return null
    }
    index += 1
  }
  const script = tokens[index] === undefined ? '' : unquote(tokens[index])
  if (script.length === 0 || !(/[\\/]/.test(script) || SCRIPT_EXTENSION.test(script))) {
    return null
  }
  if (isTempPath(script)) {
    return { title: 'Temporary script', temp: parentFolderName(script) }
  }
  const parts = [lastSegment(script) || script]
  for (const raw of tokens.slice(index + 1)) {
    const arg = unquote(raw)
    if (
      parts.length > MAX_SCRIPT_ARGS ||
      SHELL_OPERATOR.test(arg) ||
      arg.length === 0 ||
      arg.length > MAX_ARG_LENGTH ||
      /[\\/]/.test(arg)
    ) {
      break
    }
    parts.push(arg)
  }
  return { title: parts.join(' ') }
}

function describeCommand(command: string): BackgroundCommandDescription | null {
  let rest = redactCommandSecrets(command).trim()
  let dir: string | undefined
  const env: string[] = []
  for (let changed = true; changed && rest.length > 0; ) {
    changed = false
    const cd = CD_PREFIX.exec(rest)
    if (cd) {
      dir = cd[1] ?? cd[2] ?? cd[3]
      rest = rest.slice(cd[0].length)
      changed = true
    }
    const assignment = ENV_PREFIX.exec(rest)
    if (assignment) {
      env.push(assignment[1])
      rest = rest.slice(assignment[0].length)
      changed = true
    }
  }
  const tokens = rest.match(TOKEN) ?? []
  const script = tokens.length > 0 ? scriptTitle(tokens) : null
  const contexts = [
    ...(dir !== undefined && lastSegment(dir).length > 0 ? [`in ${lastSegment(dir)}`] : []),
    ...(env.length > 0 ? [envContext(env)] : []),
    ...(script?.temp ? [script.temp] : [])
  ]
  const title = (script?.title ?? tokens.slice(0, 3).join(' ')).slice(0, MAX_TITLE_LENGTH).trim()
  if (title.length === 0 && contexts.length === 0) {
    return null
  }
  return {
    title,
    ...(contexts.length > 0 ? { context: contexts.join('; ').slice(0, MAX_CONTEXT_LENGTH) } : {})
  }
}

export function describeBackgroundCommand(input: {
  description?: string
  command?: string
  kind?: string
}): BackgroundCommandDescription {
  const description = input.description?.replace(/\s+/g, ' ').trim()
  const command = input.command?.trim()
  const parsed = command ? describeCommand(command) : null
  if (description && description !== command) {
    const summary = parsed?.title
    return {
      title: description,
      ...(summary && summary !== description ? { context: summary } : {})
    }
  }
  const fallback = input.kind?.trim() || 'Command'
  return {
    title: parsed && parsed.title.length > 0 ? parsed.title : fallback,
    ...(parsed?.context ? { context: parsed.context } : {})
  }
}

import { describe, expect, it } from 'vitest'
import { describeBackgroundCommand, redactCommandSecrets } from './background-command-description'

type Input = Parameters<typeof describeBackgroundCommand>[0]
type Expected = ReturnType<typeof describeBackgroundCommand>

const CASES: [string, Input, Expected][] = [
  [
    'cd into a run dir then a script with an arg',
    {
      command:
        "cd 'C:/Users/Calvin/orchestration/runs/ecosystem-review-2026-11-19' && bash run-seat.sh carry"
    },
    { title: 'run-seat.sh carry', context: 'in ecosystem-review-2026-11-19' }
  ],
  [
    'a quoted script path',
    { command: 'bash "C:/Users/Calvin/orchestration/runs/ecosystem-review-2026-11-19/replay.sh"' },
    { title: 'replay.sh' }
  ],
  [
    'a script in a Windows temp folder',
    { command: "bash 'C:/Users/Calvin/AppData/Local/Temp/claude/2175a6ac/x.sh'" },
    { title: 'Temporary script', context: '2175a6ac' }
  ],
  [
    'env assignments before a script with a flag',
    {
      command:
        'FARM_DB=replset FARM_PRIORITY=landing bash "C:/Users/Calvin/orchestration/runs/farm.sh" --once'
    },
    { title: 'farm.sh --once', context: 'FARM_DB=replset, FARM_PRIORITY=landing' }
  ],
  ['a plain command', { command: 'gradle test' }, { title: 'gradle test' }],
  [
    'a description equal to the command',
    { description: 'gradle test', command: ' gradle test ' },
    { title: 'gradle test' }
  ],
  [
    'a description that differs from the command',
    { description: 'Run the unit tests', command: 'gradle test' },
    { title: 'Run the unit tests', context: 'gradle test' }
  ],
  [
    'a description that differs from a script command',
    { description: 'Replay the farm', command: 'cd /srv/farm && bash replay.sh' },
    { title: 'Replay the farm', context: 'replay.sh' }
  ],
  ['a description with no command', { description: 'Watching logs' }, { title: 'Watching logs' }],
  [
    'more than three env assignments',
    { command: 'A=1 B=2 C=3 D=4 E=5 npm run build' },
    { title: 'npm run build', context: 'A=1, B=2, C=3, +2 more' }
  ],
  [
    'cd and env together',
    { command: 'cd /srv/app; NODE_ENV=prod node server.js' },
    { title: 'server.js', context: 'in app; NODE_ENV=prod' }
  ],
  [
    'repeated cd with an unquoted Windows dir',
    { command: 'cd /srv && cd C:\\work\\proj && make all' },
    { title: 'make all', context: 'in proj' }
  ],
  [
    'script args stop at a long or path-like arg',
    { command: 'python3 scripts/train.py --epochs 5 --lr 0.1 --out /tmp/out' },
    { title: 'train.py --epochs 5' }
  ],
  [
    'script args stop at a shell operator',
    { command: 'bash run.sh | tee out.log' },
    { title: 'run.sh' }
  ],
  [
    'a script under /tmp',
    { command: 'sh /tmp/build-9f2/step.sh' },
    { title: 'Temporary script', context: 'build-9f2' }
  ],
  [
    'a PowerShell script under a backslash Temp folder',
    { command: 'pwsh C:\\Users\\me\\AppData\\Local\\Temp\\job42\\go.ps1' },
    { title: 'Temporary script', context: 'job42' }
  ],
  [
    'an inline script flag falls back to the first tokens',
    { command: 'node -e "console.log(1)" --x --y' },
    { title: 'node -e "console.log(1)"' }
  ],
  [
    'a package runner without a script path',
    { command: 'npx tsx watch --clear' },
    { title: 'npx tsx watch' }
  ],
  [
    'a very long generic command is capped',
    { command: `tool ${'x'.repeat(100)} y` },
    { title: `tool ${'x'.repeat(100)}`.slice(0, 60) }
  ],
  [
    'an empty command falls back to the kind',
    { command: '  ', kind: 'monitor' },
    { title: 'monitor' }
  ],
  ['nothing at all falls back to Command', {}, { title: 'Command' }],
  [
    'a secret env value is hidden in the context and the title',
    { command: 'GITHUB_TOKEN=ghp_x npm publish' },
    { title: 'npm publish', context: 'GITHUB_TOKEN=…' }
  ],
  [
    'secret-looking names and long values are hidden, plain ones kept',
    {
      command: `API_KEY=k MY_PASSWORD=p CLOUD_SESSION=s FARM_DB=replset LONG=${'v'.repeat(30)} bash run.sh`
    },
    { title: 'run.sh', context: 'API_KEY=…, MY_PASSWORD=…, CLOUD_SESSION=…, +2 more' }
  ],
  [
    'a long non-secret env value is hidden',
    { command: `LONG=${'v'.repeat(30)} make` },
    { title: 'make', context: 'LONG=…' }
  ],
  [
    'a secret in the command never leaks through a description context',
    { description: 'Publish it', command: 'curl --token abc https://x' },
    { title: 'Publish it', context: 'curl --token …' }
  ],
  [
    'only env assignments and cd fall back',
    { command: 'cd /a && FOO=1' },
    { title: 'Command', context: 'in a; FOO=1' }
  ]
]

describe('describeBackgroundCommand', () => {
  it.each(CASES)('%s', (_name, input, expected) => {
    const result = describeBackgroundCommand(input)
    expect(result).toEqual(expected)
    expect(result.title.length).toBeGreaterThan(0)
    expect(result.title.length).toBeLessThanOrEqual(120)
  })

  it('never throws on hostile input', () => {
    for (const command of [
      '"unterminated',
      "cd '",
      'cd',
      'A=',
      '=1',
      `${'cd a && '.repeat(500)}x`,
      'x'.repeat(100_000)
    ]) {
      expect(() => describeBackgroundCommand({ command })).not.toThrow()
      expect(describeBackgroundCommand({ command }).title.length).toBeGreaterThan(0)
    }
  })
})

describe('redactCommandSecrets', () => {
  const REDACTIONS: [string, string][] = [
    ['GITHUB_TOKEN=ghp_x npm publish', 'GITHUB_TOKEN=… npm publish'],
    ['cd /a && NPM_AUTH="a b c" npm publish', 'cd /a && NPM_AUTH=… npm publish'],
    ["echo hi; DB_PASS='p w' run", 'echo hi; DB_PASS=… run'],
    ['FARM_DB=replset bash farm.sh', 'FARM_DB=replset bash farm.sh'],
    ['curl --token abc https://x', 'curl --token … https://x'],
    ['curl --token=abc https://x', 'curl --token=… https://x'],
    [
      'tool --password "p q" --api-key k1 --secret s1 go',
      'tool --password … --api-key … --secret … go'
    ],
    ['mkdir -p build && ssh -p 22 host', 'mkdir -p build && ssh -p 22 host'],
    ['docker run -p 8080:80 img', 'docker run -p 8080:80 img'],
    ['mkdir -p dir/sub', 'mkdir -p dir/sub'],
    ['x --tokenizer fast', 'x --tokenizer …'],
    ['FOO=1;TOKEN=abc x', 'FOO=1;TOKEN=… x'],
    ['FOO=1&&TOKEN=abc x', 'FOO=1&&TOKEN=… x'],
    ['curl -H "Authorization: Bearer xyz" https://h', 'curl -H "Authorization: …" https://h'],
    ["curl --header 'X-Api-Key: xyz' https://h", "curl --header 'X-Api-Key: …' https://h"],
    ['curl -H "Accept: text/html" https://h', 'curl -H "Accept: text/html" https://h'],
    ["curl -H 'X-Auth-Token: xyz' https://h", "curl -H 'X-Auth-Token: …' https://h"],
    ["curl -H 'PRIVATE-TOKEN: xyz' https://h", "curl -H 'PRIVATE-TOKEN: …' https://h"],
    [
      'curl --header="Authorization: Bearer xyz" https://h',
      'curl --header="Authorization: …" https://h'
    ],
    ['curl -u user:pass https://h', 'curl -u … https://h'],
    ['curl --user user:pass https://h', 'curl --user … https://h'],
    ["curl --user 'user:p w' https://h", 'curl --user … https://h'],
    ['curl -u user https://h', 'curl -u user https://h'],
    ['docker run -u node img', 'docker run -u node img'],
    ['git clone https://u:pw@h/x', 'git clone https://…@h/x'],
    ['tool --auth-token=xyz', 'tool --auth-token=…'],
    ['tool --access-token xyz', 'tool --access-token …'],
    ['tool --api_key xyz', 'tool --api_key …'],
    ['tool --client-secret "x y"', 'tool --client-secret …'],
    ["$env:API_KEY = 'xyz'; run", '$env:API_KEY = …; run'],
    ['ssh -p 22 host', 'ssh -p 22 host'],
    ['git clone https://h/x', 'git clone https://h/x'],
    [
      "cd 'C:/Users/Calvin/orchestration/runs/x' && bash run.sh",
      "cd 'C:/Users/Calvin/orchestration/runs/x' && bash run.sh"
    ]
  ]
  it.each(REDACTIONS)('%s', (input, expected) => {
    expect(redactCommandSecrets(input)).toBe(expected)
  })

  it('handles pathological 2000-char inputs quickly without throwing', () => {
    const unit = ['=', '-', ':', '"', "'", '--a', 'A=', '-H "a', 'x://a:', '$env:A ']
    const inputs = unit.map((u) => u.repeat(Math.ceil(2000 / u.length)).slice(0, 2000))
    inputs.push(`--token ${'-'.repeat(1990)}`, `${'a'.repeat(1990)}://${':'.repeat(8)}`)
    for (const text of inputs) {
      const started = performance.now()
      expect(() => redactCommandSecrets(text)).not.toThrow()
      expect(() => describeBackgroundCommand({ command: text })).not.toThrow()
      expect(performance.now() - started).toBeLessThan(50)
    }
  })

  it('is bounded and never throws', () => {
    for (const text of [
      '',
      'A_TOKEN=',
      '--token',
      '-p ',
      `TOKEN=${'x'.repeat(100_000)}`,
      `${'A_KEY=1 '.repeat(5000)}`
    ]) {
      expect(() => redactCommandSecrets(text)).not.toThrow()
    }
    expect(redactCommandSecrets(`TOKEN=${'x'.repeat(100_000)}`)).not.toContain('xxxx')
  })
})

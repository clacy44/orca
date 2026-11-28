import { describe, expect, it } from 'vitest'
import { describeBackgroundCommand } from './background-command-description'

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

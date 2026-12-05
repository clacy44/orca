# Context economy kit

Zero-build tools for a chair that runs reviewed work through Claude Code workflows. Plain Node 18+ and plain scripts, no packages, same on Windows and Linux. Nothing here holds private data: the standing constraints and paths arrive as arguments, and profile names default to the standard ones and can be overridden.

## Files

- `change-hash.mjs` fingerprints "the exact change": the tracked differences against a base commit plus every untracked, non-ignored file. Staging does not change the result.
- `routine-review.js` is a saved workflow: an implementer builds, a reviewer judges the exact bytes, up to two repair rounds.
- `consequence-review.js` is the same with a deep reviewer. It never runs the chair-tier gate; it hands back a Gate-3 packet.
- `delta-recheck.js` checks that earlier blocking findings are fixed in the exact current change. No implementer.
- `design-review.js` has an author write a design file and critics attack it, with up to two revision rounds.
- `census.mjs` reads settings folders and prints a safe summary: allow-listed settings, env names, agent definitions, MCP servers.
- `*.test.mjs` are the tests. Run them with `node --test`.

## The hash

    node change-hash.mjs --base <sha> [--repo <dir>] [--committed <sha>] [--list]

It prints one sha256. With `--list` it adds one row per path (path, mode, blob id or `deleted`). Rows are what `git add -A` would record, computed in a throwaway index, so line-ending rules, symlinks (link text) and submodules (the recorded commit; edits inside a submodule are not part of the change) match a later commit. It does not change the repository's index or add objects to it (the index is copied and new objects go to a temporary directory), but git itself may refresh bookkeeping files such as a split index's sharedindex file, as any read does; configured clean filters still run. Needs git 2.25 or newer. It refuses an untracked nested repository and any changed path that is not valid UTF-8. Sparse checkouts are not supported: a changed path outside the sparse definition makes it stop with an error rather than guess, so the review fails closed.

- Before acting on a verdict (repair, commit, report PASS), run it again. Act only if it equals the hash the verdict cites; otherwise the verdict is stale.
- After committing, run it with `--committed <new commit>`. Report PASS only if it still equals the verdict's hash. A new file the commit left out makes the two differ.

## Saved workflows

Copy the four `.js` files into a settings folder's `workflows/` (the lane folders too), never a repository's `.claude/`, and keep `change-hash.mjs` somewhere helpers can read; pass its absolute path as `hashTool`. Run a template by name with `args`. The settings change belongs to the owner.

Required args: `task`, `base` (a commit sha), `taskId`, `constraints` (your owner-ratified standing-constraint block, copied verbatim into every agent prompt), `extras`, `ceiling`. Also: consequence-review needs `invariantsPath` and `evidencePath`; delta-recheck needs `findings` (the earlier `open` list; `round` 2 or more escalates; `deep: true` uses the deep reviewer); design-review needs `designPath` (`critics` defaults to 2, at most 4).

Optional args: `hashTool` (absolute path to `change-hash.mjs`), `repo`, `logDir` (reviewers also write full findings there), `profiles`.

- **Profiles.** Defaults are `implementer: fast-worker-high`, `reviewer: reasoner`, `deepReviewer: deep-reasoner`, `designer` and `critic: deep-reasoner`. Other standard names: `fast-worker`, `fast-worker-low`, `deep-reasoner-max`. `profiles.extras` maps an extra role to a profile (default: the reviewer). Every profile value must be a lowercase profile name (letters, digits, hyphens); anything else returns INCOMPLETE. No call ever passes a model or effort.
- **Extras.** `[{role, mode}]`, mode `on` or `shadow`. An `on` slot runs on every unit. A `shadow` slot runs only on a 1-in-5 sample: FNV-1a 32-bit of the task id (UTF-16 code units), modulo 5, equal to 0. The return lists every slot with its state. Findings from a shadow slot are repaired like any other.
- **The gate collects the change itself.** The gate prompt holds the brief, the base and the commands, never the implementer's result. The gate runs `change-hash.mjs`, reviews exactly those bytes, cites the hash, hashes again before it returns, and returns INCOMPLETE if the tree moved. A verdict never cites a hash from the chair.
- **Resume.** To force the final gate to re-run, pass the current hash as `resumeHash` (and `resumeRound`, the first gate round that must re-run, default 1). It reaches only gate prompts from that round on, marked "never cite". Earlier stages stay cached.
- **Loops and ceiling.** Two repair rounds per tier, then ESCALATE (raise `profiles.implementer` and relaunch to move up a tier). Every agent counts against `ceiling`; reaching it returns INCOMPLETE, never PASS.
- **Return.** Under about 6,000 characters. `verdict` is PASS, `PASS_PENDING_GATE3` (consequence only), FAIL (delta only), ESCALATE or INCOMPLETE, with `hash`, `agents`, `slots`, any `open` findings, `openCount` and `next`. `openCount` is the full number of open findings; when `truncated` is true the narrative was shortened, so read the full findings from `logDir`.
- **Gate-3 packet.** `gate3` holds the base, the collection commands, the invariants path, the evidence path, the hash and the invariants hash (INCOMPLETE if the gate does not report it). These fields are never shortened. Give the chair-tier verifier exactly that plus the constraint block, no diff bytes.

The shared section between the `=== shared kit section` markers is identical in all four files, because scripts cannot import. A test enforces it; edit all four together.

## Census

    node census.mjs [--root <dir>]... [--never-marker <text>] [--claude-json <file>] [--no-default] [--json]

It covers the default Claude settings folder (`CLAUDE_CONFIG_DIR` or `~/.claude`) plus each `--root`. It prints allow-listed settings with values, env entries as names only, agent definitions (model, effort, `omitClaudeMd`, whether the body holds your never-list marker) and MCP server names with transports. It never opens credential files, never prints unknown keys or any value outside the allow-list, and never edits anything. `--claude-json` reads only the `mcpServers` key of the file you name.

The tests use `node:test` and are not part of the repository's vitest suite or CI; run them by hand: `node --test change-hash.test.mjs workflow-templates.test.mjs census.test.mjs`.

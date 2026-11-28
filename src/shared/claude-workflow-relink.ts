// Re-finds the run of a Claude workflow Orca rebuilt from `background_tasks` after a
// restart. The inventory entry carries no run id, so it is inferred from the scripts
// Claude writes at launch (`<session dir>/workflows/scripts/<slug>-<runId>.js`); a
// `<session dir>/workflows/<runId>.json` exists only once the run has ended.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { claudeSessionDir } from './claude-subagent-spawn-details'
import { findClaudeWorkflowRunIdsInTranscript } from './claude-workflow-launch-lookup'
import { resetInferredRun, type TrackedClaudeWorkflow } from './claude-workflow-tracker'

export const CLAUDE_WORKFLOW_RELINK_INTERVAL_MS = 5000
const SCRIPT_FILE = /^(.+)-(wf_[a-z0-9-]{6,64})\.js$/
const CLAUDE_WORKFLOW_RESULT_GRACE_MS = 30_000
const MAX_LAUNCH_LOOKUP_ATTEMPTS = 3
const MAX_LISTED_SCRIPTS = 512
const FALLBACK_SLUG = 'workflow'

type ScriptStat = { birthtimeMs: number; mtimeMs: number }
type Candidate = { runId: string; age: number }

/** File-name slug Claude derives from a workflow's `meta.name`. */
export function claudeWorkflowSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || FALLBACK_SLUG
  )
}

function isUnlinked(workflow: TrackedClaudeWorkflow): boolean {
  return (
    workflow.state === 'running' &&
    workflow.runId === undefined &&
    (workflow.entryId !== undefined || workflow.launched === true)
  )
}

/** Why: the fallback slug is shared by every unnamed workflow, so a script cannot be told apart. */
function isScriptPairable(workflow: TrackedClaudeWorkflow): boolean {
  return isUnlinked(workflow) && claudeWorkflowSlug(workflow.name) !== FALLBACK_SLUG
}

function needsLaunchLookup(workflow: TrackedClaudeWorkflow): boolean {
  return (
    isUnlinked(workflow) && workflow.entryId !== undefined && workflow.launchLookupDone !== true
  )
}

function awaitsRun(workflow: TrackedClaudeWorkflow): boolean {
  return isScriptPairable(workflow) || needsLaunchLookup(workflow)
}

function isInferred(workflow: TrackedClaudeWorkflow): boolean {
  return workflow.state === 'running' && workflow.relinked === true && workflow.runId !== undefined
}

/** Cheap check for callers that only want to relink when something is waiting for it. */
export function hasUnlinkedClaudeWorkflow(
  workflows: readonly TrackedClaudeWorkflow[] | undefined
): boolean {
  return workflows?.some(awaitsRun) === true
}

function isDue(workflow: TrackedClaudeWorkflow, now: number): boolean {
  const last = workflow.relinkCheckedAt
  return last === undefined || now < last || now - last >= CLAUDE_WORKFLOW_RELINK_INTERVAL_MS
}

function readCandidatesBySlug(
  workflows: readonly TrackedClaudeWorkflow[],
  wantedSlugs: ReadonlySet<string>,
  sessionDir: string,
  statFn: (path: string) => ScriptStat
): Map<string, Candidate[]> {
  const scriptsDir = join(sessionDir, 'workflows', 'scripts')
  const held = new Set(workflows.map((workflow) => workflow.runId))
  const bySlug = new Map<string, Candidate[]>()
  const scripts = readdirSync(scriptsDir)
    .map((name) => ({ name, match: SCRIPT_FILE.exec(name) }))
    .filter((script) => script.match !== null && wantedSlugs.has(script.match[1]))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .slice(0, MAX_LISTED_SCRIPTS)
  for (const { name, match } of scripts) {
    const [, slug, runId] = match as RegExpExecArray
    if (held.has(runId)) {
      continue
    }
    // Why: the run's result file is only written when it ends, so its presence means finished.
    if (existsSync(join(sessionDir, 'workflows', `${runId}.json`))) {
      continue
    }
    try {
      const stat = statFn(join(scriptsDir, name))
      // Why: birthtime carries a fractional ms while Date.now() is whole, so round down before comparing.
      const age = Math.floor(stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs)
      const list = bySlug.get(slug) ?? []
      list.push({ runId, age })
      bySlug.set(slug, list)
    } catch {
      continue
    }
  }
  return bySlug
}

/** Exact link: the launch result in the lead transcript names both the entry id and the run id. */
function linkFromLaunchLines(
  workflows: TrackedClaudeWorkflow[],
  transcriptPath: unknown,
  now: number
): boolean {
  const pending = workflows.filter(needsLaunchLookup)
  if (pending.length === 0) {
    return false
  }
  const found = findClaudeWorkflowRunIdsInTranscript(
    transcriptPath,
    pending.map((workflow) => workflow.entryId as string)
  )
  // Why: an unreadable transcript says nothing about the launch, so retry a few passes before giving up.
  if (found === null) {
    for (const workflow of pending) {
      workflow.launchLookupAttempts = (workflow.launchLookupAttempts ?? 0) + 1
      if (workflow.launchLookupAttempts >= MAX_LAUNCH_LOOKUP_ATTEMPTS) {
        workflow.launchLookupDone = true
      }
    }
    return false
  }
  let changed = false
  for (const workflow of pending) {
    workflow.launchLookupDone = true
    const launch = found.get(workflow.entryId as string)
    if (launch === undefined) {
      continue
    }
    const holder = workflows.find((other) => other !== workflow && other.runId === launch.runId)
    if (holder !== undefined) {
      // Why: a guess yields to the exact link; a real launch or earlier exact link keeps its run.
      if (holder.relinked !== true) {
        continue
      }
      resetInferredRun(holder)
      holder.relinkCheckedAt = now
    }
    workflow.runId = launch.runId
    if (launch.launchedAt !== undefined && launch.launchedAt <= now) {
      workflow.startedAt = Math.min(workflow.startedAt, launch.launchedAt)
    }
    delete workflow.agentsScannedAt
    changed = true
  }
  return changed
}

/** Gives each unlinked running workflow the run id of its script; true when any workflow changed. Never throws. */
export function relinkClaudeWorkflowRuns(
  workflows: TrackedClaudeWorkflow[],
  transcriptPath: unknown,
  now: number,
  statFn: (path: string) => ScriptStat = statSync
): boolean {
  const watched = workflows.filter((workflow) => awaitsRun(workflow) || isInferred(workflow))
  if (!watched.some((workflow) => isDue(workflow, now))) {
    return false
  }
  for (const workflow of watched) {
    workflow.relinkCheckedAt = now
  }
  const sessionDir = claudeSessionDir(transcriptPath)
  if (sessionDir === null) {
    return false
  }
  let changed = false
  // Why: a result file means the guessed run ended, but the inventory may lag; only a run still listed running after a grace period was another run's script.
  for (const workflow of watched.filter(isInferred)) {
    if (!existsSync(join(sessionDir, 'workflows', `${workflow.runId}.json`))) {
      continue
    }
    workflow.resultSeenAt ??= now
    if (now - workflow.resultSeenAt >= CLAUDE_WORKFLOW_RESULT_GRACE_MS) {
      resetInferredRun(workflow)
      workflow.relinkCheckedAt = now
      changed = true
    }
  }
  changed = linkFromLaunchLines(workflows, transcriptPath, now) || changed
  const groups = new Map<string, TrackedClaudeWorkflow[]>()
  // Why: a workflow whose exact lookup failed to read the transcript waits for the retry instead of taking a guess.
  for (const workflow of workflows.filter((w) => isScriptPairable(w) && !needsLaunchLookup(w))) {
    const slug = claudeWorkflowSlug(workflow.name)
    groups.set(slug, [...(groups.get(slug) ?? []), workflow])
  }
  if (groups.size === 0) {
    return changed
  }
  let candidates: Map<string, Candidate[]>
  try {
    candidates = readCandidatesBySlug(workflows, new Set(groups.keys()), sessionDir, statFn)
  } catch {
    return changed
  }
  for (const [slug, group] of groups) {
    const live = (candidates.get(slug) ?? []).sort(
      (a, b) => a.age - b.age || (a.runId < b.runId ? -1 : 1)
    )
    const count = Math.min(group.length, live.length)
    // Why: older leftovers are likely runs that died with an earlier Claude crash.
    for (let index = 0; index < count; index++) {
      const workflow = group[group.length - count + index]
      const { runId, age } = live[live.length - count + index]
      workflow.runId = runId
      workflow.relinked = true
      if (Number.isFinite(age) && age <= now) {
        workflow.startedAt = Math.min(workflow.startedAt, age)
      }
      delete workflow.agentsScannedAt
      changed = true
    }
  }
  return changed
}

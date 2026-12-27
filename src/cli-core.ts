// Local CLI core (status / task next / validate) over handoff, result,
// and project-snapshot files. Pure: no filesystem, no network, no
// writes. Evidence labels stay honest — a result file is agent
// reported, never locally verified by reading it.
import {
  HANDOFF_KIND,
  MAX_RESULT_BYTES,
  RESULT_KIND,
  parseResultJson,
  validateHandoff,
  type Handoff,
  type Result,
} from './handoff-contract'
import { SnapshotError, type ProjectSnapshot } from './project-snapshot'
import {
  parseAnySnapshot,
  type ProjectSnapshotV2,
} from './project-store'
import { projectKey } from './storage-keys'

export const STAGE_NAMES = [
  'Planning',
  'Tasks',
  'Design',
  'Development',
  'Testing',
  'Deploy',
] as const

export class CliUsageError extends Error {}

export type CliCommand =
  | { name: 'help' }
  | { name: 'status'; path: string; json: boolean }
  | { name: 'next'; path: string; json: boolean; limit: number }
  | { name: 'validate'; paths: string[]; json: boolean }

export const CLI_USAGE = `bikinpakeai — local, read-only CLI (no account, server, network, or token)

Usage:
  bikinpakeai status [path] [--json]
  bikinpakeai task next [path] [--json] [--limit <n>]
  bikinpakeai validate <path...> [--json]

[path] is a handoff/result/project-snapshot JSON file, or a directory
holding bikinpakeai-handoff.v3.json / bikinpakeai-result.v3.json
(legacy v1 read only when v3 is absent). Default path is the current
directory. Nothing is ever written.

Exit codes: 0 ok, 1 validation failed, 2 usage or unreadable input.`

export function parseCliArgs(argv: string[]): CliCommand {
  const [head, ...rest] = argv
  if (head === undefined || head === '--help' || head === '-h' || head === 'help')
    return { name: 'help' }
  let json = false
  let limit = 1
  const positional: string[] = []
  const args = head === 'task' ? rest : argv.slice(1)
  if (head === 'task' && args[0] !== 'next')
    throw new CliUsageError('usage: bikinpakeai task next [path] [--json] [--limit <n>]')
  const tokens = head === 'task' ? args.slice(1) : args
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--json') json = true
    else if (token === '--limit') {
      if (head !== 'task') throw new CliUsageError('--limit is only valid for task next')
      const raw = tokens[++i]
      limit = Number(raw)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new CliUsageError('--limit must be an integer between 1 and 100')
    } else if (token.startsWith('-')) throw new CliUsageError(`unknown flag ${token}`)
    else positional.push(token)
  }
  if (head === 'status') {
    if (positional.length > 1) throw new CliUsageError('status takes at most one path')
    return { name: 'status', path: positional[0] ?? '.', json }
  }
  if (head === 'task') {
    if (positional.length > 1) throw new CliUsageError('task next takes at most one path')
    return { name: 'next', path: positional[0] ?? '.', json, limit }
  }
  if (head === 'validate') {
    if (positional.length === 0)
      throw new CliUsageError('validate needs at least one path')
    return { name: 'validate', paths: positional, json }
  }
  throw new CliUsageError(`unknown command ${head}`)
}

export type Classified =
  | { kind: 'handoff'; ok: true; value: Handoff }
  | { kind: 'result'; ok: true; value: Result }
  | { kind: 'snapshot'; ok: true; value: AnySnapshot }
  | { kind: 'handoff' | 'result' | 'snapshot' | 'unknown'; ok: false; errors: string[] }

/** A project snapshot in either shipped version: v2 is what the app
 *  exports today, v1 is the legacy import-forever shape. */
export type AnySnapshot =
  | { version: 1; snapshot: ProjectSnapshot }
  | { version: 2; snapshot: ProjectSnapshotV2 }

/** Strict contract check, dispatched by the file's own kind marker. */
export function classifyAndValidate(text: string): Classified {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { kind: 'unknown', ok: false, errors: ['not valid JSON'] }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { kind: 'unknown', ok: false, errors: ['top level must be a JSON object'] }
  const root = parsed as Record<string, unknown>
  if (root.kind === HANDOFF_KIND) {
    if (new TextEncoder().encode(text).length > MAX_RESULT_BYTES)
      return {
        kind: 'handoff',
        ok: false,
        errors: [`handoff file exceeds ${MAX_RESULT_BYTES} bytes`],
      }
    const v = validateHandoff(parsed)
    return v.ok
      ? { kind: 'handoff', ok: true, value: v.value }
      : { kind: 'handoff', ok: false, errors: v.errors }
  }
  if (root.kind === RESULT_KIND) {
    const v = parseResultJson(text)
    return v.ok
      ? { kind: 'result', ok: true, value: v.value }
      : { kind: 'result', ok: false, errors: v.errors }
  }
  if (root.app === 'bikinpakeai') {
    try {
      return { kind: 'snapshot', ok: true, value: parseAnySnapshot(text) }
    } catch (e) {
      return {
        kind: 'snapshot',
        ok: false,
        errors: [e instanceof SnapshotError ? e.message : 'invalid project snapshot'],
      }
    }
  }
  return {
    kind: 'unknown',
    ok: false,
    errors: [
      `unrecognized file: expected kind "${HANDOFF_KIND}", kind "${RESULT_KIND}", or a bikinpakeai project snapshot`,
    ],
  }
}

/** A result may only overlay the handoff it answers. Matching task
 *  ids prove nothing (impl-01 exists in every export): v3 pairs must
 *  echo the exact run binding, legacy v1 pairs must share ctxId and
 *  project, and v1/v3 mixes are refused. Returns binding errors. */
export function validatePair(handoff: Handoff, result: Result): string[] {
  const errors: string[] = []
  if (handoff.schemaVersion !== result.schemaVersion)
    errors.push(
      `schema version mismatch: handoff v${handoff.schemaVersion} with result v${result.schemaVersion}`,
    )
  if (result.ctxId !== handoff.ctxId)
    errors.push(
      `ctxId mismatch: result answers ${result.ctxId}, handoff is ${handoff.ctxId} (stale or foreign result)`,
    )
  if (result.project.name !== handoff.project.name)
    errors.push(
      `project mismatch: result is for "${result.project.name}", handoff is "${handoff.project.name}"`,
    )
  if (handoff.schemaVersion === 3 && result.schemaVersion === 3) {
    for (const field of ['runId', 'specDigest', 'handoffDigest', 'baseCommit'] as const)
      if (result.run[field] !== handoff.run[field])
        errors.push(
          `run.${field} mismatch: result answers ${String(result.run[field])}, handoff run is ${String(handoff.run[field])} (stale result from a prior export)`,
        )
  }
  return errors
}

export type CliTask = {
  id: string
  title: string
  status: string
  priority: string | null
  area: string | null
  acceptance: string[]
  source: 'tasks' | 'implementation' | 'board'
}

const DONE = new Set(['done', 'skipped'])
const priorityRank = (p: string | null) =>
  p === 'High' ? 0 : p === 'Medium' ? 1 : p === 'Low' ? 2 : 3
const statusRank = (s: string) =>
  s === 'progress' || s === 'in-progress'
    ? 0
    : s === 'todo'
      ? 1
      : s === 'backlog'
        ? 2
        : s === 'blocked'
          ? 3
          : 4

/** Unfinished tasks: actionable before blocked, then priority, then
 *  status, stable within a rank. A result file's per-task status
 *  overrides the handoff status for that id. */
export function nextTasks(tasks: CliTask[], limit: number): CliTask[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => !DONE.has(task.status))
    .sort(
      (a, b) =>
        Number(a.task.status === 'blocked') -
          Number(b.task.status === 'blocked') ||
        priorityRank(a.task.priority) - priorityRank(b.task.priority) ||
        statusRank(a.task.status) - statusRank(b.task.status) ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map(({ task }) => task)
}

export function handoffTasks(handoff: Handoff, result: Result | null): CliTask[] {
  const reported = new Map((result?.tasks ?? []).map((t) => [t.id, t.status]))
  const lift =
    (source: CliTask['source']) =>
    (t: Handoff['tasks'][number]): CliTask => ({
      id: t.id,
      title: t.title,
      status: reported.get(t.id) ?? t.status,
      priority: t.priority ?? null,
      area: t.area ?? null,
      acceptance: t.acceptance,
      source,
    })
  return [
    ...handoff.tasks.map(lift('tasks')),
    ...handoff.implementation.map(lift('implementation')),
  ]
}

export function snapshotTasks(any: AnySnapshot): CliTask[] {
  const { snapshot } = any
  // v2 state is keyed by base; v1 state is keyed by projectKey(base, name).
  const board =
    any.version === 2
      ? snapshot.state['task-board']
      : snapshot.state[projectKey('task-board', snapshot.project.name)]
  if (!Array.isArray(board)) return []
  const tasks: CliTask[] = []
  for (const row of board) {
    if (!row || typeof row !== 'object') continue
    const t = row as Record<string, unknown>
    if (typeof t.id !== 'string' || typeof t.title !== 'string') continue
    tasks.push({
      id: t.id,
      title: t.title,
      status: typeof t.status === 'string' ? t.status : 'todo',
      priority: typeof t.priority === 'string' ? t.priority : null,
      area: typeof t.area === 'string' ? t.area : null,
      acceptance: Array.isArray(t.checklist)
        ? t.checklist
            .filter(
              (c): c is { text: string; done?: unknown } =>
                !!c && typeof c === 'object' &&
                typeof (c as { text?: unknown }).text === 'string' &&
                (c as { done?: unknown }).done !== true,
            )
            .map((c) => c.text)
        : [],
      source: 'board',
    })
  }
  return tasks
}

export type CliSummary = {
  project: string
  source: string
  stages: { name: string; state: string }[]
  tasks: { total: number; done: number; unfinished: number; blocked: number }
  evidence: {
    result: string
    verification: string
    locallyVerified: string
    deploy: string
  }
}

const countTasks = (tasks: CliTask[]) => ({
  total: tasks.length,
  done: tasks.filter((t) => DONE.has(t.status)).length,
  unfinished: tasks.filter((t) => !DONE.has(t.status)).length,
  blocked: tasks.filter((t) => t.status === 'blocked').length,
})

export function summarizeHandoff(
  handoff: Handoff,
  result: Result | null,
): CliSummary {
  const tasks = handoffTasks(handoff, result)
  const counts = countTasks(tasks)
  const verification = result
    ? result.verification.length === 0
      ? 'none reported (Agent reported)'
      : result.verification
          .map((v) => `${v.command}: ${v.status}`)
          .join('; ') + ' (Agent reported)'
    : 'no result file'
  return {
    project: handoff.project.name,
    source: `handoff v${handoff.schemaVersion}${result ? ` + result v${result.schemaVersion}` : ''}`,
    stages: [
      { name: 'Planning', state: 'exported in handoff' },
      { name: 'Tasks', state: `exported in handoff (${counts.total} tasks)` },
      { name: 'Design', state: `${handoff.design.screens.length} screens exported` },
      {
        name: 'Development',
        state: result
          ? `${counts.done}/${counts.total} tasks done (Agent reported)`
          : `${counts.done}/${counts.total} tasks done in handoff; no result yet`,
      },
      {
        name: 'Testing',
        state: result ? 'verification reported by agent' : 'not established (no result)',
      },
      { name: 'Deploy', state: 'not established by CLI read' },
    ],
    tasks: counts,
    evidence: {
      result: result
        ? `Agent reported: ${result.status} by ${result.agent.name}`
        : 'absent',
      verification,
      locallyVerified: 'not established by CLI read',
      deploy: 'not established by CLI read',
    },
  }
}

export function summarizeSnapshot(any: AnySnapshot): CliSummary {
  const { snapshot } = any
  const name = snapshot.project.name
  const entry = (base: string) =>
    any.version === 2
      ? snapshot.state[base]
      : snapshot.state[projectKey(base, name)]
  const stageIndex = entry('stage-v2')
  const approved = entry('approved-v2')
  const approvedSet = new Set(
    Array.isArray(approved)
      ? approved.filter((n): n is number => Number.isInteger(n))
      : [],
  )
  const tasks = snapshotTasks(any)
  const hasResult = entry('imported-result') != null
  return {
    project: name,
    source: `project snapshot v${any.version}`,
    stages: STAGE_NAMES.map((stage, i) => ({
      name: stage,
      state: approvedSet.has(i)
        ? 'approved in snapshot'
        : i === stageIndex
          ? 'current stage in snapshot'
          : 'not approved in snapshot',
    })),
    tasks: countTasks(tasks),
    evidence: {
      result: hasResult ? 'Agent reported (imported in snapshot)' : 'absent',
      verification: 'not established by CLI read',
      locallyVerified: 'not established by CLI read',
      deploy: 'not established by CLI read',
    },
  }
}

export function summarizeResultOnly(result: Result): CliSummary {
  const tasks: CliTask[] = result.tasks.map((t) => ({
    id: t.id,
    title: t.id,
    status: t.status,
    priority: null,
    area: null,
    acceptance: [],
    source: 'tasks',
  }))
  return {
    project: result.project.name,
    source: `result v${result.schemaVersion} (no handoff)`,
    stages: STAGE_NAMES.map((stage) => ({
      name: stage,
      state:
        stage === 'Development' || stage === 'Testing'
          ? 'reported by agent; handoff absent'
          : 'not established (no handoff)',
    })),
    tasks: countTasks(tasks),
    evidence: {
      result: `Agent reported: ${result.status} by ${result.agent.name}`,
      verification:
        result.verification.length === 0
          ? 'none reported (Agent reported)'
          : result.verification
              .map((v) => `${v.command}: ${v.status}`)
              .join('; ') + ' (Agent reported)',
      locallyVerified: 'not established by CLI read',
      deploy: 'not established by CLI read',
    },
  }
}

export function renderSummary(summary: CliSummary): string {
  const lines = [
    `Project: ${summary.project} (${summary.source})`,
    'Stages:',
    ...summary.stages.map((s) => `  ${s.name}: ${s.state}`),
    `Tasks: ${summary.tasks.done}/${summary.tasks.total} done, ` +
      `${summary.tasks.unfinished} unfinished, ${summary.tasks.blocked} blocked`,
    'Evidence:',
    `  Result: ${summary.evidence.result}`,
    `  Verification: ${summary.evidence.verification}`,
    `  Locally verified: ${summary.evidence.locallyVerified}`,
    `  Deploy: ${summary.evidence.deploy}`,
  ]
  return lines.join('\n')
}

export function renderNext(tasks: CliTask[]): string {
  if (tasks.length === 0) return 'No unfinished tasks.'
  return tasks
    .map((t) => {
      const meta = [t.priority, t.area, t.status].filter(Boolean).join(', ')
      const lines = [`${t.id} — ${t.title}${meta ? ` (${meta})` : ''}`]
      for (const check of t.acceptance) lines.push(`  - ${check}`)
      return lines.join('\n')
    })
    .join('\n')
}

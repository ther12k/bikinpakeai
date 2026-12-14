// Real result import (M1 Task 4): apply a validated
// bikinpakeai-result.v1.json to Development/Testing state.
// Pure logic only — the caller owns file reading and state setters, so a
// rejected result (ctx mismatch, unknown task id) changes nothing.

import {
  parseResultJson,
  type ResultTaskStatus,
  type ResultV1,
  type Validation,
} from './handoff-contract'

export type ImportedResult = ResultV1 & { importedAt: string }

export type TestingRow = {
  command: string
  status: 'passed' | 'failed' | 'skipped'
  output?: string
}

export type AppliedResult = {
  result: ImportedResult
  /** Implementation checkboxes after applying impl-* task statuses. */
  implementation: boolean[]
  /** Per-task status from the result, keyed by task id (board + impl). */
  taskStatuses: Record<string, ResultTaskStatus>
  /** Testing rows strictly from the result's verification log. */
  testingRows: TestingRow[]
}

export const implTaskId = (index: number) =>
  `impl-${String(index + 1).padStart(2, '0')}`

/**
 * Validate + match + apply a result file's text. `expectedCtxId` is the
 * ctxId of the handoff this project last exported (or would export now);
 * a result answering a different spec is rejected with no state change.
 * Re-importing the same result is idempotent. Task ids must belong to
 * the board or the implementation checklist — unknown ids reject the
 * whole file rather than silently dropping agent work.
 */
export function applyResultImport(input: {
  text: string
  expectedCtxId: string
  projectName: string
  boardTaskIds: string[]
  implementation: boolean[]
  importedAt?: Date
}): Validation<AppliedResult> {
  const parsed = parseResultJson(input.text)
  if (!parsed.ok) return parsed
  const result = parsed.value
  const errors: string[] = []
  if (result.ctxId !== input.expectedCtxId)
    errors.push(
      `ctxId mismatch: result answers ${result.ctxId}, current handoff is ${input.expectedCtxId}. Export a fresh handoff and run the agent against it.`,
    )
  if (result.project.name !== input.projectName)
    errors.push(
      `project mismatch: result is for "${result.project.name}", current project is "${input.projectName}".`,
    )
  const known = new Set([
    ...input.boardTaskIds,
    ...input.implementation.map((_, i) => implTaskId(i)),
  ])
  for (const task of result.tasks)
    if (!known.has(task.id))
      errors.push(`unknown task id "${task.id}": not in this project's board or implementation checklist.`)
  if (errors.length) return { ok: false, errors }

  const taskStatuses: Record<string, ResultTaskStatus> = {}
  const implementation = [...input.implementation]
  for (const task of result.tasks) {
    taskStatuses[task.id] = task.status
    const implIndex = input.implementation.findIndex(
      (_, i) => implTaskId(i) === task.id,
    )
    if (implIndex >= 0) implementation[implIndex] = task.status === 'done'
  }
  return {
    ok: true,
    value: {
      result: {
        ...result,
        importedAt: (input.importedAt ?? new Date()).toISOString(),
      },
      implementation,
      taskStatuses,
      testingRows: result.verification.map((v) => ({
        command: v.command,
        status: v.status,
        ...(v.output ? { output: v.output } : {}),
      })),
    },
  }
}

/** A result only counts for the exact spec ctx it answered. Any spec
 * change after import (branch switch, stack/design/plan edit, snapshot
 * reload onto a different spec) expires it: it must not pass Build or
 * Testing, and simulation must not clear that block (Dot PR#5 P1). */
export const isResultExpired = (
  imported: ImportedResult | null,
  currentCtxId: string,
) => Boolean(imported) && imported!.ctxId !== currentCtxId

/**
 * Testing passes only for a COMPLETED result whose verification all
 * passed (PR #7, Astra Check B). A partial/failed result with passing
 * checks is contradictory evidence — the agent itself says the work is
 * not done — so it must never make the project release-ready.
 */
export const realTestsPassed = (
  imported: ImportedResult | null,
  currentCtxId: string,
) =>
  Boolean(imported) &&
  imported!.status === 'completed' &&
  !isResultExpired(imported, currentCtxId) &&
  (imported!.verification?.length ?? 0) > 0 &&
  imported!.verification.every((v) => v.status === 'passed')

/** Honest-labeling rule (evidence model): mock surfaces are
 * "Simulated"; an imported result is "Agent reported" — reported is
 * not verified. "Repo matched" needs a bridge observation on top
 * (see bridge-evidence.ts). */
export const runBadge = (imported: ImportedResult | null) =>
  imported
    ? { label: `Agent reported · ${imported.agent.name}`, simulated: false }
    : { label: 'Simulated', simulated: true }

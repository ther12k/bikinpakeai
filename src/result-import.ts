// Real result import (M1 Task 4, run binding M3 PR #16): apply a
// validated bikinpakeai-result.v3.json (or legacy v1) to
// Development/Testing state.
// Pure logic only — the caller owns file reading and state setters, so a
// rejected result (ctx mismatch, unknown task id) changes nothing.

import {
  parseResultJson,
  runProvenanceOf,
  type Result,
  type ResultTaskStatus,
  type Validation,
} from './handoff-contract'
import {
  sameNullableCommit,
  shortRunId,
  type ExportedRunRecord,
  type RunProvenance,
} from './run-contract'

export type { RunProvenance }

export type ImportedResult = Result & { importedAt: string }

export type TestingRow = {
  command: string
  status: 'passed' | 'failed' | 'skipped'
  output?: string
}

export type AppliedResult = {
  result: ImportedResult
  /** 'run-v3' when the result echoes a checked run binding;
   * 'legacy-v1' for a v1 file (accepted, never upgraded). */
  provenance: RunProvenance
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
 *
 * Run binding (v3): when `expectedSpecDigest` is given (deterministic
 * from the current spec) a v3 result must echo it. When the last
 * exported run is known (`expectedRunId` + `expectedHandoffDigest` +
 * `expectedBaseCommit`, persisted at export), a v3 result must answer
 * that exact export — a stale/replayed result from an earlier run of
 * the same spec is rejected, and the echoed base must match the base
 * recorded at export, including an explicit null (a reported sha never
 * satisfies an exported null, or vice versa). `expectedBaseCommit:
 * undefined` means the export record is unknown, so no base check is
 * enforceable; `null` is a known value and is enforced.
 *
 * A legacy v1 result has no binding to check: it stays readable and
 * importable with 'legacy-v1' provenance, never upgraded — but while a
 * v3 run is active it is expired for readiness (see resultExpiry): it
 * cannot satisfy that run merely by carrying a different label.
 */
export function applyResultImport(input: {
  text: string
  expectedCtxId: string
  expectedSpecDigest?: string
  expectedRunId?: string
  expectedHandoffDigest?: string
  expectedBaseCommit?: string | null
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
  if (result.schemaVersion === 3) {
    if (
      input.expectedSpecDigest &&
      result.run.specDigest !== input.expectedSpecDigest
    )
      errors.push(
        `specDigest mismatch: result answers spec ${result.run.specDigest}, current spec is ${input.expectedSpecDigest}. Export a fresh handoff and run the agent against it.`,
      )
    if (input.expectedRunId && result.run.runId !== input.expectedRunId)
      errors.push(
        `runId mismatch: result answers run ${result.run.runId}, last exported run is ${input.expectedRunId}. A stale or replayed result cannot satisfy the current run.`,
      )
    if (
      input.expectedHandoffDigest &&
      result.run.handoffDigest !== input.expectedHandoffDigest
    )
      errors.push(
        `handoffDigest mismatch: result answers handoff ${result.run.handoffDigest}, last exported handoff is ${input.expectedHandoffDigest}.`,
      )
    if (
      input.expectedBaseCommit !== undefined &&
      !sameNullableCommit(result.run.baseCommit, input.expectedBaseCommit)
    )
      errors.push(
        `baseCommit mismatch: result echoes base ${result.run.baseCommit ?? 'null'}, last exported run started from ${input.expectedBaseCommit ?? 'null'}. A result for a different base cannot satisfy the current run.`,
      )
  }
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
      provenance: runProvenanceOf(result),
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

/** The active exported run a result must answer to count as current
 * evidence. Callers pass the persisted record only while it matches
 * the current spec ctx (see activeExportedRun); a record for another
 * ctx is ignored here too, defensively. */
export type ActiveRun = Pick<ExportedRunRecord, 'ctxId' | 'runId'> | null

export type ResultExpiry =
  | 'spec-changed'
  | 'superseded-run'
  | 'legacy-no-run-binding'

/**
 * Why an accepted result no longer counts as current evidence, or null
 * when it is current. Checked at USE time (Build/Testing/readiness/
 * pin), not only at import (Dot PR #16 P1):
 * - spec-changed: the result answered a different spec ctx. Any spec
 *   change after import (branch switch, stack/design/plan edit,
 *   snapshot reload onto a different spec) expires it; simulation must
 *   not clear that block (Dot PR#5 P1).
 * - superseded-run: a newer run of the SAME spec was exported after
 *   this result was accepted. The old result stays as history; it is
 *   not evidence for the new run and must not pass Build/Testing or
 *   readiness until the new run's result is accepted.
 * - legacy-no-run-binding: a legacy v1 result while a v3 run is
 *   active. Readable, but it cannot satisfy the active run.
 * With no active run (nothing exported for this spec, or an old
 * snapshot without a record) a ctx-matching result — v3 or legacy —
 * remains current under the pre-existing rules.
 */
export function resultExpiry(
  imported: ImportedResult | null,
  currentCtxId: string,
  activeRun?: ActiveRun,
): ResultExpiry | null {
  if (!imported) return null
  if (imported.ctxId !== currentCtxId) return 'spec-changed'
  if (!activeRun || activeRun.ctxId !== currentCtxId) return null
  if (imported.schemaVersion !== 3) return 'legacy-no-run-binding'
  if (imported.run.runId !== activeRun.runId) return 'superseded-run'
  return null
}

export const isResultExpired = (
  imported: ImportedResult | null,
  currentCtxId: string,
  activeRun?: ActiveRun,
) => resultExpiry(imported, currentCtxId, activeRun) !== null

/** The result that may be used as current evidence right now, or null
 * when the accepted result is expired/superseded history. Readiness,
 * pins, and release capture consume this, never the raw stored result. */
export const currentResult = (
  imported: ImportedResult | null,
  currentCtxId: string,
  activeRun?: ActiveRun,
): ImportedResult | null =>
  imported && !isResultExpired(imported, currentCtxId, activeRun)
    ? imported
    : null

/** User-facing expiry explanation, or null when the result is current.
 * One wording for Development, Testing, and stage-advance notices. */
export function resultExpiryMessage(
  imported: ImportedResult | null,
  currentCtxId: string,
  activeRun?: ActiveRun,
): string | null {
  const expiry = resultExpiry(imported, currentCtxId, activeRun)
  if (!imported || !expiry) return null
  if (expiry === 'spec-changed')
    return `Imported result ${imported.ctxId} is expired for the current spec (${currentCtxId}) — it cannot pass Development, Testing, or readiness. Export a fresh handoff and import its result.`
  if (expiry === 'legacy-no-run-binding')
    return `Legacy v1 result has no run binding and cannot satisfy the active run ${activeRun ? shortRunId(activeRun.runId) : ''} — it is history only and cannot pass Development, Testing, or readiness. Import the v3 result for the active run.`
  const answered =
    imported.schemaVersion === 3 ? shortRunId(imported.run.runId) : 'an earlier run'
  return `Result for ${answered} is superseded history: a newer run (${activeRun ? shortRunId(activeRun.runId) : ''}) was exported for the same spec. It cannot pass Development, Testing, or readiness until the new run's result is accepted.`
}

/**
 * Testing passes only for a COMPLETED, current result whose
 * verification all passed (PR #7, Astra Check B). A partial/failed
 * result with passing checks is contradictory evidence — the agent
 * itself says the work is not done — so it must never make the
 * project release-ready. A superseded/legacy result held by an active
 * newer run does not pass either (Dot PR #16 P1).
 */
export const realTestsPassed = (
  imported: ImportedResult | null,
  currentCtxId: string,
  activeRun?: ActiveRun,
) =>
  Boolean(imported) &&
  imported!.status === 'completed' &&
  // Defense in depth for results stored before the validator
  // cross-field check: completed + blocked/in-progress task is
  // contradictory and never passes Testing.
  (imported!.tasks ?? []).every((t) => t.status === 'done' || t.status === 'skipped') &&
  !isResultExpired(imported, currentCtxId, activeRun) &&
  (imported!.verification?.length ?? 0) > 0 &&
  imported!.verification.every((v) => v.status === 'passed')

/**
 * Build/Testing completion, separating "no active run" from "active
 * run with no result for it yet" (Dot PR #16 P2). resultExpiry(null)
 * is null — nothing imported, nothing expired — so deriving from
 * expiry alone let a manual checklist + simulated tests satisfy
 * readiness after the FIRST v3 export, before any result answered
 * that run. While a v3 run is active for the current spec, Build and
 * Testing wait for currentResult (the matching imported result);
 * manual/simulation state is only evidence when no run is active.
 * An expired imported result (spec-changed/superseded/legacy) also
 * holds both stages, as before.
 */
export function buildTestsDone(input: {
  imported: ImportedResult | null
  currentCtxId: string
  activeRun?: ActiveRun
  /** Manual implementation checklist all checked. */
  tasksDone: boolean
  /** Simulated verification all passed (pre-export manual mode). */
  simulatedTestsPassed: boolean
}): {
  buildDone: boolean
  testsDone: boolean
  /** Active v3 run exported, but no current result answers it yet. */
  awaitingActiveRunResult: boolean
} {
  const active =
    input.activeRun && input.activeRun.ctxId === input.currentCtxId
      ? input.activeRun
      : null
  const current = currentResult(
    input.imported,
    input.currentCtxId,
    input.activeRun,
  )
  const awaitingActiveRunResult = Boolean(active) && !current
  const expired = isResultExpired(
    input.imported,
    input.currentCtxId,
    input.activeRun,
  )
  // A current result with unfinished (blocked/in-progress) tasks
  // holds Build too, even if the manual checklist is all checked:
  // the board task the agent left blocked is not done.
  const currentTasksFinished =
    !current ||
    (current.tasks ?? []).every((t) => t.status === 'done' || t.status === 'skipped')
  return {
    awaitingActiveRunResult,
    buildDone:
      !awaitingActiveRunResult &&
      !expired &&
      currentTasksFinished &&
      input.tasksDone,
    testsDone: awaitingActiveRunResult
      ? false
      : input.imported
        ? realTestsPassed(
            input.imported,
            input.currentCtxId,
            input.activeRun,
          )
        : input.simulatedTestsPassed,
  }
}

/** Honest-labeling rule (evidence model): mock surfaces are
 * "Simulated"; an imported result is "Agent reported" — reported is
 * not verified. "Repo matched" needs a bridge observation on top
 * (see bridge-evidence.ts). */
export const runBadge = (imported: ImportedResult | null) =>
  imported
    ? { label: `Agent reported · ${imported.agent.name}`, simulated: false }
    : { label: 'Simulated', simulated: true }

/** Provenance line for the imported-result UI: v3 shows the short run
 * id it is bound to; legacy v1 says plainly that there is no binding.
 * Against an active newer run the label says superseded/history, so a
 * stale result never reads as the current run's evidence. */
export const runBindingLabel = (
  imported: ImportedResult,
  activeRun?: ActiveRun,
): string => {
  const expiry = resultExpiry(imported, imported.ctxId, activeRun)
  if (imported.schemaVersion === 3)
    return expiry === 'superseded-run'
      ? `Run ${shortRunId(imported.run.runId)} · superseded by ${activeRun ? shortRunId(activeRun.runId) : 'a newer run'} (history)`
      : `Run ${shortRunId(imported.run.runId)} · v3 bound`
  return expiry === 'legacy-no-run-binding'
    ? `Legacy v1 — no run binding (cannot satisfy ${activeRun ? shortRunId(activeRun.runId) : 'the active run'})`
    : 'Legacy v1 — no run binding'
}

/** Identity an import is bound to, snapshotted before the async file
 * read and rechecked after it (Dot PR #16 P2). */
export type ResultImportContext = {
  projectName: string
  ctxId: string
  specDigest: string
  /** Active exported run at snapshot time; null = none known. */
  runId: string | null
  handoffDigest: string | null
  /** Recorded base of the active run; undefined = no record known. */
  baseCommit?: string | null
}

export const sameResultImportContext = (
  a: ResultImportContext,
  b: ResultImportContext,
) =>
  a.projectName === b.projectName &&
  a.ctxId === b.ctxId &&
  a.specDigest === b.specDigest &&
  a.runId === b.runId &&
  a.handoffDigest === b.handoffDigest &&
  a.baseCommit === b.baseCommit

/**
 * Read a result file, then apply it ONLY if the project/spec/run the
 * import started under is still the current one. The snapshot is taken
 * before `readText` is awaited; `currentContext` is consulted after
 * the await, immediately before mutation — a run exported (or a spec
 * edit, or a project switch returning null) during a delayed read
 * cancels the import with zero state change instead of applying a
 * result against a snapshot that no longer exists.
 */
export async function applyResultImportAfterRead(input: {
  readText: () => Promise<string>
  snapshot: ResultImportContext
  currentContext: () => ResultImportContext | null
  apply: (text: string, context: ResultImportContext) => Validation<AppliedResult>
}): Promise<Validation<AppliedResult>> {
  const text = await input.readText()
  const current = input.currentContext()
  if (!current || !sameResultImportContext(input.snapshot, current))
    return {
      ok: false,
      errors: [
        'Project, spec, or exported run changed while the result file was being read — import cancelled, nothing changed. Re-import the result for the current run.',
      ],
    }
  return input.apply(text, current)
}

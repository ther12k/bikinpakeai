// Real result import (M1 Task 4, run binding M3 PR #16): apply a
// validated bikinpakeai-result.v3.json (or legacy v1) to
// Development/Testing state.
// Pure logic only — the caller owns file reading and state setters, so a
// rejected result (ctx mismatch, unknown task id) changes nothing.

import {
  implTaskId,
  parseResultJson,
  resultTaskMembershipErrors,
  runProvenanceOf,
  type Result,
  type ResultTaskStatus,
  type ResultV3,
  type Validation,
} from './handoff-contract'
import {
  requiredCheckMatrix,
  type ManualCheckAttestationRecord,
  type RequiredCheckId,
  type RequiredCheckMatrix,
} from './required-checks'
import {
  activeExportedRun,
  exportedRunStatus,
  selectExportedRun,
  shortRunId,
  type ExportedRunHistory,
  type ExportedRunRecord,
  type RunProvenance,
} from './run-contract'

export type { RunProvenance }
export type { ManualCheckAttestationRecord, RequiredCheckId, RequiredCheckMatrix }
export { implTaskId } from './handoff-contract'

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

export type ResultScope = { projectName: string; taskIds: readonly string[] }

export const resultScopeOf = (
  projectName: string,
  boardTaskIds: readonly string[],
  implementationCount: number,
): ResultScope => ({
  projectName,
  taskIds: [...boardTaskIds, ...Array.from({ length: implementationCount }, (_, index) => implTaskId(index))],
})

function resultScopeErrors(result: Result, scope: ResultScope): string[] {
  const errors = resultTaskMembershipErrors(result, scope.taskIds)
  if (result.project.name !== scope.projectName)
    errors.unshift(`project mismatch: result is for "${result.project.name}", current project is "${scope.projectName}".`)
  return errors
}

type ExpectedRunBinding = Partial<Pick<ExportedRunRecord, 'specDigest' | 'runId' | 'handoffDigest' | 'baseCommit'>>

export function resultRunBindingErrors(run: ResultV3['run'], expected: ExpectedRunBinding): string[] {
  const errors: string[] = []
  if (expected.specDigest && run.specDigest !== expected.specDigest)
    errors.push(`specDigest mismatch: result answers spec ${run.specDigest}, current spec is ${expected.specDigest}. Export a fresh handoff and run the agent against it.`)
  if (expected.runId && run.runId !== expected.runId)
    errors.push(`runId mismatch: result answers run ${run.runId}, last exported run is ${expected.runId}. A stale or replayed result cannot satisfy the current run.`)
  if (expected.handoffDigest && run.handoffDigest !== expected.handoffDigest)
    errors.push(`handoffDigest mismatch: result answers handoff ${run.handoffDigest}, last exported handoff is ${expected.handoffDigest}.`)
  if (expected.baseCommit !== undefined && run.baseCommit !== expected.baseCommit)
    errors.push(`baseCommit mismatch: result echoes base ${run.baseCommit ?? 'null'}, last exported run started from ${expected.baseCommit ?? 'null'}. A result for a different base cannot satisfy the current run.`)
  return errors
}

const inconsistentExportMessage = 'The recorded export has an inconsistent spec identity (ctxId and specDigest disagree). Export a fresh handoff and import its result.'

/**
 * Validate + match + apply a result file's text. `expectedCtxId` is the
 * ctxId of the handoff this project last exported (or would export now);
 * a result answering a different spec is rejected with no state change.
 * Re-importing the same result is idempotent. Task ids must belong to
 * the board or the implementation checklist — unknown ids reject the
 * whole file rather than silently dropping agent work.
 *
 * Run binding (v3): when `expectedSpecDigest` is given (deterministic
 * from the current spec) a v3 result must echo it. When the newest
 * export for that spec is known (`exportedRun`, or explicit expected binding
 * fields), a v3 result must answer
 * that exact export — a stale/replayed result from an earlier run of
 * the same spec is rejected, and the echoed base must match the base
 * recorded at export, including an explicit null (a reported sha never
 * satisfies an exported null, or vice versa). `expectedBaseCommit:
 * undefined` means the export record is unknown, so no base check is
 * enforceable; `null` is a known value and is enforced.
 *
 * A legacy v1 result stays readable, but cannot answer a current
 * intent-bound spec even if its ctxId matches.
 */
export function applyResultImport(input: {
  text: string
  expectedCtxId: string
  expectedSpecDigest?: string
  exportedRun?: ExportedRunHistory | null
  expectedRunId?: string
  expectedHandoffDigest?: string
  expectedBaseCommit?: string | null
  projectName: string
  boardTaskIds: string[]
  implementation: boolean[]
  importedAt?: Date
}): Validation<AppliedResult> {
  const { status, run: activeRun } = selectExportedRun(input.exportedRun, input.expectedCtxId, input.expectedSpecDigest)
  if (status === 'inconsistent')
    return { ok: false, errors: [inconsistentExportMessage] }
  const parsed = parseResultJson(input.text)
  if (!parsed.ok) return parsed
  const result = parsed.value
  const errors: string[] = []
  if (result.ctxId !== input.expectedCtxId)
    errors.push(
      `ctxId mismatch: result answers ${result.ctxId}, current handoff is ${input.expectedCtxId}. Export a fresh handoff and run the agent against it.`,
    )
  if (result.schemaVersion === 3) {
    errors.push(...resultRunBindingErrors(result.run, {
      specDigest: activeRun?.specDigest ?? input.expectedSpecDigest,
      runId: activeRun?.runId ?? input.expectedRunId,
      handoffDigest: activeRun?.handoffDigest ?? input.expectedHandoffDigest,
      baseCommit: activeRun ? activeRun.baseCommit : input.expectedBaseCommit,
    }))
  } else if (input.expectedSpecDigest || activeRun) {
    errors.push('Legacy v1 result does not bind approved intent. Export a fresh handoff and import its v3 result.')
  }
  errors.push(...resultScopeErrors(result, resultScopeOf(input.projectName, input.boardTaskIds, input.implementation.length)))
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

export type ResultExpiry =
  | 'spec-changed'
  | 'superseded-run'
  | 'legacy-no-run-binding'
  | 'run-binding-mismatch'
  | 'result-scope-mismatch'
  | 'inconsistent-export'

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
 * - run-binding-mismatch / result-scope-mismatch: restored evidence
 *   does not answer the active export or belongs to a different task
 *   namespace/project. Snapshot shape validation alone cannot prove this.
 * When the current spec digest is known, a matching ctxId alone is not
 * enough, including on reload without an active export record.
 */
export function resultExpiry(
  imported: ImportedResult | null,
  currentCtxId: string,
  exportedRun?: ExportedRunHistory | null,
  currentSpecDigest?: string,
  scope?: ResultScope,
): ResultExpiry | null {
  if (!imported) return null
  const { status, run } = selectExportedRun(exportedRun, currentCtxId, currentSpecDigest)
  if (status === 'inconsistent') return 'inconsistent-export'
  if (imported.ctxId !== currentCtxId) return 'spec-changed'
  if (currentSpecDigest && imported.schemaVersion !== 3) return 'legacy-no-run-binding'
  if (currentSpecDigest && imported.schemaVersion === 3 && imported.run.specDigest !== currentSpecDigest)
    return 'spec-changed'
  if (status === 'active') {
    if (imported.schemaVersion !== 3) return 'legacy-no-run-binding'
    if (imported.run.runId !== run.runId) return 'superseded-run'
    if (resultRunBindingErrors(imported.run, run).length) return 'run-binding-mismatch'
  }
  if (scope && resultScopeErrors(imported, scope).length) return 'result-scope-mismatch'
  return null
}

export const isResultExpired = (
  imported: ImportedResult | null,
  currentCtxId: string,
  exportedRun?: ExportedRunHistory | null,
  currentSpecDigest?: string,
  scope?: ResultScope,
) => resultExpiry(imported, currentCtxId, exportedRun, currentSpecDigest, scope) !== null

/** The result that may be used as current evidence right now, or null
 * when the accepted result is expired/superseded history. Readiness,
 * pins, and release capture consume this, never the raw stored result. */
export const currentResult = (
  imported: ImportedResult | null,
  currentCtxId: string,
  exportedRun?: ExportedRunHistory | null,
  currentSpecDigest?: string,
  scope?: ResultScope,
): ImportedResult | null =>
  imported && !isResultExpired(imported, currentCtxId, exportedRun, currentSpecDigest, scope)
    ? imported
    : null

/** User-facing expiry explanation, or null when the result is current.
 * One wording for Development, Testing, and stage-advance notices. */
export function resultExpiryMessage(
  imported: ImportedResult | null,
  currentCtxId: string,
  exportedRun?: ExportedRunHistory | null,
  currentSpecDigest?: string,
  scope?: ResultScope,
): string | null {
  if (exportedRunStatus(exportedRun, currentCtxId, currentSpecDigest) === 'inconsistent')
    return inconsistentExportMessage
  const expiry = resultExpiry(imported, currentCtxId, exportedRun, currentSpecDigest, scope)
  if (!imported || !expiry) return null
  const activeRun = activeExportedRun(exportedRun, currentCtxId, currentSpecDigest)
  if (expiry === 'spec-changed')
    return `Imported result ${imported.ctxId} is expired for the current spec (${currentCtxId}) — it cannot pass Development, Testing, or readiness. Export a fresh handoff and import its result.`
  if (expiry === 'legacy-no-run-binding')
    return `Legacy v1 result has no run binding and cannot satisfy ${activeRun ? `the active run ${shortRunId(activeRun.runId)}` : 'the current spec'} — it is history only and cannot pass Development, Testing, or readiness. Import a fresh v3 result.`
  if (expiry === 'run-binding-mismatch' && imported.schemaVersion === 3 && activeRun)
    return `Imported result does not match the active handoff and is history only. ${resultRunBindingErrors(imported.run, activeRun).join(' ')}`
  if (expiry === 'result-scope-mismatch' && scope)
    return `Imported result does not match this workspace and is history only. ${resultScopeErrors(imported, scope).join(' ')}`
  const answered =
    imported.schemaVersion === 3 ? shortRunId(imported.run.runId) : 'an earlier run'
  return `Result for ${answered} is superseded history: a newer run (${activeRun ? shortRunId(activeRun.runId) : ''}) was exported for the same spec. It cannot pass Development, Testing, or readiness until the new run's result is accepted.`
}

/**
 * Where an implementation item's completion claim comes from (Astra
 * re-review P1.2). Simulated and unknown-provenance checks are display
 * state only: they never establish completion. Only an agent-reported
 * `done` from the current result, or the user's own explicit manual
 * attestation, counts — and the two stay labeled separately.
 */
export type CompletionSource = 'agent' | 'manual' | 'simulated' | 'unknown' | null

/**
 * Persisted provenance, bound to the spec + result it was recorded
 * against (Astra PR #54 P1): agent-reported items count only for the
 * exact result that reported them, manual attestations only for the
 * spec (and result, when made against one) they were made under.
 * Provenance from a previous run/spec never establishes unreported
 * items in a new one. Simulated/unknown labels pass through — they
 * never establish anything either way.
 */
export type TaskSourceRecord = {
  ctxId: string
  resultKey: string | null
  sources: CompletionSource[]
}

/** Cross-tab merge for one implementation-item toggle (Astra PR56
 *  P1): apply only `index` onto the PERSISTED record — a stale tab
 *  checking item 2 must not resurrect item 1's manual attestation
 *  another tab withdrew. A persisted record bound to a different
 *  spec/result contributes no agent/manual provenance. */
export function mergeTaskSourceToggle(
  persisted: TaskSourceRecord | CompletionSource[] | null | undefined,
  ctxId: string,
  resultKey: string | null,
  index: number,
  checked: boolean,
  length: number,
  agentDoneTaskIds?: ReadonlySet<string>,
): TaskSourceRecord {
  const base = effectiveTaskSources(persisted, ctxId, resultKey, agentDoneTaskIds)
  return {
    ctxId,
    resultKey,
    sources: Array.from({ length }, (_, i) =>
      i === index ? (checked ? 'manual' : null) : (base[i] ?? null)),
  }
}

export function effectiveTaskSources(
  record: TaskSourceRecord | CompletionSource[] | null | undefined,
  ctxId: string,
  resultKey: string | null,
  /** Impl task ids the CURRENT result explicitly reports done. Agent
   *  provenance is intersected with this at use time: a matching
   *  result key alone never credits items the result does not report
   *  (snapshot provenance contradicting its embedded result). Omit =
   *  no agent item counts (fail closed). */
  agentDoneTaskIds?: ReadonlySet<string>,
): CompletionSource[] {
  // Legacy unbound array (pre-binding state): provenance was not
  // recorded against any spec/result, so agent/manual claims in it
  // establish nothing; simulated labels are kept for display.
  if (!record || Array.isArray(record))
    return (record ?? []).map((s) => (s === 'simulated' ? s : null))
  return record.sources.map((source, i) => {
    if (source === 'simulated' || source === 'unknown' || source === null)
      return source
    if (record.ctxId !== ctxId) return null
    if (source === 'agent')
      return record.resultKey !== null &&
        record.resultKey === resultKey &&
        (agentDoneTaskIds?.has(implTaskId(i)) ?? false)
        ? source
        : null
    // Manual: made in manual mode (no result) for this spec, or
    // against exactly the current result.
    return record.resultKey === null || record.resultKey === resultKey
      ? source
      : null
  })
}

/** Per-item established completion (agent/manual only), for handoff
 *  export: simulated or unrecorded items export as not done. */
export const establishedTaskDone = (
  tasks: boolean[],
  sources: CompletionSource[],
): boolean[] =>
  tasks.map(
    (checked, i) =>
      checked && (sources[i] === 'agent' || sources[i] === 'manual'),
  )

export function implementationCompletion(
  tasks: boolean[],
  sources: CompletionSource[],
  /** Authoritative implementation-item count. A short stored
   *  checklist (legacy snapshot) must not shrink the denominator:
   *  missing entries are unestablished. */
  expectedCount: number = tasks.length,
): {
  complete: boolean
  established: number
  agentReported: number
  manuallyAttested: number
  /** Checked but not established (simulated / provenance not recorded). */
  unestablished: number[]
} {
  let agentReported = 0
  let manuallyAttested = 0
  const unestablished: number[] = []
  tasks.forEach((checked, i) => {
    if (!checked) return
    if (sources[i] === 'agent') agentReported++
    else if (sources[i] === 'manual') manuallyAttested++
    else unestablished.push(i)
  })
  const established = agentReported + manuallyAttested
  return {
    complete: expectedCount > 0 && established === expectedCount,
    established,
    agentReported,
    manuallyAttested,
    unestablished,
  }
}

/**
 * Completion sources after accepting an imported result: items the
 * agent reported `done` become agent-reported; items it reported
 * not-done lose any prior claim (the agent's word on its own run
 * beats an older checkbox); unreported items keep their existing
 * source — simulation never fills them in.
 */
export function sourcesAfterImport(
  sources: CompletionSource[],
  taskStatuses: Record<string, ResultTaskStatus>,
  count: number,
): CompletionSource[] {
  return Array.from({ length: count }, (_, i) => {
    const status = taskStatuses[implTaskId(i)]
    if (status === 'done') return 'agent'
    if (status) return null
    return sources[i] ?? null
  })
}

/** Cross-tab result acceptance (Astra PR56 round11 P1): apply only
 *  the statuses the result reports onto the PERSISTED checklist and
 *  provenance — a stale tab finishing an import must not resurrect
 *  an attestation another tab withdrew while it imported. */
export function applyImportToPersisted(input: {
  persistedTasks: boolean[]
  persistedRecord: TaskSourceRecord | CompletionSource[] | null | undefined
  result: ImportedResult
  taskStatuses: Record<string, ResultTaskStatus>
  count: number
}): { tasks: boolean[]; record: TaskSourceRecord } {
  const resultKey = resultAttestationKey(input.result)
  const tasks = Array.from({ length: input.count }, (_, i) => {
    const status = input.taskStatuses[implTaskId(i)]
    return status ? status === 'done' : Boolean(input.persistedTasks[i])
  })
  return {
    tasks,
    record: {
      ctxId: input.result.ctxId,
      resultKey,
      sources: sourcesAfterImport(
        effectiveTaskSources(
          input.persistedRecord,
          input.result.ctxId,
          resultKey,
          new Set(input.result.tasks.filter((t) => t.status === 'done').map((t) => t.id)),
        ),
        input.taskStatuses,
        input.count,
      ),
    },
  }
}

/** Identity a manual check attestation binds to: the exact imported
 *  result (re-import mints a new importedAt, so attestation does not
 *  carry onto a re-imported copy), or null in manual mode. */
export const resultAttestationKey = (
  imported: ImportedResult | null,
): string | null =>
  imported
    ? `${imported.ctxId}:${imported.importedAt}:${
        imported.schemaVersion === 3 ? imported.run.runId : 'legacy-v1'
      }`
    : null

/**
 * Testing passes only when every required check (build, typecheck,
 * unit, UI) is independently established — agent-reported passed or
 * explicitly manually attested — for a COMPLETED, current result
 * (Astra re-review P1.1). One passing command establishes only its
 * own check. A partial/failed result, unfinished tasks, a failed or
 * contradictory verification row, or an expired/superseded result
 * never passes, whatever else was reported.
 */
export const realTestsPassed = (
  imported: ImportedResult | null,
  currentCtxId: string,
  exportedRun?: ExportedRunHistory | null,
  manualAttestations: Partial<Record<RequiredCheckId, boolean>> = {},
) =>
  Boolean(imported) &&
  imported!.status === 'completed' &&
  // Defense in depth for results stored before the validator
  // cross-field check: completed + blocked/in-progress task is
  // contradictory and never passes Testing.
  (imported!.tasks ?? []).every((t) => t.status === 'done' || t.status === 'skipped') &&
  !isResultExpired(imported, currentCtxId, exportedRun) &&
  requiredCheckMatrix(imported!.verification ?? [], manualAttestations)
    .satisfied

/**
 * Build/Testing completion from separated evidence sources (Astra
 * re-review P1.1 + P1.2). Simulation is not an input: simulated
 * implementation progress and simulated test rows can never satisfy
 * Build, Testing, or readiness. Build needs every implementation
 * item agent-reported done or manually attested; Testing needs the
 * full required-check matrix. While a v3 run is active with no
 * current result answering it, both wait for that result — manual
 * state alone cannot pass an exported run.
 */
export function buildTestsDone(input: {
  imported: ImportedResult | null
  currentCtxId: string
  currentSpecDigest?: string
  scope?: ResultScope
  exportedRun?: ExportedRunHistory | null
  /** Every implementation item agent-reported or manually attested
   *  (see implementationCompletion); simulated checks excluded. */
  implementationComplete: boolean
  /** Manual required-check attestations bound to the current
   *  spec/result (see manualAttestationsFor). */
  manualCheckAttestations?: Partial<Record<RequiredCheckId, boolean>>
}): {
  buildDone: boolean
  testsDone: boolean
  /** No result answers the active run, or the export identity is inconsistent. */
  awaitingActiveRunResult: boolean
  /** Required-check matrix for the current evidence (expired results
   *  contribute no rows: history never establishes a check). */
  requiredChecks: RequiredCheckMatrix
} {
  const exportStatus = exportedRunStatus(input.exportedRun, input.currentCtxId, input.currentSpecDigest)
  const expired = isResultExpired(
    input.imported,
    input.currentCtxId,
    input.exportedRun,
    input.currentSpecDigest,
    input.scope,
  )
  const current = expired ? null : input.imported
  const awaitingActiveRunResult = exportStatus === 'inconsistent' || (exportStatus === 'active' && !current)
  // A current result with unfinished (blocked/in-progress) tasks
  // holds Build too, even if every implementation item is attested:
  // the board task the agent left blocked is not done.
  const currentTasksFinished =
    !current ||
    (current.tasks ?? []).every((t) => t.status === 'done' || t.status === 'skipped')
  const requiredChecks = requiredCheckMatrix(
    current?.verification ?? [],
    // Manual attestation cannot establish checks for an expired or
    // superseded result, nor pass an active run still awaiting its
    // result.
    expired || awaitingActiveRunResult
      ? {}
      : (input.manualCheckAttestations ?? {}),
  )
  const testsDone =
    !awaitingActiveRunResult &&
    !expired &&
    currentTasksFinished &&
    (!current || current.status === 'completed') &&
    requiredChecks.satisfied
  return {
    awaitingActiveRunResult,
    requiredChecks,
    // Build is about established implementation items; a failed or
    // partial verification status holds Testing/readiness below, not
    // the implementation claim itself.
    buildDone:
      !awaitingActiveRunResult &&
      !expired &&
      currentTasksFinished &&
      input.implementationComplete,
    testsDone,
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
  activeRun?: ExportedRunRecord | null,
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
  exportedRun: ExportedRunRecord | null
}

export const sameResultImportContext = (
  a: ResultImportContext,
  b: ResultImportContext,
) =>
  a.projectName === b.projectName &&
  a.ctxId === b.ctxId &&
  a.specDigest === b.specDigest &&
  a.exportedRun?.ctxId === b.exportedRun?.ctxId &&
  a.exportedRun?.specDigest === b.exportedRun?.specDigest &&
  a.exportedRun?.runId === b.exportedRun?.runId &&
  a.exportedRun?.handoffDigest === b.exportedRun?.handoffDigest &&
  a.exportedRun?.baseCommit === b.exportedRun?.baseCommit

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

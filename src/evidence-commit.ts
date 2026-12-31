import { canonicalJson, holdIdentity, recordHoldSettlement, sameExportBinding, selectExportedRun, type ExportedRunHistory, type ExportedRunRecord, type HandoffWriteHold } from './run-contract'
import { applyImportToPersisted, currentResult, resultAttestationKey, resultRunBindingErrors, resultScopeOf, type AppliedResult, type ImportedResult, type ResultScope, type TaskSourceRecord } from './result-import'
import { specIdentityOf, type ResultV3, type SpecIdentityInput } from './handoff-contract'
import { commitSharedEvidenceBatch, createInitialDesignSettings, createInitialScreens, getStoredSessionState, getUnsavedStoredKeys, persistSharedEvidence, readPersistedValue, readSharedEvidence, type ProjectTemplate } from './model'
import { acceptanceCriteria, createInitialPlan } from './planning'
import { SCHEMA_VERSION, SNAPSHOT_APP, SnapshotError, assertStoredSchemaVersion, isProjectKey, storedProjectStateKeys, type ProjectSnapshot, type StorageLike } from './project-snapshot'
import { projectKey } from './storage-keys'
import { executionConsentStillCurrent, type ExecutionDispatchConsent } from './routing'

/** Called under the project evidence lock after confirmed delivery. The
 * receipt must be readable before removing the hold it settles. If either
 * write fails, the release gate still sees the unresolved hold. */
export function persistExportSettlement(input: {
  project: string
  confirmed: ExportedRunRecord
  observed: readonly HandoffWriteHold[]
  attemptId?: string
  superseded?: boolean
}, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): boolean {
  const { project, confirmed, observed, attemptId, superseded } = input
  const historyKey = projectKey('handoff-run', project)
  const holdsKey = projectKey('handoff-write-holds', project)
  const history = readSharedEvidence<ExportedRunHistory | null>(historyKey, null, storage)
  const holds = readSharedEvidence<HandoffWriteHold[]>(holdsKey, [], storage)
  if (!history?.value || !holds) return false
  const next = recordHoldSettlement(history.value, confirmed, holds.value, observed, attemptId, superseded)
  if (!persistSharedEvidence(historyKey, null, next, storage)) return false
  const settled = new Set(next.settledHolds?.map(holdIdentity))
  const remaining = holds.value.filter((hold) => !settled.has(holdIdentity(hold)))
  if (attemptId && remaining.some((hold) => hold.attemptId === attemptId)) return false
  return remaining.length === holds.value.length || persistSharedEvidence(holdsKey, [], remaining, storage)
}

type HandoffDispatchBinding = {
  project: string
  run: ExportedRunRecord
  previewBinding: ExportedRunRecord | null
  resultScope: ResultScope
  consent: ExecutionDispatchConsent
}
type EvidenceLock = <T>(operation: () => T) => Promise<T | null>

/** Revalidate the persisted binding and live consent before reservation or I/O. */
export async function startHandoffDispatch<T>(
  { project, run, previewBinding, resultScope, consent }: HandoffDispatchBinding,
  start: () => T, withLock: EvidenceLock, storage?: Pick<Storage, 'getItem'>,
) {
  const dispatch = await withLock(() => {
    const history = readPersistedValue<ExportedRunHistory | null>(projectKey('handoff-run', project), null, storage)
    const current = history && selectExportedRun(history.value, run.ctxId, run.specDigest)
    const active = current?.run
    const sameAsPreview = active && previewBinding ? sameExportBinding(active, previewBinding) : active === previewBinding
    const sameAsWrite = active && sameExportBinding(active, run)
    // A fresh successor may replace the binding seen at preview. An
    // identical companion may advance the generation without going stale.
    if (!current || current.status === 'inconsistent' || active?.supersededRunIds?.includes(run.runId) ||
      (!sameAsPreview && !sameAsWrite) || (active?.runId === run.runId && !sameAsWrite))
      return { ok: false as const, error: 'The handoff binding changed or was superseded — preview again before dispatch. Nothing was sent.' }
    const result = readPersistedValue<ImportedResult | null>(projectKey('imported-result', project), null, storage)
    if (!result) return { ok: false as const, error: 'Cannot read accepted handoff evidence. Nothing was sent.' }
    const accepted = currentResult(result.value, run.ctxId, history.value, run.specDigest, resultScope)
    if (accepted?.schemaVersion === 3 && accepted.run.runId === run.runId)
      return { ok: false as const, error: 'This run already has an accepted result — confirm a fresh run. Nothing was sent.' }
    if (!executionConsentStillCurrent(consent, project, run.runId))
      return { ok: false as const, error: 'Execution confirmation changed or was cancelled — confirm again before dispatch. Nothing was sent.' }
    return { ok: true as const, value: start() }
  })
  return dispatch ?? { ok: false as const, error: 'Cannot lock the handoff binding. Nothing was sent.' }
}

/** Start repository I/O inside the same lock as the durable reservation. */
export async function startRepositoryWrite<Finish, Outcome>(input: HandoffDispatchBinding & {
  reserve: () => Finish | null
  write: () => Promise<Outcome>
}, withLock: EvidenceLock, storage?: Pick<Storage, 'getItem'>) {
  const dispatch = await startHandoffDispatch(input, () => {
    const finish = input.reserve()
    if (finish === null) return { ok: false as const, error: 'Cannot write handoff: the release hold could not be saved to browser storage. Nothing was sent.' }
    return { ok: true as const, finish, outcome: input.write() }
  }, withLock, storage)
  return dispatch.ok ? dispatch.value : dispatch
}

export function preflightAttestationUpdate(input: {
  renderedEnvironment: string
  renderedPlan: unknown
  persistedEnvironment: string | null
  persistedPlan: unknown | null
  defaultCriteria?: unknown[]
  currentByEnvironment: Record<string, boolean[]>
  environment: string
  index: number
  checked: boolean
}): Record<string, boolean[]> | null {
  if (input.persistedEnvironment !== input.renderedEnvironment || input.persistedPlan === null) return null
  if (canonicalJson(normalizePlanIdentity(input.persistedPlan, { criteria: input.defaultCriteria })) !== canonicalJson(normalizePlanIdentity(input.renderedPlan, { criteria: input.defaultCriteria }))) return null
  const checks = [...(input.currentByEnvironment[input.environment] ?? [false, false, false, false, false])]
  checks[input.index] = input.checked
  return { ...input.currentByEnvironment, [input.environment]: checks }
}

export async function acceptAndNotify(accept: () => Promise<boolean>, notify: (message: string) => void): Promise<boolean> {
  const accepted = await accept()
  if (accepted) notify('Accepted bridge-detected result (Agent reported)')
  return accepted
}

export function normalizePlanIdentity(value: unknown, defaults: { criteria?: unknown[] } = {}): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const plan = value as Record<string, unknown>
  return { ...plan, criteria: plan.criteria ?? defaults.criteria ?? [] }
}

function readPersistedTemplate(project: string, storage: Pick<Storage, 'getItem'>): ProjectTemplate | null {
  const entry = readPersistedValue<unknown>('project-templates', {}, storage)
  if (!entry || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) return null
  const templates = entry.value as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(templates, project)) return 'clinic' // legacy sample has no template entry
  const template = templates[project]
  return template === 'blank' || template === 'clinic' ? template : null
}

type SpecIdentity = ReturnType<typeof specIdentityOf>
type WorkspaceIdentityInput = {
  project: string
  renderedSpec: SpecIdentity
  implementationTasks: SpecIdentityInput['implementationTasks']
  defaultAgent: string
  defaultStack: string[]
}

/** One persisted read for both capture and locked revalidation. Require the
 * identity the operator saw, but retain the full persisted inputs too so
 * changes outside the handoff hashes invalidate a queued preview. */
export function readAcceptanceWorkspace(input: WorkspaceIdentityInput, storage: Pick<Storage, 'getItem'>) {
  const { project, renderedSpec, implementationTasks } = input
  const template = readPersistedTemplate(project, storage)
  if (!template) return null
  const read = <T>(key: string, initial: T) => readPersistedValue(key, initial, storage)
  const branch = read(projectKey('branch', project), 'main')
  const plan = read(projectKey('product-plan', project), createInitialPlan(project, template))
  const board = read(projectKey('task-board', project), [] as SpecIdentityInput['boardTasks'])
  const screens = read(projectKey('screens', project), createInitialScreens(template))
  const design = read(projectKey('design', project), createInitialDesignSettings(template))
  const agent = read('coding-agent', input.defaultAgent)
  const stack = read('tech-stack', input.defaultStack)
  const stale = read(projectKey('plan-stage-review', project), [] as number[])
  if (!branch || !plan || !board || !screens || !design || !agent || !stack || !stale) return null
  const specInput: SpecIdentityInput = {
    project, template, implementationTasks,
    branch: branch.value,
    plan: { ...plan.value, criteria: plan.value.criteria ?? (template === 'clinic' ? [...acceptanceCriteria] : []) },
    boardTasks: board.value,
    screens: screens.value,
    settings: design.value,
    agent: agent.value,
    stack: stack.value,
  }
  try {
    const identity = specIdentityOf(specInput)
    if (identity.ctxId !== renderedSpec.ctxId || identity.specDigest !== renderedSpec.specDigest) return null
    return { ...specInput, ...identity, stale: stale.value }
  } catch {
    return null
  }
}

/** Both attestation handlers call this inside the lock, using the identity
 * from the render where the operator toggled the control. */
export function readAttestationBinding(input: WorkspaceIdentityInput, resultKey: string | null, storage: Pick<Storage, 'getItem'>) {
  const workspace = readAcceptanceWorkspace(input, storage)
  const result = readPersistedValue<ImportedResult | null>(projectKey('imported-result', input.project), null, storage)
  const history = readPersistedValue<ExportedRunHistory | null>(projectKey('handoff-run', input.project), null, storage)
  if (!workspace || !result || !history) return null
  const scope = resultScopeOf(input.project, workspace.boardTasks.map(({ id }) => id), workspace.implementationTasks.length)
  const effective = currentResult(result.value, workspace.ctxId, history.value, workspace.specDigest, scope)
  if (resultAttestationKey(effective) !== resultKey) return null
  return { ctxId: workspace.ctxId, resultKey, agentDone: new Set(effective?.tasks.filter((task) => task.status === 'done').map(({ id }) => id)) }
}

/** Called while holding the evidence lock, with the validated persisted
 * revision. Review markers commit or roll back with the accepted evidence. */
export function commitAcceptedResult(input: {
  project: string
  applied: AppliedResult
  persisted: { tasks: boolean[]; sources: TaskSourceRecord | null; stale: number[] }
  initialTasks: boolean[]
  initialSources: TaskSourceRecord
}, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): boolean {
  const { project, applied, persisted, initialTasks, initialSources } = input
  const merged = applyImportToPersisted({
    persistedTasks: persisted.tasks,
    persistedRecord: persisted.sources,
    result: applied.result,
    taskStatuses: applied.taskStatuses,
    count: applied.implementation.length,
  })
  const tasks = projectKey('tasks', project)
  const sources = projectKey('task-sources', project)
  const result = projectKey('imported-result', project)
  const stale = projectKey('plan-stage-review', project)
  const nextStale = persisted.stale.filter((stage) => stage !== 3 && stage !== 4)
  return commitSharedEvidenceBatch([
    () => persistSharedEvidence(tasks, initialTasks, merged.tasks, storage),
    () => persistSharedEvidence(sources, initialSources, merged.record, storage),
    () => persistSharedEvidence(result, null, applied.result, storage),
    () => nextStale.length === persisted.stale.length || persistSharedEvidence(stale, [], nextStale, storage),
  ], [tasks, sources, result, stale], storage)
}

/** Compare exactly the render fields checked for drift, using the same
 * missing-entry defaults as the workspace. All other fields are read
 * directly from durable storage, never from a component's session cache. */
export function composeCoherentBackup(
  storage: StorageLike,
  project: string,
  renderedTemplate: ProjectTemplate,
  rendered: ReadonlyArray<readonly [base: string, value: unknown, initial: unknown]>,
  defaults: Readonly<Record<string, unknown>>,
  kind: 'private-backup' | 'shareable' = 'private-backup',
): ProjectSnapshot {
  if (kind === 'private-backup') {
    const session = getStoredSessionState()
    for (const key of getUnsavedStoredKeys()) {
      if (!isProjectKey(key, project)) continue
      const persisted = readPersistedValue(key, undefined, storage)
      if (!persisted || persisted.value === undefined || canonicalJson(persisted.value) !== canonicalJson(session[key]))
        throw new SnapshotError('This workspace has unsaved edits. Free browser storage space and retry saving the edits before exporting a private backup. Keep this tab open until they are saved.')
    }
  }
  const changed = () => new SnapshotError('Workspace changed in another tab. Reload before exporting so the workspace and evidence stay coherent.')
  const template = readPersistedTemplate(project, storage)
  if (!template || template !== renderedTemplate) throw changed()
  const initialByKey = new Map(Object.entries(defaults))
  const renderedByKey = new Map<string, unknown>()
  for (const [base, value, initial] of rendered) {
    const key = projectKey(base, project)
    renderedByKey.set(key, value)
    initialByKey.set(key, initial)
  }
  const state: Record<string, unknown> = {}
  try {
    const keys = new Set([...storedProjectStateKeys(storage, project), ...initialByKey.keys()])
    for (const key of keys) {
      const persisted = readPersistedValue(key, initialByKey.get(key), storage)
      if (!persisted || (renderedByKey.has(key) && canonicalJson(persisted.value) !== canonicalJson(renderedByKey.get(key))))
        throw changed()
      // A retained legacy key may be hidden by a deletion tombstone.
      if (persisted.value !== undefined) state[key] = persisted.value
    }
  } catch { throw changed() }
  // Keep the schema gate even if key enumeration missed a version key.
  try { assertStoredSchemaVersion(storage, project) } catch (error) {
    if (error instanceof SnapshotError) throw error
    throw changed()
  }
  state[projectKey('schema-version', project)] = SCHEMA_VERSION
  return { app: SNAPSHOT_APP, schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), project: { name: project, template }, state }
}

export type AcceptanceRevision = { workspace: string; result: string }

export function captureAcceptanceRevision(input: { workspace: unknown; result: unknown }): AcceptanceRevision {
  return { workspace: canonicalJson(input.workspace), result: canonicalJson(input.result) }
}

export function acceptanceRevisionStillCurrent(expected: AcceptanceRevision, actual: { workspace: unknown; result: unknown }): boolean {
  return expected.workspace === canonicalJson(actual.workspace) && expected.result === canonicalJson(actual.result)
}

export function resultIdentityStillCurrent(input: {
  appliedResult: ImportedResult
  persistedHistory: ExportedRunHistory | null
}): boolean {
  if (input.appliedResult.schemaVersion !== 3) return input.persistedHistory === null
  const applied = input.appliedResult as ImportedResult & { run: ResultV3['run'] }
  const selected = selectExportedRun(input.persistedHistory, applied.ctxId, applied.run.specDigest)
  if (selected.status !== 'active') return false
  const persisted = selected.run as ExportedRunRecord
  return applied.run.runId === persisted.runId && resultRunBindingErrors(applied.run, persisted).length === 0
}

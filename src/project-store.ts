// Project store v2 (M2 PR #10, docs/PROJECT-SCHEMA-V2.md).
//
// IndexedDB is the primary durable project store: every project has a
// stable UUID, state is keyed by base (never by project name), and
// writes are single transactions. The existing components are
// synchronous, so localStorage remains a write-through cache that is
// hydrated from IndexedDB at boot and synced back on every edit; JSON
// snapshots (v2, plus v1 import forever) are the portable
// backup / cross-origin restore path.

import { invalidateStoredCache, type ProjectTemplate } from './model'
import {
  GLOBAL_KEYS,
  MAX_SNAPSHOT_BYTES,
  PROJECT_KEY_BASES,
  REQUIRED_STATE_BASES,
  SNAPSHOT_APP,
  SnapshotError,
  applyProjectSnapshot,
  assertStoredSchemaVersion,
  collectProjectSnapshot,
  composeProjectSnapshot,
  defaultStoredEntry,
  isValidStoredEntry,
  parseProjectSnapshot,
  restoredEvidencePin,
  type ProjectSnapshot,
  type StorageLike,
} from './project-snapshot'
import { canonicalJson, digestOf, historyRecords, holdIdentity, mergeSettledHolds, sameExportBinding, selectExportedRun, type ExportedRunHistory, type ExportedRunRecord, type HandoffWriteHold } from './run-contract'
import { resultRunBindingErrors, type ImportedResult } from './result-import'
import type { StrictEvidence } from './bridge-evidence'
import { STORAGE_PREFIX, parseProjectKey, pendingSyncKey, projectKey } from './storage-keys'
export { pendingSyncKey } from './storage-keys'

export const STORE_SCHEMA_VERSION = 2
export type ExportKind = 'private-backup' | 'shareable'

export type ProjectRecord = {
  projectId: string
  name: string
  template: ProjectTemplate
  schemaVersion: typeof STORE_SCHEMA_VERSION
  createdAt: string
  updatedAt: string
  /** Workspace state keyed by base (`branch`, `product-plan`, ...). */
  state: Record<string, unknown>
  /** Workspace-global entries captured with the project (private only). */
  globals: Record<string, unknown>
  /** Restored environment values must be reviewed before use. */
  envReviewRequired?: boolean
}

export type ProjectSummary = Pick<
  ProjectRecord,
  'projectId' | 'name' | 'template' | 'updatedAt'
>

export type ProjectSnapshotV2 = {
  app: typeof SNAPSHOT_APP
  schemaVersion: typeof STORE_SCHEMA_VERSION
  exportedAt: string
  exportKind: ExportKind
  project: { projectId: string; name: string; template: ProjectTemplate }
  state: Record<string, unknown>
  globals?: Record<string, unknown>
}

export interface ProjectStore {
  load(projectId: string): Promise<ProjectRecord | null>
  save(project: ProjectRecord): Promise<void>
  list(): Promise<ProjectSummary[]>
  export(projectId: string, kind: ExportKind): Promise<ProjectSnapshotV2>
  import(
    snapshot: ProjectSnapshotV2,
    resolution?: OverlapResolution,
  ): Promise<ImportOutcome>
}

export type OverlapResolution = 'keep-both' | 'replace' | 'skip'
export type ImportOutcome =
  | { status: 'imported'; projectId: string; envReviewRequired: boolean }
  | { status: 'already-restored'; projectId: string }
  | { status: 'skipped'; projectId: string }
  | {
      status: 'overlap'
      existing: ProjectSummary
      reason: 'uuid' | 'name'
    }

export const newProjectId = (): string =>
  globalThis.crypto?.randomUUID?.() ??
  `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isProjectId = (value: unknown): value is string =>
  typeof value === 'string' && UUID_RE.test(value)

const CHAT_BASE_RE = /^chat-[A-Za-z]+$/
export const isStateBase = (base: string): boolean =>
  (PROJECT_KEY_BASES as readonly string[]).includes(base) ||
  CHAT_BASE_RE.test(base)

/** Bases whose values may carry secrets; never in a shareable export. */
const SECRET_BASES = new Set(['environment-vars'])
const SECRET_KEY_RE = /(token|secret|password|credential|api[-_]?key)/i

function stripSecrets(
  entries: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([key]) => !SECRET_BASES.has(key) && !SECRET_KEY_RE.test(key),
    ),
  )
}

/**
 * A shareable snapshot must not transfer the sender's manual
 * attestations as the recipient's own (Astra PR #54 P2): required-
 * check attestations are dropped, manual implementation
 * provenance is cleared, and preflight attestations reset, so the
 * recipient re-attests explicitly.
 * Agent-reported/simulated labels are historical claims and stay.
 * Private-backup restoration retains attestations.
 */
export function stripManualAttestations(
  entries: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...entries }
  delete out['manual-check-attestations']
  // Environment-scoped preflight attestations are manual attestations
  // too: a shareable snapshot must not transfer them (Astra PR #55
  // P2). Reset to no attestations; private backups preserve them.
  if ('preflight' in out) out['preflight'] = {}
  const record = out['task-sources']
  const clearManual = (sources: unknown[]) =>
    sources.map((v) => (v === 'manual' ? null : v))
  if (Array.isArray(record)) out['task-sources'] = clearManual(record)
  else if (
    record &&
    typeof record === 'object' &&
    Array.isArray((record as { sources?: unknown }).sources)
  )
    out['task-sources'] = {
      ...(record as Record<string, unknown>),
      sources: clearManual(
        (record as { sources: unknown[] }).sources,
      ),
    }
  return out
}

const hasEnvValues = (record: {
  state: Record<string, unknown>
  globals?: Record<string, unknown>
}): boolean => {
  const rows = (value: unknown) => Array.isArray(value) && value.length > 0
  return rows(record.state['environment-vars']) || rows(record.globals?.['environment-vars'])
}

// --- storage backends -----------------------------------------------------

export type StoreName =
  | 'projects'
  | 'specs'
  | 'workspace'
  | 'runs'
  | 'repoBindings'
  | 'evidence'
  | 'meta'

export type PutEntry = { store: StoreName; key: string; value: unknown }
/** Compute entries using the registry read in the same write transaction. */
export type RegistryWrite = (current: Registry) => PutEntry[]

/**
 * Minimal transactional backend. `putMany` is atomic: either every
 * entry lands or none does (quota failure leaves the destination
 * unchanged, per the cross-origin restore gate).
 */
export interface StoreBackend {
  get(store: StoreName, key: string): Promise<unknown>
  all(store: StoreName): Promise<unknown[]>
  putMany(entries: PutEntry[], registryWrite?: RegistryWrite): Promise<void>
  deleteMany(entries: { store: StoreName; key: string }[]): Promise<void>
}

export class StoreQuotaError extends SnapshotError {}

const STORE_NAMES: StoreName[] = [
  'projects',
  'specs',
  'workspace',
  'runs',
  'repoBindings',
  'evidence',
  'meta',
]

/** In-memory backend for tests; optional byte quota + failure injection. */
export class MemoryBackend implements StoreBackend {
  private data = new Map<string, unknown>()
  constructor(private quotaBytes = Number.POSITIVE_INFINITY) {}
  private id = (store: StoreName, key: string) => `${store}:${key}`
  async get(store: StoreName, key: string) {
    const value = this.data.get(this.id(store, key))
    return value === undefined ? undefined : structuredClone(value)
  }
  async all(store: StoreName) {
    return [...this.data.entries()]
      .filter(([id]) => id.startsWith(`${store}:`))
      .map(([, value]) => structuredClone(value))
  }
  async putMany(entries: PutEntry[], registryWrite?: RegistryWrite) {
    const next = new Map(this.data)
    if (registryWrite) {
      const registry = structuredClone(next.get(this.id('meta', META_REGISTRY))) as Registry | undefined
      entries = [...entries, ...registryWrite(registry ?? { byName: {} })]
    }
    for (const entry of entries)
      next.set(this.id(entry.store, entry.key), structuredClone(entry.value))
    const bytes = new TextEncoder().encode(
      JSON.stringify([...next.values()]),
    ).length
    if (bytes > this.quotaBytes)
      throw new StoreQuotaError(
        'Storage quota exceeded; nothing was written. Free space and retry.',
      )
    this.data = next
  }
  async deleteMany(entries: { store: StoreName; key: string }[]) {
    for (const entry of entries) this.data.delete(this.id(entry.store, entry.key))
  }
}

/** Real IndexedDB backend (browser). One DB, conceptual stores per RFC. */
export class IndexedDbBackend implements StoreBackend {
  private db: Promise<IDBDatabase> | null = null
  constructor(private name = 'bikinpakeai-v2') {}
  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 1)
      request.onupgradeneeded = () => {
        for (const store of STORE_NAMES)
          if (!request.result.objectStoreNames.contains(store))
            request.result.createObjectStore(store)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return this.db
  }
  private async transact<T>(
    stores: StoreName[],
    mode: IDBTransactionMode,
    run: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const db = await this.open()
    const tx = db.transaction(stores, mode)
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () =>
        reject(
          tx.error?.name === 'QuotaExceededError'
            ? new StoreQuotaError(
                'Storage quota exceeded; nothing was written. Free space and retry.',
              )
            : (tx.error ?? new Error('IndexedDB transaction aborted')),
        )
      tx.onerror = () => reject(tx.error)
    })
    // A rejected callback (e.g. registry conflict) may abort before
    // the normal await below; attach a handler for that rejection too.
    void done.catch(() => {})
    try {
      const result = await run(tx)
      await done
      return result
    } catch (error) {
      try { tx.abort() } catch { /* already finished */ }
      throw error
    }
  }
  private request<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  async get(store: StoreName, key: string) {
    return this.transact([store], 'readonly', (tx) =>
      this.request(tx.objectStore(store).get(key)),
    )
  }
  async all(store: StoreName) {
    return this.transact([store], 'readonly', (tx) =>
      this.request(tx.objectStore(store).getAll()),
    ) as Promise<unknown[]>
  }
  async putMany(entries: PutEntry[], registryWrite?: RegistryWrite) {
    const stores = [...new Set([...entries.map((e) => e.store), ...(registryWrite ? ['meta' as const] : [])])]
    await this.transact(stores, 'readwrite', async (tx) => {
      if (registryWrite) {
        const registry: Registry | undefined = await this.request(tx.objectStore('meta').get(META_REGISTRY))
        entries = [...entries, ...registryWrite(registry ?? { byName: {} })]
      }
      for (const entry of entries)
        tx.objectStore(entry.store).put(entry.value, entry.key)
    })
  }
  async deleteMany(entries: { store: StoreName; key: string }[]) {
    const stores = [...new Set(entries.map((e) => e.store))]
    await this.transact(stores, 'readwrite', async (tx) => {
      for (const entry of entries) tx.objectStore(entry.store).delete(entry.key)
    })
  }
}

// --- the store --------------------------------------------------------------

const META_REGISTRY = 'registry'

type GlobalRevision = { revision: number; origin: string; value: unknown }
type GlobalRevisions = Record<string, GlobalRevision>

type Registry = {
  /** name -> projectId mapping recorded at migration/creation. */
  byName: Record<string, string>
  activeProjectId?: string
  migratedAt?: string
  globals?: GlobalRevisions
}

// One origin-wide lock: restores (including cache materialization and
// rollback) and syncs share one registry, even for different projects.
// The promise lane provides the same ordering for callers in one realm
// without Web Locks; the backend still enforces unique names atomically.
let storeMutationTail: Promise<unknown> = Promise.resolve()
async function withStoreMutation<T>(operation: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks)
    return globalThis.navigator.locks.request(`${STORAGE_PREFIX}project-store-write`, operation)
  const pending = storeMutationTail.then(operation)
  storeMutationTail = pending.catch(() => {})
  return pending
}

export class ProjectStoreImpl implements ProjectStore {
  constructor(private backend: StoreBackend) {}

  /** Delete a record everywhere (rollback of a new-project import). */
  async backendDelete(projectId: string, registry: Registry): Promise<void> {
    await this.backend.deleteMany([
      { store: 'projects', key: projectId },
      { store: 'workspace', key: projectId },
      { store: 'runs', key: projectId },
      { store: 'evidence', key: projectId },
    ])
    await this.backend.putMany([
      { store: 'meta', key: META_REGISTRY, value: registry },
    ])
  }

  /** Restore a captured registry verbatim (import rollback). */
  async restoreRegistry(registry: Registry): Promise<void> {
    await this.backend.putMany([
      { store: 'meta', key: META_REGISTRY, value: registry },
    ])
  }

  async registry(): Promise<Registry> {
    const raw = (await this.backend.get('meta', META_REGISTRY)) as
      | Registry
      | undefined
    return raw ?? { byName: {} }
  }

  async load(projectId: string): Promise<ProjectRecord | null> {
    const record = (await this.backend.get('workspace', projectId)) as
      | ProjectRecord
      | undefined
    return record ?? null
  }

  async list(): Promise<ProjectSummary[]> {
    const records = (await this.backend.all('workspace')) as ProjectRecord[]
    return records
      .map(({ projectId, name, template, updatedAt }) => ({
        projectId,
        name,
        template,
        updatedAt,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Atomic save: identity, workspace, run, and evidence in one write. */
  async save(project: ProjectRecord, globalWrites: Record<string, unknown> = {}): Promise<void> {
    validateRecord(project)
    const entries: PutEntry[] = [
      {
        store: 'projects',
        key: project.projectId,
        value: {
          projectId: project.projectId,
          name: project.name,
          template: project.template,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        },
      },
      { store: 'workspace', key: project.projectId, value: project },
    ]
    const result = project.state['imported-result']
    if (result)
      entries.push({ store: 'runs', key: project.projectId, value: result })
    const strict = project.state['evidence-strict']
    const pin = project.state['evidence-pin']
    if (strict !== undefined || pin !== undefined)
      entries.push({
        store: 'evidence',
        key: project.projectId,
        value: { strict: strict ?? null, pin: pin ?? null },
      })
    await this.backend.putMany(entries, (registry) => {
      const existingId = Object.prototype.hasOwnProperty.call(registry.byName, project.name) ? registry.byName[project.name] : undefined
      if (existingId && existingId !== project.projectId)
        throw new SnapshotError(`Project "${project.name}" already has a different store identity. Retry from the current workspace.`)
      // Re-read and update in the write transaction: no lost mappings
      // across concurrent writers, including in browsers without locks.
      const byName = Object.fromEntries(Object.entries(registry.byName).filter(([, id]) => id !== project.projectId))
      const next = { ...registry, byName: { ...byName, [project.name]: project.projectId } }
      for (const [key, value] of Object.entries(globalWrites)) {
        const prior = registry.globals?.[key]
        if (prior && canonicalJson(prior.value) === canonicalJson(value)) continue
        next.globals = { ...next.globals, [key]: { revision: (prior?.revision ?? 0) + 1, origin: project.projectId, value } }
      }
      return [{ store: 'meta', key: META_REGISTRY, value: next }]
    })
  }

  /** Seed missing per-key revisions from historical records, once. */
  async globalRevisions(): Promise<GlobalRevisions> {
    const registry = await this.registry()
    if (GLOBAL_KEYS.every((key) => registry.globals?.[key])) return registry.globals!
    const legacy = new Map<string, ProjectRecord>()
    for (const record of await this.backend.all('workspace') as ProjectRecord[]) {
      for (const key of GLOBAL_KEYS) {
        if (registry.globals?.[key] || !Object.prototype.hasOwnProperty.call(record.globals, key)) continue
        const prior = legacy.get(key)
        const time = (Date.parse(record.updatedAt) || 0) - (Date.parse(prior?.updatedAt ?? '') || 0)
        const clearRank = (value: unknown) => Number(value === '' || (Array.isArray(value) && value.length === 0))
        const cleared = clearRank(record.globals[key]) - clearRank(prior?.globals[key])
        if (!prior || time > 0 || (time === 0 && (cleared > 0 || (cleared === 0 && record.projectId < prior.projectId)))) legacy.set(key, record)
      }
    }
    if (!legacy.size) return registry.globals ?? {}
    let revisions: GlobalRevisions = {}
    await this.backend.putMany([], (current) => {
      revisions = { ...current.globals }
      for (const [key, record] of legacy)
        revisions[key] ??= { revision: 1, origin: record.projectId, value: record.globals[key] }
      return [{ store: 'meta', key: META_REGISTRY, value: { ...current, globals: revisions } }]
    })
    return revisions
  }

  async export(
    projectId: string,
    kind: ExportKind,
  ): Promise<ProjectSnapshotV2> {
    const record = await this.load(projectId)
    if (!record) throw new SnapshotError(`Unknown project ${projectId}.`)
    return this.exportRecord(record, kind)
  }

  async exportRecord(record: ProjectRecord, kind: ExportKind): Promise<ProjectSnapshotV2> {
    const snapshot: ProjectSnapshotV2 = {
      app: SNAPSHOT_APP,
      schemaVersion: STORE_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      exportKind: kind,
      project: {
        projectId: record.projectId,
        name: record.name,
        template: record.template,
      },
      state:
        kind === 'shareable'
          ? stripManualAttestations(stripSecrets(record.state))
          : { ...record.state },
      ...(kind === 'private-backup'
        ? { globals: { ...record.globals } }
        : {}),
    }
    // Self-validate the exact file text, incl. the 5 MiB cap.
    serializeSnapshotV2(snapshot)
    return snapshot
  }

  /**
   * Restore with overlap reconciliation (cross-origin gate): an existing
   * UUID or name prompts (returned as `overlap`) unless the caller
   * passes a resolution. Re-importing identical content is idempotent
   * (`already-restored`), so retrying a failed restore never duplicates.
   * The write itself is one atomic transaction.
   */
  async import(
    snapshot: ProjectSnapshotV2,
    resolution?: OverlapResolution,
  ): Promise<ImportOutcome> {
    let incoming = recordFromSnapshot(snapshot)
    const existingById = await this.load(incoming.projectId)
    const summaries = await this.list()
    const existingByName = summaries.find(
      (s) => s.name === incoming.name && s.projectId !== incoming.projectId,
    )
    const replacementTarget = existingById ?? (existingByName && resolution === 'replace' ? await this.load(existingByName.projectId) : null)
    // A keep-both copy is independent evidence: never blend destination state into it.
    if (replacementTarget && resolution !== 'keep-both') incoming = preserveNewerEvidence(replacementTarget, incoming)
    else if (replacementTarget && resolution === 'keep-both') incoming = { ...incoming, projectId: newProjectId() }
    if (
      existingById &&
      existingById.name === incoming.name &&
      sameRecordContent(existingById, incoming)
    )
      return { status: 'already-restored', projectId: incoming.projectId }
    const overlap = existingById
      ? { existing: summaryOf(existingById), reason: 'uuid' as const }
      : existingByName
        ? { existing: existingByName, reason: 'name' as const }
        : null
    if (overlap && !resolution)
      return { status: 'overlap', ...overlap }
    if (overlap && resolution === 'skip')
      return { status: 'skipped', projectId: overlap.existing.projectId }
    if (overlap && resolution === 'keep-both') {
      incoming.projectId = newProjectId()
      incoming.name = uniqueName(incoming.name, summaries.map((s) => s.name))
      remapEvidenceIdentity(incoming)
    }
    if (overlap && resolution === 'replace' && overlap.reason === 'name') {
      // Replace the named project, keeping its UUID identity.
      incoming.projectId = overlap.existing.projectId
      const prior = replacementTarget
      if (prior) incoming.createdAt = prior.createdAt
    }
    incoming.envReviewRequired = hasEnvValues(incoming) || undefined
    await this.save(incoming, incoming.globals)
    return {
      status: 'imported',
      projectId: incoming.projectId,
      envReviewRequired: Boolean(incoming.envReviewRequired),
    }
  }
}

/** A snapshot is historical. When replacing an existing project, preserve
 * a newer export binding (and its dependent accepted result) so restoring an
 * old backup cannot make superseded evidence current again. Fresh restores
 * have no existing record and retain the snapshot verbatim. */
export function preserveNewerEvidence(existing: ProjectRecord | null, incoming: ProjectRecord): ProjectRecord {
  if (!existing) return incoming
  const oldHistory = existing.state['handoff-run'] as ExportedRunHistory | null | undefined
  const newHistory = incoming.state['handoff-run'] as ExportedRunHistory | null | undefined
  const key = (run: ExportedRunRecord) => `${run.ctxId}:${run.specDigest}`
  const oldRecords = historyRecords(oldHistory)
  const newRecords = historyRecords(newHistory)
  const incomingByKey = new Map(newRecords.map((run) => [key(run), run]))
  for (const oldRun of oldRecords) {
    const identity = key(oldRun)
    const candidate = incomingByKey.get(identity)
    // Generations order deliveries in one cache only. A companion export
    // of an ancestor, or an unordered legacy binding, cannot replace us.
    if (candidate?.supersededRunIds?.includes(oldRun.runId) &&
      !oldRun.supersededRunIds?.includes(candidate.runId)) continue
    // An identical binding can supply missing confirmation for the same
    // generation, but does not replace the destination's lineage.
    const confirmed = !oldRun.settlement && candidate?.settlement &&
      oldRun.exportGeneration === candidate.exportGeneration && sameExportBinding(oldRun, candidate)
    incomingByKey.set(identity, confirmed ? { ...oldRun, settlement: candidate.settlement } : oldRun)
  }
  const merged = [...incomingByKey.values()]
  const preferred = newHistory ? merged.find((run) => key(run) === key(newHistory))
    : oldHistory ? merged.find((run) => key(run) === key(oldHistory)) : undefined
  const latest = preferred ?? merged.at(-1)
  const state = { ...incoming.state }
  const settledHolds = mergeSettledHolds(oldHistory, newHistory)
  if (latest) {
    const priorSpecs = merged.filter((run) => key(run) !== key(latest))
    const winningHistory = { ...latest, ...(priorSpecs.length ? { priorSpecs } : {}), ...(settledHolds.length ? { settledHolds } : {}) }
    state['handoff-run'] = winningHistory
    const oldResult = existing.state['imported-result'] as ImportedResult | null | undefined
    const newResult = incoming.state['imported-result'] as ImportedResult | null | undefined
    const answersMerged = (result: typeof newResult) => {
      if (result?.schemaVersion !== 3) return false
      const { status, run } = selectExportedRun(winningHistory, result.ctxId, result.run.specDigest)
      return status === 'active' && resultRunBindingErrors(result.run, run).length === 0
    }
    const incomingBindingDisplaced = !newHistory || !sameExportBinding(latest, newHistory)
    const incomingResultDisplaced = newResult?.schemaVersion === 3 && !answersMerged(newResult) &&
      newRecords.some((run) => run.ctxId === newResult.ctxId && resultRunBindingErrors(newResult.run, run).length === 0)
    // Do not overwrite a result supplied by a backup for the winning
    // binding. Keep dependent evidence together if the backup lost its
    // binding or omitted an already accepted result for the winning run.
    if (!answersMerged(newResult) && (incomingBindingDisplaced || incomingResultDisplaced || answersMerged(oldResult))) {
      for (const base of ['imported-result', 'handoff-ctx', 'tasks', 'task-sources', 'manual-check-attestations', 'tests', 'test-fix']) {
        if (base in existing.state) state[base] = existing.state[base]
        else if (base !== 'tasks' && base !== 'tests' && base !== 'test-fix') delete state[base]
        else state[base] = defaultStoredEntry(base)
      }
    }
  }
  // A historical null cannot prove a newer intentional return to manual
  // mode. Keep strict bindings independently of the chosen result/history.
  const strict = mergeRestoredStrict(existing, incoming)
  if (strict) state['evidence-strict'] = strict
  const oldHolds = (existing.state['handoff-write-holds'] ?? []) as HandoffWriteHold[]
  const newHolds = (incoming.state['handoff-write-holds'] ?? []) as HandoffWriteHold[]
  if (oldHolds.length || newHolds.length || 'handoff-write-holds' in state) {
    // Only a receipt naming the observed hold can settle it on restore.
    // Neither export counters nor absence from the other copy prove order.
    const exact = new Set(settledHolds.map(holdIdentity))
    const pending = new Map([...newHolds, ...oldHolds].map((hold) => [hold.attemptId, hold]))
    state['handoff-write-holds'] = [...pending.values()].filter((hold) => !exact.has(holdIdentity(hold)))
  }
  return { ...incoming, state }
}

function mergeRestoredStrict(existing: ProjectRecord, incoming: ProjectRecord): StrictEvidence {
  const local = existing.state['evidence-strict'] as StrictEvidence | undefined
  const backup = incoming.state['evidence-strict'] as StrictEvidence | undefined
  const bindings = [local?.project === existing.name ? local : null, backup?.project === incoming.name ? backup : null]
    .filter((binding): binding is NonNullable<StrictEvidence> => Boolean(binding))
  // A wildcard always blocks. A missing executionId blocks any V3;
  // explicit null only binds a legacy result and is not equivalent.
  const primary = bindings.find((binding) => binding.resultId === null && !binding.executionId) ??
    bindings.find((binding) => binding.executionId === undefined) ??
    bindings.find((binding) => binding.executionId === null) ?? bindings[0]
  if (!primary) return null
  const prior = new Set(bindings.flatMap(({ executionId, priorExecutionIds }) => [...(priorExecutionIds ?? []), ...(executionId ? [executionId] : [])]))
  if (primary.executionId) prior.delete(primary.executionId)
  if (!prior.size) return { ...primary, project: incoming.name }
  return { ...primary, project: incoming.name, priorExecutionIds: [...prior] }
}

const summaryOf = (record: ProjectRecord): ProjectSummary => ({
  projectId: record.projectId,
  name: record.name,
  template: record.template,
  updatedAt: record.updatedAt,
})

function uniqueName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name
  for (let i = 2; ; i++) {
    const candidate = `${name} (${i})`
    if (!taken.includes(candidate)) return candidate
  }
}

function validateRecord(record: ProjectRecord): void {
  if (!isProjectId(record.projectId))
    throw new SnapshotError('Project record has no valid UUID.')
  if (!record.name.trim() || record.name.trim().length > 50)
    throw new SnapshotError('Project name must be 1-50 characters.')
  for (const [base, value] of Object.entries(record.state)) {
    if (!isStateBase(base))
      throw new SnapshotError(`Unexpected state base "${base}".`)
    if (base !== 'schema-version' && !isValidStoredEntry(base, value))
      throw new SnapshotError(`State "${base}" has an invalid shape.`)
  }
  for (const [key, value] of Object.entries(record.globals)) {
    if (!(GLOBAL_KEYS as readonly string[]).includes(key))
      throw new SnapshotError(`Unexpected global key "${key}".`)
    if (!isValidStoredEntry(key, value))
      throw new SnapshotError(`Global "${key}" has an invalid shape.`)
  }
}

function recordFromSnapshot(snapshot: ProjectSnapshotV2): ProjectRecord {
  const now = new Date().toISOString()
  return {
    projectId: snapshot.project.projectId,
    name: snapshot.project.name,
    template: snapshot.project.template,
    schemaVersion: STORE_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    state: { ...snapshot.state, 'schema-version': STORE_SCHEMA_VERSION },
    globals: { ...(snapshot.globals ?? {}) },
  }
}

// --- snapshot v2 parse/serialize --------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseSnapshotV2(text: string): ProjectSnapshotV2 {
  if (new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES)
    throw new SnapshotError('Snapshot file is larger than 5 MB and cannot be imported.')
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new SnapshotError('Snapshot file is not valid JSON.')
  }
  if (!isRecord(data) || data.app !== SNAPSHOT_APP)
    throw new SnapshotError('This file is not a bikinpakeai project snapshot.')
  if (data.schemaVersion !== STORE_SCHEMA_VERSION)
    throw new SnapshotError(
      `Unsupported snapshot schema version ${String(data.schemaVersion)}; this build imports versions 1 and ${STORE_SCHEMA_VERSION}.`,
    )
  if (!['private-backup', 'shareable'].includes(data.exportKind as string))
    throw new SnapshotError('Snapshot exportKind must be "private-backup" or "shareable".')
  if (
    !isRecord(data.project) ||
    !isProjectId(data.project.projectId) ||
    typeof data.project.name !== 'string' ||
    !data.project.name.trim() ||
    data.project.name.trim().length > 50 ||
    !['blank', 'clinic'].includes(data.project.template as string)
  )
    throw new SnapshotError('Snapshot project needs a UUID, name and template.')
  if (
    typeof data.exportedAt !== 'string' ||
    Number.isNaN(Date.parse(data.exportedAt))
  )
    throw new SnapshotError('Snapshot exportedAt must be an ISO 8601 date-time string.')
  if (!isRecord(data.state))
    throw new SnapshotError('Snapshot state must be an object.')
  const state: Record<string, unknown> = {}
  for (const [base, value] of Object.entries(data.state)) {
    if (!isStateBase(base))
      throw new SnapshotError(`Snapshot contains an unexpected state base "${base}".`)
    if (base === 'schema-version') {
      if (value !== STORE_SCHEMA_VERSION)
        throw new SnapshotError(`state.schema-version must be ${STORE_SCHEMA_VERSION}.`)
    } else if (!isValidStoredEntry(base, value)) {
      throw new SnapshotError(`Snapshot state "${base}" has an invalid shape.`)
    }
    state[base] = value
  }
  const missing = REQUIRED_STATE_BASES.filter(
    (base) => base !== 'schema-version' && !(base in state),
  )
  if (missing.length)
    throw new SnapshotError(
      `Snapshot is missing required project state: ${missing.join(', ')}.`,
    )
  // A shareable export must not smuggle secrets back in on import.
  if (data.exportKind === 'shareable') {
    for (const base of Object.keys(state))
      if (SECRET_BASES.has(base) || SECRET_KEY_RE.test(base))
        throw new SnapshotError(
          `Shareable snapshot must not contain "${base}"; refusing to import secrets from it.`,
        )
    if (data.globals !== undefined)
      throw new SnapshotError('Shareable snapshot must not contain globals.')
    // Crafted shareable files get the same attestation strip as export.
    Object.assign(state, stripManualAttestations(state))
    delete state['manual-check-attestations']
  }
  let globals: Record<string, unknown> | undefined
  if (data.globals !== undefined) {
    if (!isRecord(data.globals))
      throw new SnapshotError('Snapshot globals must be an object.')
    globals = {}
    for (const [key, value] of Object.entries(data.globals)) {
      if (!(GLOBAL_KEYS as readonly string[]).includes(key))
        throw new SnapshotError(`Snapshot contains an unexpected global key "${key}".`)
      if (!isValidStoredEntry(key, value))
        throw new SnapshotError(`Snapshot global "${key}" has an invalid shape.`)
      globals[key] = value
    }
  }
  return {
    app: SNAPSHOT_APP,
    schemaVersion: STORE_SCHEMA_VERSION,
    exportedAt: data.exportedAt,
    exportKind: data.exportKind as ExportKind,
    project: {
      projectId: data.project.projectId,
      name: data.project.name.trim(),
      template: data.project.template as ProjectTemplate,
    },
    state,
    ...(globals ? { globals } : {}),
  }
}

export function serializeSnapshotV2(snapshot: ProjectSnapshotV2): string {
  const text = JSON.stringify(snapshot, null, 2)
  parseSnapshotV2(text)
  return text
}

/** Parse either snapshot version; v1 is supported indefinitely. */
export function parseAnySnapshot(
  text: string,
): { version: 1; snapshot: ProjectSnapshot } | { version: 2; snapshot: ProjectSnapshotV2 } {
  let head: unknown
  try {
    head = JSON.parse(text)
  } catch {
    throw new SnapshotError('Snapshot file is not valid JSON.')
  }
  if (isRecord(head) && head.schemaVersion === STORE_SCHEMA_VERSION)
    return { version: 2, snapshot: parseSnapshotV2(text) }
  return { version: 1, snapshot: parseProjectSnapshot(text) }
}

/** Convert a v1 snapshot into a v2 record (UUID assigned on import). */
export function recordFromV1(
  snapshot: ProjectSnapshot,
  projectId: string = newProjectId(),
): ProjectRecord {
  const state: Record<string, unknown> = {}
  const globals: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(snapshot.state)) {
    if ((GLOBAL_KEYS as readonly string[]).includes(key)) globals[key] = value
    else {
      const parsed = parseProjectKey(key)
      if (parsed) state[parsed.base] = value
    }
  }
  // Materialize required bases: a freshly created project may only
  // have a few cache keys written, but the v2 record (and its export)
  // must always be a complete project.
  for (const base of REQUIRED_STATE_BASES)
    if (!(base in state)) state[base] = defaultStoredEntry(base)
  for (const [key, value] of Object.entries(state)) {
    const base = parseProjectKey(key)?.base
    if (base && value === null && (REQUIRED_STATE_BASES as readonly string[]).includes(base)) state[key] = defaultStoredEntry(base)
  }
  const now = new Date().toISOString()
  const record: ProjectRecord = {
    projectId,
    name: snapshot.project.name,
    template: snapshot.project.template,
    schemaVersion: STORE_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    state: { ...state, 'schema-version': STORE_SCHEMA_VERSION },
    globals,
  }
  record.envReviewRequired = hasEnvValues(record) || undefined
  return record
}

/** Convert a v2 record back to the v1 snapshot shape for cache hydration. */
export function recordToV1Snapshot(record: ProjectRecord): ProjectSnapshot {
  const state: Record<string, unknown> = { ...record.globals }
  for (const [base, value] of Object.entries(record.state))
    if (base !== 'schema-version')
      state[projectKey(base, record.name)] = value
  state[projectKey('schema-version', record.name)] = 1
  return {
    app: SNAPSHOT_APP,
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    project: { name: record.name, template: record.template },
    state,
  }
}

// --- v1 -> v2 migration -------------------------------------------------------

export type MigrationReport = {
  migrated: { name: string; projectId: string }[]
  /** Corrupt/unsupported entries: reported, v1 source retained. */
  quarantined: { project: string; key: string; reason: string }[]
  alreadyMigrated: string[]
}

function readJson(storage: StorageLike, key: string): unknown {
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
    return raw === null ? undefined : JSON.parse(raw)
  } catch {
    return undefined
  }
}

/**
 * Migrate every v1 localStorage project into the store. Idempotent
 * (name->UUID mapping is recorded), verified by re-reading each record,
 * and non-destructive: v1 source data is retained until the user
 * explicitly cleans it up. A failed project leaves v1 fully usable.
 */
export function migrateV1Projects(storage: StorageLike, store: ProjectStoreImpl): Promise<MigrationReport> {
  return withStoreMutation(() => migrateV1ProjectsUnlocked(storage, store))
}

async function migrateV1ProjectsUnlocked(storage: StorageLike, store: ProjectStoreImpl): Promise<MigrationReport> {
  const report: MigrationReport = { migrated: [], quarantined: [], alreadyMigrated: [] }
  const projects = readJson(storage, 'projects')
  const names = Array.isArray(projects)
    ? projects.filter((n): n is string => typeof n === 'string')
    : []
  const templates = (readJson(storage, 'project-templates') ?? {}) as Record<
    string,
    ProjectTemplate
  >
  const registry = await store.registry()
  for (const name of names) {
    const knownId = registry.byName[name]
    if (knownId && (await store.load(knownId))) {
      report.alreadyMigrated.push(name)
      continue
    }
    // Quarantine scan: corrupt entries are reported, never silently
    // dropped. collectProjectSnapshot defaults/omits them (and its
    // repair pass would overwrite the raw), so corrupt raws are backed
    // up here and restored afterwards — v1 stays recoverable as-is.
    const corruptRaws = new Map<string, string>()
    for (let i = 0; i < storage.length; i++) {
      const full = storage.key(i)
      if (!full?.startsWith(STORAGE_PREFIX)) continue
      const parsed = parseProjectKey(full.slice(STORAGE_PREFIX.length))
      if (!parsed || parsed.project !== name || !isStateBase(parsed.base))
        continue
      let value: unknown
      try {
        value = JSON.parse(storage.getItem(full) ?? 'null')
      } catch {
        report.quarantined.push({ project: name, key: parsed.base, reason: 'not valid JSON' })
        corruptRaws.set(full, storage.getItem(full)!)
        continue
      }
      if (parsed.base !== 'schema-version' && !isValidStoredEntry(parsed.base, value)) {
        report.quarantined.push({ project: name, key: parsed.base, reason: 'invalid shape for its base' })
        corruptRaws.set(full, storage.getItem(full)!)
      }
    }
    let snapshot: ProjectSnapshot
    try {
      snapshot = collectProjectSnapshot(
        storage,
        name,
        templates[name] === 'blank' ? 'blank' : 'clinic',
      )
    } catch (error) {
      report.quarantined.push({
        project: name,
        key: 'schema-version',
        reason: error instanceof Error ? error.message : 'unsupported version',
      })
      continue
    }
    for (const [full, raw] of corruptRaws)
      try { storage.setItem(full, raw) } catch { /* report already records it */ }
    const record = recordFromV1(snapshot, knownId ?? newProjectId())
    try {
      await store.save(record)
    } catch (error) {
      report.quarantined.push({
        project: name,
        key: '(store)',
        reason: error instanceof Error ? error.message : 'store write failed',
      })
      continue
    }
    const reread = await store.load(record.projectId)
    if (!reread || JSON.stringify(reread.state) !== JSON.stringify(record.state)) {
      report.quarantined.push({
        project: name,
        key: '(verify)',
        reason: 'migrated record did not verify on re-read; v1 retained',
      })
      continue
    }
    report.migrated.push({ name, projectId: record.projectId })
  }
  return report
}

/**
 * Explicit cleanup of retained v1 source data — only for projects whose
 * migration verified. Never called automatically.
 */
export async function cleanupV1Source(
  storage: StorageLike,
  store: ProjectStoreImpl,
): Promise<string[]> {
  const registry = await store.registry()
  const cleaned: string[] = []
  for (const [name, projectId] of Object.entries(registry.byName)) {
    if (!(await store.load(projectId))) continue
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const full = storage.key(i)
      if (!full?.startsWith(STORAGE_PREFIX)) continue
      const parsed = parseProjectKey(full.slice(STORAGE_PREFIX.length))
      if (parsed?.project === name) keys.push(full)
    }
    for (const key of keys) storage.removeItem(key)
    cleaned.push(name)
  }
  return cleaned
}

// --- cross-store atomicity (Dot P1) -------------------------------------------
//
// Import touches two stores (IndexedDB + localStorage cache). Neither
// can transact across the other, so the commit order is: IndexedDB
// first (atomic), then cache materialization as ONE cache transaction
// (project entries + sync marker + pending-intent cleanup together:
// a marker-only failure rolls the whole cache back, never leaving new
// cache content under an old marker). If materialization fails, the
// IndexedDB write is rolled back to the captured prior record(s) and
// registry, and the rollback is VERIFIED by re-reading — success is
// only claimed when it actually holds. If the IDB rollback itself
// fails, that is reported as a partial commit, not a rollback: the
// cache holds pre-import state, IndexedDB (authoritative) holds the
// imported record, and boot reconciliation materializes IDB into the
// cache on next open. A sync marker records which record revision the
// cache reflects; a separate pending-sync intent (written
// synchronously on every edit, before the debounce) records that the
// cache is NEWER than IndexedDB, so a reload inside the debounce
// window commits cache -> IDB at boot instead of hydration
// overwriting the pending edit.

export const syncMarkerKey = (name: string) =>
  `${STORAGE_PREFIX}store-sync:${name}`

type SyncMarker = { projectId: string; updatedAt: string; digest?: string }
type PendingSync = {
  revision: string
  baseProjectId: string | null
  baseUpdatedAt: string | null
  baseDigest: string | null
  /** Revisions this intent supersedes (edit chain during a sync).
   * Capped at the last 20 for size; chain identity does NOT depend
   * on this list (see chainId) — a chain longer than the cap must
   * still settle as one sequential edit, not a false conflict. */
  superseded: string[]
  /** Stable identity of the whole edit chain, inherited by every
   * revision in it (PR #21). Absent on intents written by older
   * builds; those fall back to the superseded list. */
  chainId?: string
  since: string
}

/** Content digest: updatedAt has ms resolution and can collide
 * between the prior sync and an import in the same millisecond,
 * which would make a stale cache look current. */
function recordDigest(record: ProjectRecord): string {
  const text = JSON.stringify([
    record.projectId, record.name, record.template, record.state, record.globals,
  ])
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

function writeSyncMarker(storage: StorageLike, record: ProjectRecord): void {
  storage.setItem(
    syncMarkerKey(record.name),
    JSON.stringify({
      projectId: record.projectId,
      updatedAt: record.updatedAt,
      digest: recordDigest(record),
    }),
  )
}

function readSyncMarker(storage: StorageLike, name: string): SyncMarker | null {
  try {
    const raw = storage.getItem(syncMarkerKey(name))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function readPendingSync(
  storage: StorageLike,
  name: string,
): PendingSync | null {
  try {
    const raw = storage.getItem(pendingSyncKey(name))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return typeof parsed?.revision === 'string' ? parsed : null
  } catch {
    return null
  }
}

let pendingCounter = 0
/**
 * Record, synchronously, that the cache holds edits IndexedDB has not
 * seen yet. Called on every persisted edit BEFORE the write-through
 * debounce, so the intent survives a reload/crash inside the window.
 */
export function markPendingSync(storage: StorageLike, name: string, editedKey?: string): PendingSync {
  const existing = readPendingSync(storage, name)
  const marker = readSyncMarker(storage, name)
  const revision = `${Date.now()}-${++pendingCounter}-${Math.random().toString(36).slice(2, 8)}`
  const pending: PendingSync = {
    revision,
    // Inherit the chain identity; a legacy intent without one roots
    // the chain at its own revision so later revisions still match.
    chainId: existing?.chainId ?? existing?.revision ?? revision,
    // An edit chain keeps the ORIGINAL base: that is the IDB revision
    // the whole chain diverged from, which conflict detection needs.
    baseProjectId: existing?.baseProjectId ?? marker?.projectId ?? null,
    baseUpdatedAt: existing?.baseUpdatedAt ?? marker?.updatedAt ?? null,
    baseDigest: existing?.baseDigest ?? marker?.digest ?? null,
    superseded: existing
      ? [...(existing.superseded ?? []), existing.revision].slice(-20)
      : [],
    since: existing?.since ?? new Date().toISOString(),
  }
  storage.setItem(pendingSyncKey(name), JSON.stringify(pending))
  // User intent makes even bytes equal to an older saved value a new
  // edit. Invalidate the shared stamp before the setter writes the value.
  if (editedKey && (GLOBAL_KEYS as readonly string[]).includes(editedKey))
    storage.removeItem(globalRevisionKey(editedKey))
  return pending
}

/**
 * Clear/rebase the intent after a successful sync. revision=null
 * (no intent when the sync started) must NEVER delete an intent that
 * appeared during the save. A newer intent from the same edit chain
 * is rebased onto the just-synced record so boot recovery commits it
 * as a sequential edit, not a conflict.
 */
function settlePendingSync(
  storage: StorageLike,
  record: ProjectRecord,
  capturedRevision: string | null,
  capturedChainId?: string | null,
): void {
  const current = readPendingSync(storage, record.name)
  if (!current) return
  if (capturedRevision !== null && current.revision === capturedRevision) {
    storage.removeItem(pendingSyncKey(record.name))
    return
  }
  if (
    capturedRevision === null ||
    // Same edit chain, however long: the superseded list is capped
    // at 20, so list membership alone loses chains with >20 edits
    // during one save and boot would misread the sequential edit
    // as a conflict (PR #21).
    (capturedChainId != null &&
      current.chainId != null &&
      capturedChainId === current.chainId) ||
    (current.superseded ?? []).includes(capturedRevision)
  ) {
    storage.setItem(
      pendingSyncKey(record.name),
      JSON.stringify({
        ...current,
        baseProjectId: record.projectId,
        baseUpdatedAt: record.updatedAt,
        baseDigest: recordDigest(record),
      }),
    )
  }
  // Unrelated intent: leave it; boot conflict detection decides.
}

/** Deterministic clone identity for a conflicted pending edit, so a
 * retry after a partial recovery reuses the same copy. */
function conflictCloneId(name: string, revision: string): string {
  let hex = ''
  let seed = `${name}:${revision}`
  while (hex.length < 32) {
    let hash = 0x811c9dc5
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
    hex += (hash >>> 0).toString(16).padStart(8, '0')
    seed = `${seed}:${hex}`
  }
  const h = hex.slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** Cache materialization failed AND its rollback could not restore. */
export class CacheRollbackError extends SnapshotError {
  constructor(
    message: string,
    readonly unrestored: string[],
  ) {
    super(message)
  }
}

/**
 * Run a synchronous cache mutation as a transaction: back up every
 * cache entry first; on any failure delete-then-restore the exact
 * prior contents and verify. Materialization is synchronous, so no
 * concurrent edit can interleave with the backup/restore.
 */
function withCacheRollback<T>(storage: StorageLike, run: () => T): T {
  const backup = new Map<string, string>()
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key === null) continue
    const value = storage.getItem(key)
    if (value !== null) backup.set(key, value)
  }
  try {
    return run()
  } catch (error) {
    // Delete-then-restore only what actually changed: unchanged
    // entries (e.g. the prior sync marker when only the new marker
    // write failed) are never rewritten, so a fault scoped to that
    // write cannot break its own rollback. Deleting changed keys
    // first also frees quota before old values go back.
    const current = new Map<string, string | null>()
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null) current.set(key, storage.getItem(key))
    }
    for (const [key, value] of current)
      if (backup.get(key) !== value) {
        try { storage.removeItem(key) } catch { /* verified below */ }
      }
    for (const [key, value] of backup)
      if (storage.getItem(key) !== value) {
        try { storage.setItem(key, value) } catch { /* verified below */ }
      }
    const unrestored: string[] = []
    for (const [key, value] of backup)
      if (storage.getItem(key) !== value) unrestored.push(key)
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && !backup.has(key)) unrestored.push(key)
    }
    if (unrestored.length)
      throw new CacheRollbackError(
        `Cache write failed (${error instanceof Error ? error.message : 'unknown error'}) and cache rollback could not restore: ${unrestored.join(', ')}.`,
        unrestored,
      )
    throw error
  }
}

/** Evidence strict/pin carry the project name; a renamed clone must
 * carry its new name or the release gate silently relaxes on reload. */
function remapEvidenceIdentity(record: ProjectRecord): void {
  const strict = record.state['evidence-strict'] as
    | { project: string; resultId: string | null }
    | null
    | undefined
  if (strict) record.state['evidence-strict'] = { ...strict, project: record.name }
  const pin = record.state['evidence-pin'] as
    | { project: string }
    | null
    | undefined
  if (pin) record.state['evidence-pin'] = { ...pin, project: record.name }
}

export async function removeFromStore(
  store: ProjectStoreImpl,
  projectId: string,
): Promise<void> {
  const registry = await store.registry()
  for (const [name, id] of Object.entries(registry.byName))
    if (id === projectId) delete registry.byName[name]
  await store.backendDelete(projectId, registry)
}

type PriorState = {
  registry: Registry
  records: (ProjectRecord | null)[]
}

/**
 * Roll the store back to the captured prior state and VERIFY by
 * re-reading every affected record + the registry. Returns a detail
 * string on failure instead of letting the caller claim a rollback
 * that did not happen.
 */
async function rollbackStore(
  store: ProjectStoreImpl,
  outcomeId: string,
  prior: PriorState,
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const priors = prior.records.filter(
    (r): r is ProjectRecord => r !== null,
  )
  try {
    const outcomePrior = priors.find((r) => r.projectId === outcomeId)
    if (outcomePrior) await store.save(outcomePrior)
    else await removeFromStore(store, outcomeId)
    for (const record of priors)
      if (record.projectId !== outcomeId) await store.save(record)
    await store.restoreRegistry(prior.registry)
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : 'unknown error',
    }
  }
  // Verify, never assume.
  const mismatches: string[] = []
  const outcomeNow = await store.load(outcomeId).catch(() => undefined)
  const outcomePrior = priors.find((r) => r.projectId === outcomeId)
  if (JSON.stringify(outcomeNow ?? null) !== JSON.stringify(outcomePrior ?? null))
    mismatches.push(outcomeId)
  for (const record of priors) {
    if (record.projectId === outcomeId) continue
    const now = await store.load(record.projectId).catch(() => undefined)
    if (JSON.stringify(now ?? null) !== JSON.stringify(record))
      mismatches.push(record.projectId)
  }
  const registryNow = await store.registry().catch(() => null)
  if (JSON.stringify(registryNow) !== JSON.stringify(prior.registry))
    mismatches.push('registry')
  return mismatches.length
    ? { ok: false, detail: `rollback verification mismatch: ${mismatches.join(', ')}` }
    : { ok: true }
}

function importFailure(
  cacheError: unknown,
  rollback: { ok: true } | { ok: false; detail: string },
): SnapshotError {
  const cause =
    cacheError instanceof Error ? cacheError.message : 'unknown error'
  const cacheState =
    cacheError instanceof CacheRollbackError
      ? `the local cache could not be fully restored (${cacheError.unrestored.join(', ')})`
      : 'the local cache was restored to its pre-import state'
  if (rollback.ok)
    return new SnapshotError(
      `Import failed while writing the local cache (${cause}); ${cacheState} and the project store was rolled back and verified. Free space and retry.`,
    )
  return new SnapshotError(
    `Import partially committed: writing the local cache failed (${cause}), ${cacheState}, but the project store could NOT be rolled back (${rollback.detail}). IndexedDB is authoritative and holds the imported project; reopen the app to reconcile the cache from it, or re-import from a snapshot file.`,
  )
}

function cachedTemplate(storage: StorageLike, name: string, fallback: ProjectTemplate): ProjectTemplate {
  const template = (readJson(storage, 'project-templates') as Record<string, unknown> | null)?.[name]
  return template === 'blank' || template === 'clinic' ? template : fallback
}

function pendingBaseMismatch(pending: PendingSync, record: ProjectRecord): boolean {
  return (pending.baseProjectId != null && pending.baseProjectId !== record.projectId) ||
    (pending.baseUpdatedAt != null && pending.baseUpdatedAt !== record.updatedAt) ||
    (pending.baseDigest != null && pending.baseDigest !== recordDigest(record)) ||
    (pending.baseProjectId == null && pending.baseUpdatedAt == null && record.updatedAt > pending.since)
}

function sameRecordContent(a: ProjectRecord, b: ProjectRecord): boolean {
  return sameProjectContent(a, b) && canonicalJson(a.globals) === canonicalJson(b.globals)
}

function sameProjectContent(a: ProjectRecord, b: ProjectRecord): boolean {
  return a.template === b.template && canonicalJson(a.state) === canonicalJson(b.state)
}

function assertPendingRevision(storage: StorageLike, name: string, expected: string | null = null): void {
  if ((readPendingSync(storage, name)?.revision ?? null) !== expected)
    throw new SnapshotError(`Pending edits changed for "${name}". Reopen the workspace to recover them, then retry.`)
}

/** Settle a same-lineage cache successor before an import reads its target.
 * A genuine conflict is left intact for boot recovery rather than using
 * either half as the import's baseline. Also handles cache-only projects. */
async function settleBeforeRestore(storage: StorageLike, store: ProjectStoreImpl, name: string, fallback: ProjectTemplate): Promise<void> {
  assertStoredSchemaVersion(storage, name)
  const pending = readPendingSync(storage, name)
  if (!pending) return
  const projectId = (await store.registry()).byName[name]
  const prior = projectId ? await store.load(projectId) : null
  assertPendingRevision(storage, name, pending.revision)
  const template = cachedTemplate(storage, name, prior?.template ?? fallback)
  if (prior && pendingBaseMismatch(pending, prior)) {
    const cache = recordFromV1(composeProjectSnapshot(storage, name, template, {}), prior.projectId)
    if (!sameProjectContent(cache, prior))
      throw new SnapshotError(`Pending edits for "${name}" conflict with the project store. Reopen the workspace to recover them before restoring.`)
    const revisions = await store.globalRevisions()
    assertPendingRevision(storage, name, pending.revision)
    if (hasPendingGlobalWrites(storage, cache, revisions)) await syncProjectToStoreUnlocked(storage, name, template, store)
    else finishCacheSync(storage, prior, revisions, pending)
  } else {
    await syncProjectToStoreUnlocked(storage, name, template, store)
  }
  assertPendingRevision(storage, name)
}

/**
 * Import a v2 snapshot into BOTH stores atomically-or-rolled-back.
 * Returns the same outcomes as store.import; on a cache failure both
 * sides are restored and verified, or the partial commit is reported
 * as such (never as a rollback).
 */
export function importV2CrossStore(
  storage: StorageLike,
  store: ProjectStoreImpl,
  snapshot: ProjectSnapshotV2,
  resolution?: OverlapResolution,
): Promise<ImportOutcome> {
  return withStoreMutation(() => importV2Unlocked(storage, store, snapshot, resolution))
}

async function importV2Unlocked(storage: StorageLike, store: ProjectStoreImpl, snapshot: ProjectSnapshotV2, resolution?: OverlapResolution): Promise<ImportOutcome> {
  const { name, template, projectId } = snapshot.project
  if (resolution === 'skip') {
    const registry = await store.registry()
    const existing = await store.load(projectId)
    return { status: 'skipped', projectId: existing?.projectId ?? registry.byName[name] ?? projectId }
  }
  const existing = await store.load(projectId)
  // Cross-store replacement cannot leave the old name restorable by boot
  // migration. Refuse before touching either namespace; keep-both is safe.
  if (resolution === 'replace' && existing && existing.name !== name)
    throw new SnapshotError(`Cannot replace "${existing.name}" with a differently named backup. Restore it as a separate copy instead.`)
  const affected = new Map([[name, template]])
  if (existing && existing.name !== name) affected.set(existing.name, existing.template)
  for (const [target, fallback] of affected) await settleBeforeRestore(storage, store, target, fallback)
  // Capture prior record(s) + registry AFTER settling pending successors.
  const summaries = await store.list()
  const priorById = await store.load(snapshot.project.projectId)
  const priorByNameSummary = summaries.find(
    (s) => s.name === snapshot.project.name && s.projectId !== snapshot.project.projectId,
  )
  const priorByName = priorByNameSummary
    ? await store.load(priorByNameSummary.projectId)
    : null
  const prior: PriorState = {
    registry: await store.registry(),
    records: [priorById, priorByName],
  }
  const outcome = await store.import(snapshot, resolution)
  if (outcome.status === 'overlap' || outcome.status === 'skipped')
    return outcome
  let refreshGlobals = false
  try {
    const record = await store.load(outcome.projectId)
    if (!record) throw new SnapshotError('Restored record could not be read from the project store.')
    let revisions = (await store.registry()).globals ?? {}
    for (const target of affected.keys()) assertPendingRevision(storage, target)
    // An idempotent explicit restore can still have differing workspace
    // globals (another project may have changed them since the first restore).
    if (outcome.status === 'already-restored' && Object.entries(record.globals).some(([key, value]) =>
      !revisions[key] || canonicalJson(revisions[key].value) !== canonicalJson(value))) {
      await store.save(record, record.globals)
      refreshGlobals = true
    }
    if (refreshGlobals) revisions = (await store.registry()).globals ?? {}
    for (const target of affected.keys()) assertPendingRevision(storage, target)
    materializeRecord(storage, record, 'restore-globals', revisions)
  } catch (error) {
    // Only roll back an idempotent restore if this call changed globals.
    if (outcome.status === 'already-restored' && !refreshGlobals) throw error
    throw importFailure(error, await rollbackStore(store, outcome.projectId, prior))
  }
  return outcome
}

/** Import a v1 snapshot into both stores, same rollback contract. */
export function importV1CrossStore(storage: StorageLike, store: ProjectStoreImpl, snapshot: ProjectSnapshot): Promise<ProjectRecord> {
  return withStoreMutation(() => importV1Unlocked(storage, store, snapshot))
}

async function importV1Unlocked(storage: StorageLike, store: ProjectStoreImpl, snapshot: ProjectSnapshot): Promise<ProjectRecord> {
  const { name, template } = snapshot.project
  await settleBeforeRestore(storage, store, name, template)
  const registry = await store.registry()
  const priorId = registry.byName[name]
  const priorRecord = priorId ? await store.load(priorId) : null
  let record = recordFromV1(snapshot, priorId)
  if (priorRecord) record = preserveNewerEvidence(priorRecord, record)
  // A restored pin is historical in both stores, not a fresh bridge observation.
  if ('evidence-pin' in record.state)
    record.state['evidence-pin'] = restoredEvidencePin(record.state['evidence-pin'])
  await store.save(record, record.globals) // IDB first; failure leaves cache untouched
  try {
    materializeRecord(storage, record, 'restore-globals', (await store.registry()).globals ?? {})
  } catch (error) {
    throw importFailure(
      error,
      await rollbackStore(store, record.projectId, {
        registry,
        records: [priorRecord],
      }),
    )
  }
  return record
}

function cacheMatchesRecord(
  storage: StorageLike,
  snapshot: ProjectSnapshot,
  justMaterialized: boolean,
): boolean {
  const { name, template } = snapshot.project
  const names = JSON.parse(storage.getItem(`${STORAGE_PREFIX}projects`) ?? '[]')
  const templates = JSON.parse(storage.getItem(`${STORAGE_PREFIX}project-templates`) ?? '{}')
  if (!Array.isArray(names) || !names.includes(name) || templates?.[name] !== template) return false

  const actual = composeProjectSnapshot(storage, name, template, {}).state
  const expected = { ...snapshot.state }
  const pin = projectKey('evidence-pin', name)
  if (Object.prototype.hasOwnProperty.call(expected, pin)) expected[pin] = restoredEvidencePin(expected[pin])
  // Globals are shared across projects; omitted globals are intentionally
  // retained on restore, and another project may change them after sync.
  for (const key of GLOBAL_KEYS) {
    if (justMaterialized && Object.prototype.hasOwnProperty.call(expected, key)) continue
    delete expected[key]
    delete actual[key]
  }
  if (justMaterialized) {
    // Collection may mask a dropped write via legacy fallback or a
    // synthesized default. Verify canonical entries without either.
    for (const [key, value] of Object.entries(expected)) {
      const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
      if (raw === null || canonicalJson(JSON.parse(raw)) !== canonicalJson(value)) return false
    }
    return canonicalJson(actual) === canonicalJson(expected)
  }
  // Write-through records may include synthesized required defaults that
  // were never materialized. Compare effective content on reopen and
  // accept either a live pin or its intentionally downgraded restore.
  for (const base of REQUIRED_STATE_BASES) {
    const key = projectKey(base, name)
    if (!(key in actual)) actual[key] = defaultStoredEntry(base)
    if (!(key in expected)) expected[key] = defaultStoredEntry(base)
  }
  if (pin in snapshot.state && canonicalJson(actual[pin]) === canonicalJson(snapshot.state[pin]))
    expected[pin] = snapshot.state[pin]
  return canonicalJson(actual) === canonicalJson(expected)
}

const globalRevisionKey = (key: string) => `${STORAGE_PREFIX}store-global:${key}`

function readCachedGlobalRevision(storage: StorageLike, key: string): { revision: number; origin: string; digest: string } | null {
  const raw = storage.getItem(globalRevisionKey(key))
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

function writeGlobalRevisions(storage: StorageLike, revisions: GlobalRevisions, keys: string[]): void {
  for (const key of keys) {
    const revision = revisions[key]
    if (!revision) continue
    const { value, ...stamp } = revision
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
    // Do not stamp over an edit that landed while IndexedDB was saving.
    let matches = false
    try { matches = raw !== null && canonicalJson(JSON.parse(raw)) === canonicalJson(value) } catch { /* not saved */ }
    if (matches) storage.setItem(globalRevisionKey(key), JSON.stringify({ ...stamp, digest: digestOf(value) }))
  }
}

function globalsToRecover(storage: StorageLike, revisions: GlobalRevisions): Record<string, unknown> {
  const recover: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(revisions)) {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
    const prior = readCachedGlobalRevision(storage, key)
    if (raw === null) {
      recover[key] = entry.value
      continue
    }
    if (!prior || prior.revision >= entry.revision) continue
    // Invalid/changed bytes do not prove this is the older saved value.
    try { if (prior.digest === digestOf(JSON.parse(raw))) recover[key] = entry.value } catch { /* leave present value alone */ }
  }
  return recover
}

/** A project row contains historical copies of globals. Only the workspace
 * revisions can tell whether the cache has a global edit left to commit. */
function hasPendingGlobalWrites(storage: StorageLike, cache: ProjectRecord, revisions: GlobalRevisions): boolean {
  return Object.entries(globalWritesOf(cache, globalsToRecover(storage, revisions))).some(([key, value]) =>
    !revisions[key] || canonicalJson(revisions[key].value) !== canonicalJson(value))
}

function globalWritesOf(cache: ProjectRecord, recovered: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(cache.globals).filter(([key]) => !(key in recovered)))
}

function materializeRecoveredGlobals(storage: StorageLike, revisions: GlobalRevisions): void {
  // Re-evaluate against the latest registry and cache, rather than restore
  // values captured before the async save over a newer cache edit.
  for (const [key, value] of Object.entries(globalsToRecover(storage, revisions))) {
    const storageKey = `${STORAGE_PREFIX}${key}`
    const raw = JSON.stringify(value)
    storage.setItem(storageKey, raw)
    if (storage.getItem(storageKey) !== raw)
      throw new SnapshotError(`Recovered workspace setting "${key}" could not be saved locally.`)
  }
}

function captureGlobalCache(storage: StorageLike) {
  return GLOBAL_KEYS.map((key) => ({
    key,
    raw: storage.getItem(`${STORAGE_PREFIX}${key}`),
    stamp: storage.getItem(globalRevisionKey(key)),
  }))
}

function preserveInterveningGlobals(storage: StorageLike, before: ReturnType<typeof captureGlobalCache>): void {
  for (const { key, raw, stamp } of before) {
    // Old journals don't identify the edited key. If bytes changed while
    // saving, their old stamp cannot be used to hydrate over the edit.
    if (stamp !== null && storage.getItem(globalRevisionKey(key)) === stamp &&
      storage.getItem(`${STORAGE_PREFIX}${key}`) !== raw)
      storage.removeItem(globalRevisionKey(key))
  }
}

function finishCacheSync(storage: StorageLike, record: ProjectRecord, revisions: GlobalRevisions, pending: PendingSync | null): void {
  // Project edits advance the journal, not the revision of unrelated globals.
  materializeRecoveredGlobals(storage, revisions)
  writeGlobalRevisions(storage, revisions, [...GLOBAL_KEYS])
  // Leave the journal intact on failure; a newer intent is rebased, not cleared.
  writeSyncMarker(storage, record)
  settlePendingSync(storage, record, pending?.revision ?? null, pending?.chainId)
}

function materializeRecord(
  storage: StorageLike,
  record: ProjectRecord,
  mode: 'restore-globals' | 'project-only',
  revisions: GlobalRevisions,
  recoveredRevision: string | null = null,
): void {
  assertStoredSchemaVersion(storage, record.name)
  assertPendingRevision(storage, record.name, recoveredRevision)
  withCacheRollback(storage, () => {
    const snapshot = recordToV1Snapshot(record)
    if (mode === 'project-only') {
      // Recover from the workspace revision, never a per-project copy.
      for (const key of GLOBAL_KEYS) delete snapshot.state[key]
      Object.assign(snapshot.state, globalsToRecover(storage, revisions))
    }
    applyProjectSnapshot(storage, snapshot)
    if (!cacheMatchesRecord(storage, snapshot, true))
      throw new SnapshotError(`Local cache read-back did not match the project store for "${record.name}".`)
    writeGlobalRevisions(storage, revisions, GLOBAL_KEYS.filter((key) => key in snapshot.state))
    writeSyncMarker(storage, record)
    // A conflict copy has already preserved the exact revision being cleared.
    if (recoveredRevision !== null) storage.removeItem(pendingSyncKey(record.name))
  })
}

async function preservePendingConflict(
  storage: StorageLike, store: ProjectStoreImpl, record: ProjectRecord,
  cache: ProjectRecord, pending: PendingSync, revisions: GlobalRevisions,
): Promise<ProjectRecord> {
  const globalCache = captureGlobalCache(storage)
  const recoveredGlobals = globalsToRecover(storage, revisions)
  const globalWrites = globalWritesOf(cache, recoveredGlobals)
  // Reuse the copy even if the edit chain advances during a save.
  const chain = pending.chainId ?? pending.revision
  const cloneId = conflictCloneId(record.name, chain)
  const existingClone = await store.load(cloneId) ?? (chain !== pending.revision ?
    await store.load(conflictCloneId(record.name, pending.revision)) : null)
  const taken = (await store.list()).map(({ name }) => name)
  const clone = {
    ...cache,
    projectId: existingClone?.projectId ?? cloneId,
    name: existingClone?.name ?? uniqueName(`${record.name} (pending edit)`, taken),
    createdAt: existingClone?.createdAt ?? cache.createdAt,
    state: { ...cache.state },
    globals: { ...cache.globals, ...recoveredGlobals },
  }
  remapEvidenceIdentity(clone)
  clone.envReviewRequired = hasEnvValues(clone) || undefined
  // Save shared edits along with the clone; never save over the owner row.
  assertPendingRevision(storage, record.name, pending.revision)
  await store.save(clone, globalWrites)
  revisions = (await store.registry()).globals ?? revisions
  preserveInterveningGlobals(storage, globalCache)
  const active = storage.getItem(`${STORAGE_PREFIX}active-project`)
  assertPendingRevision(storage, record.name, pending.revision)
  writeGlobalRevisions(storage, revisions, [...GLOBAL_KEYS])
  const refreshedGlobals = new Set(Object.keys(globalsToRecover(storage, revisions)))
  const materialized = new Set<string>()
  try {
    // Clear the intent only after both versions are in the cache.
    materializeRecord(storage, clone, 'project-only', revisions)
    materialized.add(clone.name)
    materializeRecord(storage, record, 'project-only', revisions, pending.revision)
    materialized.add(record.name)
  } finally {
    if (active !== null && active !== storage.getItem(`${STORAGE_PREFIX}active-project`))
      try { storage.setItem(`${STORAGE_PREFIX}active-project`, active) } catch { /* keep materialized active */ }
    if (materialized.size) {
      // The cache and journal are already on the new base. Fence stored
      // setters before yielding, including globals used by sibling views.
      invalidateStoredCache((key) => {
        const project = parseProjectKey(key)?.project
        return project !== undefined ? materialized.has(project) :
          refreshedGlobals.has(key) || key === 'projects' || key === 'project-templates' || key === 'active-project'
      })
    }
  }
  return clone
}

export type ReconcileReport = {
  hydrated: string[]
  /** Pending cache edits committed cache -> IDB at boot. */
  recovered: string[]
  /** Conflicted pending edits kept as copies (clone names). */
  conflicts: string[]
  failed: { name: string; reason: string }[]
  envReview: boolean
}

/**
 * Boot reconciliation. A pending-sync intent means the cache is newer
 * than IndexedDB (edit inside the debounce window): commit cache ->
 * IDB, never hydrate over it; failure keeps cache + intent for the
 * next boot. Otherwise IndexedDB is primary: any record the cache
 * does not reflect (missing project, stale/absent sync marker, name
 * divergence) is materialized without replacing shared globals. An
 * unsupported or unreadable cache is reported, not overwritten.
 */
export function reconcileStoreToCache(storage: StorageLike, store: ProjectStoreImpl): Promise<ReconcileReport> {
  return withStoreMutation(() => reconcileStoreToCacheUnlocked(storage, store))
}

async function reconcileStoreToCacheUnlocked(storage: StorageLike, store: ProjectStoreImpl): Promise<ReconcileReport> {
  const report: ReconcileReport = {
    hydrated: [],
    recovered: [],
    conflicts: [],
    failed: [],
    envReview: false,
  }
  const activeBefore = storage.getItem(`${STORAGE_PREFIX}active-project`)
  let revisions = await store.globalRevisions()
  for (const summary of await store.list()) {
    const record = await store.load(summary.projectId)
    if (!record) continue
    if (record.envReviewRequired) report.envReview = true
    try {
      assertStoredSchemaVersion(storage, record.name)
    } catch (error) {
      report.failed.push({ name: record.name, reason: error instanceof Error ? error.message : 'Cache schema could not be read.' })
      continue
    }
    const pending = readPendingSync(storage, record.name)
    if (pending) {
      try {
        const template = cachedTemplate(storage, record.name, record.template)
        const cacheRecord = recordFromV1(
          composeProjectSnapshot(storage, record.name, template, {}),
          record.projectId,
        )
        const sameProject = sameProjectContent(cacheRecord, record)
        if (sameProject && !hasPendingGlobalWrites(storage, cacheRecord, revisions)) {
          // Both the project and any actual global edits are committed.
          finishCacheSync(storage, record, revisions, pending)
          report.recovered.push(record.name)
          continue
        }
        const saved = await syncProjectToStoreUnlocked(storage, record.name, template, store)
        revisions = (await store.registry()).globals ?? revisions
        if (saved.name !== record.name) report.conflicts.push(saved.name)
        else report.recovered.push(record.name)
      } catch (error) {
        report.failed.push({
          name: record.name,
          reason: `pending edit could not be committed to the project store (${error instanceof Error ? error.message : 'unknown error'}); it is kept in the local cache and will retry next open`,
        })
      }
      continue
    }
    try {
      const marker = readSyncMarker(storage, record.name)
      // Older restores could write a current marker over unreconciled state.
      // A failed read is not permission to replace the cache.
      const missingGlobals = Object.keys(globalsToRecover(storage, revisions)).length > 0
      if (!missingGlobals && marker?.projectId === record.projectId && marker.updatedAt === record.updatedAt &&
        (marker.digest === undefined || marker.digest === recordDigest(record)) &&
        cacheMatchesRecord(storage, recordToV1Snapshot(record), false)) continue
      materializeRecord(storage, record, 'project-only', revisions)
      report.hydrated.push(record.name)
    } catch (error) {
      report.failed.push({
        name: record.name,
        reason: error instanceof Error ? error.message : 'cache write failed',
      })
    }
  }
  if ((report.hydrated.length || report.conflicts.length) && activeBefore)
    try { storage.setItem(`${STORAGE_PREFIX}active-project`, activeBefore) } catch { /* keep imported active */ }
  return report
}

// --- browser singleton + cache sync -------------------------------------------

let browserStore: ProjectStoreImpl | null = null
export function getBrowserStore(): ProjectStoreImpl {
  browserStore ??= new ProjectStoreImpl(new IndexedDbBackend())
  return browserStore
}

/**
 * Sync one project from the localStorage cache into IndexedDB
 * (write-through). Identity comes from the recorded name->UUID
 * mapping; a brand-new project gets its UUID here.
 */
export function syncProjectToStore(
  storage: StorageLike,
  name: string,
  template: ProjectTemplate,
  store: ProjectStoreImpl = getBrowserStore(),
): Promise<ProjectRecord> {
  return withStoreMutation(() => syncProjectToStoreUnlocked(storage, name, template, store))
}

export function syncPendingProjectToStore(storage: StorageLike, name: string, store = getBrowserStore()): Promise<ProjectRecord | null> {
  return withStoreMutation(() => {
    // A debounce callback can wait behind a restore or another sync.
    // Re-read both the intent and template only after acquiring the lock.
    if (!readPendingSync(storage, name)) return Promise.resolve(null)
    return syncProjectToStoreUnlocked(storage, name, cachedTemplate(storage, name, 'clinic'), store)
  })
}

async function syncProjectToStoreUnlocked(storage: StorageLike, name: string, template: ProjectTemplate, store: ProjectStoreImpl): Promise<ProjectRecord> {
  const globals = await store.globalRevisions()
  const registry = await store.registry()
  const existing = registry.byName[name]
    ? await store.load(registry.byName[name])
    : null
  // Capture the revision alongside the snapshot after loading its base.
  // Edits landing during the async save stay pending.
  const capturedPending = readPendingSync(storage, name)
  if (existing && capturedPending && pendingBaseMismatch(capturedPending, existing)) {
    const cache = recordFromV1(composeProjectSnapshot(storage, name, template, {}), existing.projectId)
    if (!sameProjectContent(cache, existing))
      return preservePendingConflict(storage, store, existing, cache, capturedPending, globals)
  }
  const snapshot = collectProjectSnapshot(storage, name, template)
  const globalCache = captureGlobalCache(storage)
  const record = recordFromV1(
    snapshot,
    existing?.projectId ?? registry.byName[name] ?? newProjectId(),
  )
  const recoveredGlobals = globalsToRecover(storage, globals)
  const globalWrites = globalWritesOf(record, recoveredGlobals)
  if (existing) {
    record.createdAt = existing.createdAt
    // An absent/unreadable cache entry is not a global deletion. Settings
    // explicitly cleared by the UI are persisted values (e.g. an empty list).
    record.globals = { ...existing.globals, ...record.globals }
    record.envReviewRequired = existing.envReviewRequired
  }
  Object.assign(record.globals, recoveredGlobals)
  await store.save(record, globalWrites)
  const revisions = (await store.registry()).globals ?? {}
  preserveInterveningGlobals(storage, globalCache)
  finishCacheSync(storage, record, revisions, capturedPending)
  return record
}

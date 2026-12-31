import { expect, test } from 'bun:test'
import {
  MemoryBackend,
  ProjectStoreImpl,
  cleanupV1Source,
  importV1CrossStore,
  importV2CrossStore,
  markPendingSync,
  readPendingSync,
  syncMarkerKey,
  migrateV1Projects,
  reconcileStoreToCache,
  parseAnySnapshot,
  parseSnapshotV2,
  recordFromV1,
  preserveNewerEvidence,
  serializeSnapshotV2,
  recordToV1Snapshot,
  syncPendingProjectToStore,
  syncProjectToStore,
  type ProjectRecord,
} from '../src/project-store'
import {
  SNAPSHOT_APP,
  collectProjectSnapshot,
  serializeProjectSnapshot,
  type StorageLike,
} from '../src/project-snapshot'
import { projectKey, STORAGE_PREFIX, storedWriteProject } from '../src/storage-keys'
import { clearStoredSessionState, createStoredSetter, readStoredValue, setStoredWriteListener, updateStoredValue, type Note } from '../src/model'
import { activeExportedRun, buildHandoff, classifyPair, exportedRunRecordOf, specIdentityOf, validateHandoff, type HandoffInput, type ResultV3 } from '../src/handoff-contract'
import { taskNames } from '../src/components/WorkflowStages'
import { generatePlanTasks, type BoardTask } from '../src/planning'
import {
  applyResultImport, buildTestsDone, currentResult, effectiveTaskSources,
  implementationCompletion, resultAttestationKey, resultExpiryMessage, resultScopeOf,
  type ImportedResult, type TaskSourceRecord,
} from '../src/result-import'
import { exportedRunStatus, exportGenerationPosition, exportSettlesHold, hasHandoffWriteHold, recordExportedRun, type ExportedRunHistory, type ExportedRunRecord, type HandoffWriteHold } from '../src/run-contract'
import { composeCoherentBackup, persistExportSettlement } from '../src/evidence-commit'
import { answersExportedRun, evidenceLabel, expectedBindingFromRecord, matchResultToRepo, nextStrictRecord, strictRecordFor, strictRequired, type StrictEvidence } from '../src/bridge-evidence'
import { deployReadiness } from '../src/stage-readiness'
import { approvedIntentInput, resultForHandoff } from './fixtures/approved-intent'

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>()
  quota = Number.POSITIVE_INFINITY
  get length() { return this.map.size }
  key(index: number) { return [...this.map.keys()][index] ?? null }
  getItem(key: string) { return this.map.get(key) ?? null }
  setItem(key: string, value: string) {
    const next = new Map(this.map); next.set(key, value)
    const bytes = [...next.entries()].reduce((n, [k, v]) => n + k.length + v.length, 0)
    if (bytes > this.quota) throw new Error('QuotaExceededError')
    this.map = next
  }
  bytes() { return [...this.map.entries()].reduce((n, [k, v]) => n + k.length + v.length, 0) }
  removeItem(key: string) { this.map.delete(key) }
}

function seedV1(storage: MemoryStorage, name: string, branch = 'main') {
  const set = (key: string, value: unknown) =>
    storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
  const projects = JSON.parse(storage.getItem('studio-v1:projects') ?? '[]')
  if (!projects.includes(name)) set('projects', [...projects, name])
  set('active-project', name)
  const templates = JSON.parse(storage.getItem('studio-v1:project-templates') ?? '{}')
  set('project-templates', { ...templates, [name]: 'blank' })
  const pk = (base: string) => projectKey(base, name)
  set(pk('schema-version'), 1)
  set(pk('stage-v2'), 3)
  set(pk('approved-v2'), [0, 1, 2])
  set(pk('product-plan'), { overview: name, requirements: [], flows: [], scope: [], criteria: [] })
  set(pk('task-board'), [])
  set(pk('task-plan-version'), 'fp')
  set(pk('plan-stage-review'), [])
  set(pk('screens'), [])
  set(pk('screen'), '')
  set(pk('design'), { accent: '#7250d5', typography: 'Modern', headline: '' })
  set(pk('branches'), [branch])
  set(pk('branch'), branch)
  set(pk('branch-snapshots'), {})
  set(pk('notes'), [{ id: 'n1', text: `note ${name}`, time: '9:00 AM' }])
  set(pk('tasks'), [true])
  set(pk('tests'), [true])
  set(pk('test-fix'), false)
  set(pk('environment'), 'Production')
  set(pk('releases'), [])
  set(pk('preflight'), [false, false, false, false, false])
  set(pk('published'), false)
  set(pk('environment-vars'), [{ key: 'API_URL', value: 'https://x' }])
  set(pk('evidence-strict'), { project: name, resultId: 'run-abc' })
  set(pk('evidence-pin'), {
    project: name, ctxId: 'ctx-0123abcd', resultId: 'run-abc',
    repoId: 'repo-1', branch, head: 'abc1234', changedPaths: [],
    observedAt: '2026-12-14T00:00:00.000Z',
  })
  set('environment-vars', [{ key: 'GLOBAL_SECRET', value: 'shh' }])
  set('coding-agent', 'Pi')
}

const newStore = (quota?: number) =>
  new ProjectStoreImpl(new MemoryBackend(quota))

class AfterCommitBackend extends MemoryBackend {
  afterCommit?: () => void
  override async putMany(...args: Parameters<MemoryBackend['putMany']>) {
    await super.putMany(...args)
    const edit = this.afterCommit
    this.afterCommit = undefined
    edit?.()
  }
}

test('A1: restoring an older backup preserves newer supersession binding; fresh restore keeps backup evidence', () => {
  const incoming = { projectId: 'p', name: 'demo', template: 'blank', schemaVersion: 2 as const, createdAt: '2026-01-01', updatedAt: '2026-01-01', globals: {}, state: { 'handoff-run': { runId: 'run-old', createdAt: '2026-01-01T00:00:00Z' }, 'imported-result': { id: 'old-result' }, 'handoff-ctx': 'ctx-old' } }
  const existing = { ...incoming, updatedAt: '2027-01-01', state: { ...incoming.state, 'handoff-run': { runId: 'run-new', createdAt: '2027-01-01T00:00:00Z' }, 'imported-result': { id: 'new-result' }, 'handoff-ctx': 'ctx-new' } }
  expect(preserveNewerEvidence(existing, incoming).state).toMatchObject({ 'handoff-run': { runId: 'run-new' }, 'imported-result': { id: 'new-result' }, 'handoff-ctx': 'ctx-new' })
  const actuallyNewerBackup = { ...incoming, state: { ...incoming.state, 'handoff-run': { runId: 'run-backup-new', createdAt: '2028-01-01T00:00:00Z' } } }
  expect(preserveNewerEvidence(existing, actuallyNewerBackup).state['handoff-run']).toMatchObject({ runId: 'run-new' })
  const ambiguousBackup = { ...incoming, state: { ...incoming.state, 'handoff-run': { runId: 'run-ambiguous' } } }
  expect(preserveNewerEvidence(existing, ambiguousBackup).state['handoff-run']).toEqual(existing.state['handoff-run'])
  expect(preserveNewerEvidence(null, incoming)).toEqual(incoming)
})

test('A1 exportRecord is read-only and reconciliation keeps authoritative successor', async () => {
  const store = newStore()
  const record = { projectId: '00000000-0000-4000-8000-000000000001', name: 'demo', template: 'blank', schemaVersion: 2 as const, createdAt: '2026-01-01', updatedAt: '2026-01-01', globals: {}, state: { 'stage-v2': 0, 'approved-v2': [], 'product-plan': { overview: '', requirements: [], flows: [], scope: [], criteria: [] }, 'task-board': [], 'task-plan-version': '', 'plan-stage-review': [], screens: [], screen: '', design: { accent: '#7250d5', typography: 'Modern', headline: '' }, branches: ['main'], branch: 'main', 'branch-snapshots': {}, notes: [], tasks: [false], tests: [], 'test-fix': false, environment: 'Production', releases: [], preflight: {}, published: false, 'handoff-run': { runId: 'run-00000000-0000-4000-8000-000000000001', ctxId: 'ctx-1234abcd', specDigest: 'sha256:' + 'a'.repeat(64), handoffDigest: 'sha256:' + 'b'.repeat(64), baseCommit: null, exportGeneration: 1 } } }
  await store.save(record)
  const before = await store.load(record.projectId)
  const exported = await store.exportRecord({ ...record, state: { ...record.state, tasks: [true] } }, 'private-backup')
  expect(exported.state.tasks).toEqual([true])
  expect((await store.load(record.projectId))?.state.tasks).toEqual(before?.state.tasks)
  const successor = { ...record, state: { ...record.state, tasks: [true], 'handoff-run': { runId: 'run-00000000-0000-4000-8000-000000000002', ctxId: 'ctx-1234abcd', specDigest: 'sha256:' + 'a'.repeat(64), handoffDigest: 'sha256:' + 'c'.repeat(64), baseCommit: null, exportGeneration: 2 } } }
  await store.save(successor)
  expect((await store.load(record.projectId))?.state['handoff-run']).toMatchObject({ runId: 'run-00000000-0000-4000-8000-000000000002', exportGeneration: 2 })
})

test('A1.2 restore reconciles per-spec generations; ignores missing/misleading timestamps and V1/name identity', () => {
  const existing: ProjectRecord = { projectId: 'dest', name: 'demo', template: 'blank', schemaVersion: 2, createdAt: '2020-01-01', updatedAt: '2020-01-01', globals: {}, state: { 'handoff-run': { runId: 'B', ctxId: 'ctx', specDigest: 'spec', exportGeneration: 4, createdAt: '2020-01-01', priorSpecs: [{ runId: 'C', ctxId: 'other', specDigest: 'other', exportGeneration: 2 }] }, 'imported-result': { id: 'result-B' }, tasks: [true] } }
  const noBinding: ProjectRecord = { ...existing, projectId: 'incoming', state: { tasks: [false], 'handoff-run': null } }
  const restored = preserveNewerEvidence(existing, noBinding)
  expect(restored.state['handoff-run']).toMatchObject({ runId: 'B', exportGeneration: 4 })
  expect(restored.state['imported-result']).toEqual({ id: 'result-B' })
  expect(restored.state.tasks).toEqual([true])
  const future = { ...noBinding, state: { ...noBinding.state, 'handoff-run': { runId: 'A', ctxId: 'ctx', specDigest: 'spec', exportGeneration: 1, createdAt: '2999-01-01' } } }
  expect(preserveNewerEvidence(existing, future).state['handoff-run']).toMatchObject({ runId: 'B' })
})

test('R15 F3: established V1 restore and reopen keep the newer binding and dependent evidence in both stores', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const older = buildHandoff(approvedIntentInput)
  const newer = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
  const key = (base: string) => projectKey(base, project)
  const v1 = (handoff: typeof older, generation: number) => {
    const snapshot = collectProjectSnapshot(storage, project, template)
    return {
      ...snapshot,
      state: {
        ...snapshot.state,
        [key('handoff-run')]: { ...exportedRunRecordOf(handoff), exportGeneration: generation },
        [key('imported-result')]: { ...resultForHandoff(handoff), importedAt: handoff.exportedAt },
        [key('handoff-ctx')]: handoff.ctxId,
      },
    }
  }
  const oldBackup = parseAnySnapshot(serializeProjectSnapshot(v1(older, 1)))
  if (oldBackup.version !== 1) throw new Error('Expected a V1 backup')
  // Give the old backup visibly different dependent ctx and workspace data.
  oldBackup.snapshot.state[key('handoff-ctx')] = 'ctx-1234abcd'
  oldBackup.snapshot.state[key('notes')] = []
  const established = await importV1CrossStore(storage, store, v1(newer, 2))
  const restored = await importV1CrossStore(storage, store, oldBackup.snapshot)
  expect(restored.projectId).toBe(established.projectId)
  expect(restored.state).toMatchObject({
    'handoff-run': { runId: newer.run.runId, exportGeneration: 2 },
    'imported-result': { run: { runId: newer.run.runId } },
    'handoff-ctx': newer.ctxId,
    notes: [],
  })
  const checkBothStores = async () => {
    const loaded = (await store.load(restored.projectId))!
    const cache = recordFromV1(collectProjectSnapshot(storage, project, template), restored.projectId)
    expect(loaded).toEqual(restored)
    expect(cache.state).toEqual(loaded.state)
    expect(cache.globals).toEqual(loaded.globals)
    // Marker encodes the reconciled IDB revision, not the incoming copy.
    const marker = JSON.parse(storage.getItem(syncMarkerKey(project))!)
    const digestText = JSON.stringify([loaded.projectId, loaded.name, loaded.template, loaded.state, loaded.globals])
    let hash = 0x811c9dc5
    for (let i = 0; i < digestText.length; i++) hash = Math.imul(hash ^ digestText.charCodeAt(i), 0x01000193)
    expect(marker).toEqual({ projectId: loaded.projectId, updatedAt: loaded.updatedAt, digest: (hash >>> 0).toString(16) })
  }
  await checkBothStores()
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ hydrated: [], failed: [] })
  await checkBothStores()

  // Simulate the pre-fix bug: older cache data under the same valid marker.
  const oldState = oldBackup.snapshot.state
  for (const base of ['handoff-run', 'imported-result', 'handoff-ctx'])
    storage.setItem(`studio-v1:${key(base)}`, JSON.stringify(oldState[key(base)]))
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ hydrated: [project], failed: [] })
  await checkBothStores()
})

test.each(['v1-unmapped', 'v2-idempotent', 'v2-overlap', 'v2-skip', 'v2-replace'] as const)(
  'Astra A1: %s restore leaves the pending successor current through reopen', async (mode) => {
    const storage = new MemoryStorage()
    const store = newStore()
    const { project, template } = approvedIntentInput
    seedV1(storage, project)
    storage.setItem('studio-v1:project-templates', JSON.stringify({ [project]: template }))
    const set = (base: string, value: unknown) => storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
    const a = buildHandoff(approvedIntentInput)
    const b = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
    const resultA = { ...resultForHandoff(a), importedAt: a.exportedAt }
    set('imported-result', resultA)
    set('handoff-ctx', a.ctxId)
    set('handoff-run', { ...exportedRunRecordOf(a), exportGeneration: 1 })
    const v1 = collectProjectSnapshot(storage, project, template)
    const prior = mode === 'v1-unmapped' ? null : await syncProjectToStore(storage, project, template, store)
    const v2 = prior ? await store.export(prior.projectId, 'private-backup') : null
    expect(currentResult(resultA, a.ctxId, exportedRunRecordOf(a), a.run.specDigest)).toEqual(resultA)

    markPendingSync(storage, project)
    const successor = { ...exportedRunRecordOf(b), exportGeneration: 2 }
    set('handoff-run', successor)
    expect(currentResult(resultA, a.ctxId, successor, a.run.specDigest)).toBeNull()
    if (mode === 'v1-unmapped') {
      expect((await store.registry()).byName[project]).toBeUndefined()
      await importV1CrossStore(storage, store, v1)
    } else {
      if (!v2) throw new Error('Expected V2 backup')
      if (mode === 'v2-overlap' || mode === 'v2-replace') v2.state.notes = []
      const resolution = mode === 'v2-skip' ? 'skip' : mode === 'v2-replace' ? 'replace' : undefined
      const outcome = await importV2CrossStore(storage, store, v2, resolution)
      expect(outcome.status).toBe({ 'v2-overlap': 'overlap', 'v2-skip': 'skipped', 'v2-idempotent': 'already-restored', 'v2-replace': 'imported' }[mode])
      if (mode === 'v2-skip') expect(readPendingSync(storage, project)).not.toBeNull()
    }
    expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [], conflicts: [] })
    const id = (await store.registry()).byName[project]
    const record = (await store.load(id))!
    const cache = recordFromV1(collectProjectSnapshot(storage, project, template), id)
    for (const state of [record.state, cache.state]) {
      const history = state['handoff-run'] as ExportedRunHistory
      expect(history).toEqual(successor)
      expect(currentResult(state['imported-result'] as ImportedResult, a.ctxId, history, a.run.specDigest)).toBeNull()
    }
    expect(readPendingSync(storage, project)).toBeNull()
  },
)

test('Astra B2: concurrent restore settlement and sync allocate one authoritative UUID', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const backend = new MemoryBackend()
  const restoring = new ProjectStoreImpl(backend)
  const syncing = new ProjectStoreImpl(backend)
  const backup = collectProjectSnapshot(storage, 'demo', 'blank')
  markPendingSync(storage, 'demo')
  const [restored, synced, debounce] = await Promise.all([
    importV1CrossStore(storage, restoring, backup),
    syncProjectToStore(storage, 'demo', 'blank', syncing),
    syncPendingProjectToStore(storage, 'demo', new ProjectStoreImpl(backend)),
  ])
  expect(synced.projectId).toBe(restored.projectId)
  expect(debounce).toBeNull()
  expect(await syncing.list()).toEqual([expect.objectContaining({ name: 'demo', projectId: restored.projectId })])
  expect((await syncing.registry()).byName).toEqual({ demo: restored.projectId })
  markPendingSync(storage, 'demo')
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"after-restore"')
  await syncPendingProjectToStore(storage, 'demo', syncing)
  expect(await reconcileStoreToCache(storage, restoring)).toMatchObject({ failed: [], conflicts: [] })
  expect((await restoring.load(restored.projectId))?.state.branch).toBe('after-restore')
  expect(await restoring.list()).toHaveLength(1)
})

test('Astra B2: atomic saves reject a competing UUID and retain concurrent distinct registry entries', async () => {
  const backend = new MemoryBackend()
  const left = new ProjectStoreImpl(backend)
  const right = new ProjectStoreImpl(backend)
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
  const a = recordFromV1(snapshot, '00000000-0000-4000-8000-000000000001')
  const b = recordFromV1(snapshot, '00000000-0000-4000-8000-000000000002')
  const other = { ...a, name: 'unrelated', projectId: '00000000-0000-4000-8000-000000000003' }
  const outcomes = await Promise.allSettled([left.save(a), right.save(b), right.save(other)])
  expect(outcomes.slice(0, 2).filter((item) => item.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes[2].status).toBe('fulfilled')
  const registry = (await right.registry()).byName
  expect(registry.unrelated).toBe(other.projectId)
  expect((await right.list()).filter(({ name }) => name === 'demo').map(({ projectId }) => projectId)).toEqual([registry.demo])
})

test('A1.3 fresh blank and clinic v1 records materialize valid defaults', () => {
  for (const template of ['blank', 'clinic']) {
    const snap = { app: SNAPSHOT_APP, schemaVersion: 1 as const, exportedAt: new Date().toISOString(), project: { name: `fresh-${template}`, template }, state: {} }
    const record = recordFromV1(snap as any, `id-${template}`)
    expect(record.state.tasks).toBeDefined()
    expect(record.state.preflight).toEqual({})
    expect(record.state.environment).toBe('Production')
    expect(Array.isArray(record.state.releases)).toBe(true)
  }
})

test('migration: v1 projects get UUIDs, state + strict pin preserved, v1 retained, idempotent', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  seedV1(storage, 'snapshots-demo', 'feature')
  const store = newStore()
  const report = await migrateV1Projects(storage, store)
  expect(report.migrated.map((m) => m.name).sort()).toEqual(['demo', 'snapshots-demo'])
  expect(report.quarantined).toEqual([])
  const list = await store.list()
  expect(list).toHaveLength(2)
  expect(list[0].projectId).not.toBe(list[1].projectId)
  const demo = await store.load(list.find((p) => p.name === 'demo')!.projectId)
  expect(demo!.state['branch']).toBe('main')
  expect(demo!.state['evidence-strict']).toEqual({ project: 'demo', resultId: 'run-abc' })
  expect((demo!.state['evidence-pin'] as { head: string }).head).toBe('abc1234')
  expect(demo!.globals['environment-vars']).toEqual([{ key: 'GLOBAL_SECRET', value: 'shh' }])
  // v1 source retained until explicit cleanup
  expect(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)).toBe('"main"')
  const again = await migrateV1Projects(storage, store)
  expect(again.migrated).toEqual([])
  expect(again.alreadyMigrated.sort()).toEqual(['demo', 'snapshots-demo'])
  const cleaned = await cleanupV1Source(storage, store)
  expect(cleaned.sort()).toEqual(['demo', 'snapshots-demo'])
  expect(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)).toBeNull()
  expect(await store.list()).toHaveLength(2)
})

test('migration: corrupt entry quarantined with report, other data migrates, v1 kept', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  storage.setItem(`studio-v1:${projectKey('notes', 'demo')}`, '{broken')
  const store = newStore()
  const report = await migrateV1Projects(storage, store)
  expect(report.migrated).toHaveLength(1)
  expect(report.quarantined).toEqual([
    { project: 'demo', key: 'notes', reason: 'not valid JSON' },
  ])
  expect(storage.getItem(`studio-v1:${projectKey('notes', 'demo')}`)).toBe('{broken')
})

test('snapshot v2 round-trip: private keeps env, shareable strips secrets + globals', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const priv = await store.export(summary.projectId, 'private-backup')
  expect(priv.exportKind).toBe('private-backup')
  expect(priv.state['environment-vars']).toEqual([{ key: 'API_URL', value: 'https://x' }])
  expect(priv.globals?.['environment-vars']).toBeDefined()
  const shareable = await store.export(summary.projectId, 'shareable')
  expect(shareable.state['environment-vars']).toBeUndefined()
  expect(shareable.globals).toBeUndefined()
  expect(JSON.stringify(shareable)).not.toContain('GLOBAL_SECRET')
  // strict pin survives both (no token in it)
  expect(shareable.state['evidence-strict']).toEqual({ project: 'demo', resultId: 'run-abc' })
  const text = serializeSnapshotV2(priv)
  const parsed = parseAnySnapshot(text)
  expect(parsed.version).toBe(2)
  const fresh = newStore()
  const outcome = await fresh.import(parseSnapshotV2(text))
  expect(outcome.status).toBe('imported')
  if (outcome.status === 'imported') expect(outcome.envReviewRequired).toBe(true)
  const restored = await fresh.load(summary.projectId)
  expect(restored!.state['notes']).toEqual([{ id: 'n1', text: 'note demo', time: '9:00 AM' }])
})

const fullBase = 'abcdef0123456789abcdef0123456789abcdef01'
const restoredResultCases: {
  label: string
  error?: string
  change?: (result: ResultV3) => void
  collision?: boolean
  omitExport?: boolean
  exportDrift?: 'ctxId' | 'specDigest' | 'both'
  baseCommit?: string
  stackRoundTrip?: 'superseded' | 'current'
}[] = [
  { label: 'exact export and known tasks' },
  { label: 'stack round-trip cannot revive A after exports B and C', stackRoundTrip: 'superseded', error: 'runId mismatch' },
  { label: 'stack round-trip still accepts B after unrelated export C', stackRoundTrip: 'current' },
  { label: 'no recorded export', omitExport: true },
  { label: 'recorded export from another spec', exportDrift: 'both' },
  { label: 'newer export matches only specDigest', exportDrift: 'ctxId', error: 'inconsistent spec identity' },
  { label: 'newer export matches only ctxId', exportDrift: 'specDigest', error: 'inconsistent spec identity' },
  {
    label: 'unknown implementation task', error: 'unknown task id "impl-99"',
    change: (result) => result.tasks.push({ id: 'impl-99', status: 'done' }),
  },
  {
    label: 'unknown task with no active export', error: 'unknown task id "impl-99"', omitExport: true,
    change: (result) => result.tasks.push({ id: 'impl-99', status: 'done' }),
  },
  {
    label: 'foreign handoff digest for the same spec and run', error: 'handoffDigest mismatch',
    change: (result) => { result.run.handoffDigest = `sha256:${'b'.repeat(64)}` },
  },
  {
    label: 'reported base when the active export recorded null', error: 'baseCommit mismatch',
    change: (result) => { result.run.baseCommit = 'a'.repeat(40) },
  },
  { label: 'exact full base echo', baseCommit: fullBase },
  { label: 'exact short base echo', baseCommit: fullBase.slice(0, 7) },
  {
    label: 'reported base is a prefix', baseCommit: fullBase, error: 'baseCommit mismatch',
    change: (result) => { result.run.baseCommit = fullBase.slice(0, 7) },
  },
  {
    label: 'reported base is a superstring', baseCommit: fullBase.slice(0, 7), error: 'baseCommit mismatch',
    change: (result) => { result.run.baseCommit = fullBase },
  },
  {
    label: 'reported base differs only in case', baseCommit: fullBase, error: 'baseCommit mismatch',
    change: (result) => { result.run.baseCommit = fullBase.toUpperCase() },
  },
  { label: 'board/checklist ID collision', error: 'duplicate task id "impl-01"', collision: true },
]

for (const { label, error, change, collision, omitExport, exportDrift, baseCommit, stackRoundTrip } of restoredResultCases) {
  test(`backup restore and direct import agree on result currency: ${label}`, async () => {
    const { project, template, agent, plan, branch, screens, settings, stack } = approvedIntentInput
    const [generated] = generatePlanTasks(plan, [], project, template)
    const boardTasks = [{ ...generated, id: collision ? 'impl-01' : 'board-1' }]
    const implementationTasks = taskNames.map((name) => ({ name, done: false }))
    const handoffInput = { ...approvedIntentInput, boardTasks, implementationTasks, baseCommit }
    const handoff = buildHandoff(handoffInput)
    expect(validateHandoff(handoff).ok).toBe(!collision)
    const result = resultForHandoff(handoff)
    if (collision) result.tasks = [{ id: 'impl-01', status: 'done' }]
    change?.(result)
    let exportedRun: ExportedRunHistory | null = omitExport ? null : exportedRunRecordOf(handoff)
    if (stackRoundTrip) {
      const original = { ...result, importedAt: handoff.exportedAt }
      expect(currentResult(original, handoff.ctxId, exportedRun, handoff.run.specDigest)).toBe(original)
      const successor = buildHandoff({ ...handoffInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
      const otherStack = buildHandoff({ ...handoffInput, stack: ['Next.js'], runId: 'run-00000000-0000-4000-8000-000000000032' })
      const successorRecord = exportedRunRecordOf(successor)
      const successorHistory = recordExportedRun(exportedRun, successorRecord)
      expect(currentResult(original, handoff.ctxId, successorHistory, handoff.run.specDigest)).toBeNull()
      exportedRun = recordExportedRun(successorHistory, exportedRunRecordOf(otherStack))
      expect(exportedRun.priorSpecs).toEqual([{ ...successorRecord, supersededRunIds: [handoff.run.runId] }])
      expect(activeExportedRun(exportedRun, otherStack.ctxId, otherStack.run.specDigest)?.runId).toBe(otherStack.run.runId)
      if (stackRoundTrip === 'current') result.run = resultForHandoff(successor).run
    }
    if (exportDrift) {
      const newerInput = { ...handoffInput, runId: 'run-00000000-0000-4000-8000-000000000031' }
      const newerExport = exportedRunRecordOf(buildHandoff(newerInput))
      const otherSpec = specIdentityOf({ ...newerInput, branch: 'other-spec' })
      exportedRun = {
        ...newerExport,
        ...(exportDrift !== 'specDigest' ? { ctxId: otherSpec.ctxId } : {}),
        ...(exportDrift !== 'ctxId' ? { specDigest: otherSpec.specDigest } : {}),
      }
    }
    const direct = applyResultImport({
      text: JSON.stringify(result), projectName: project,
      expectedCtxId: handoff.ctxId, expectedSpecDigest: handoff.run.specDigest,
      exportedRun,
      boardTaskIds: boardTasks.map(({ id }) => id), implementation: taskNames.map(() => false),
    })
    if (error) expect(direct).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining(error)]) })
    else expect(direct).toMatchObject({ ok: true, value: { implementation: taskNames.map(() => true) } })

    const sourceStorage = new MemoryStorage()
    const sourceStore = newStore()
    seedV1(sourceStorage, project)
    await migrateV1Projects(sourceStorage, sourceStore)
    const [summary] = await sourceStore.list()
    const backup = await sourceStore.export(summary.projectId, 'private-backup')
    const imported = { ...result, importedAt: handoff.exportedAt }
    if (baseCommit && exportedRun) {
      expect(classifyPair({ handoff, result }).status).toBe(error ? 'stale' : 'current')
      expect(answersExportedRun(imported, exportedRun)).toBe(!error)
      const head = 'c'.repeat(40)
      const committed = { ...imported, run: { ...imported.run, headCommit: head.slice(0, 7) }, commit: { sha: head.slice(0, 7) } }
      const match = matchResultToRepo(committed, {
        repoName: 'booking', repoId: 'repo-booking', branch, head, dirty: false,
        changedFiles: [], observedAt: handoff.exportedAt,
      }, expectedBindingFromRecord(exportedRun), {
        commit: head, baseKind: 'range', baseCommit: fullBase, files: [],
        totalFiles: 0, additions: 0, deletions: 0, truncated: false,
      })
      expect(match.matched).toBe(!error)
      if (error) expect(match.reasons).toContainEqual(expect.stringContaining('!= base recorded at export'))
    }
    const cache = new MemoryStorage()
    const restored = parseSnapshotV2(JSON.stringify({
      ...backup, project: { ...backup.project, template },
      globals: { ...backup.globals, 'coding-agent': agent, 'tech-stack': stack },
      state: {
        ...backup.state, 'product-plan': plan, 'task-board': boardTasks, branch,
        screens, design: settings, 'handoff-run': exportedRun,
        'imported-result': imported, tasks: taskNames.map(() => true), 'evidence-strict': null, 'evidence-pin': null,
        'task-sources': { ctxId: handoff.ctxId, resultKey: resultAttestationKey(imported), sources: taskNames.map(() => 'agent') },
        preflight: { Production: [true, true, true, true, true] },
      },
    }))
    expect((await importV2CrossStore(cache, newStore(), restored)).status).toBe('imported')
    const cached = <Value>(key: string, global = false): Value =>
      JSON.parse(cache.getItem(`studio-v1:${global ? key : projectKey(key, project)}`)!)
    const embedded = cached<ImportedResult>('imported-result')
    const savedRun = cached<ExportedRunHistory | null>('handoff-run')
    expect(embedded).toEqual(imported)
    expect(savedRun).toEqual(exportedRun)
    const restoredBoard = cached<BoardTask[]>('task-board')
    const { ctxId, specDigest } = specIdentityOf({
      project, template: restored.project.template,
      agent: cached('coding-agent', true), stack: cached('tech-stack', true), branch: cached('branch'),
      plan: cached('product-plan'), boardTasks: restoredBoard, implementationTasks,
      screens: cached<HandoffInput['screens']>('screens'), settings: cached('design'),
    })
    expect(ctxId).toBe(handoff.ctxId)
    expect(specDigest).toBe(handoff.run.specDigest)
    const exportStatus = exportedRunStatus(savedRun, ctxId, specDigest)
    expect(exportStatus).toBe(omitExport ? 'absent' : exportDrift === 'both' ? 'unrelated' : exportDrift ? 'inconsistent' : 'active')
    const activeRun = activeExportedRun(savedRun, ctxId, specDigest)
    const expectedActive = stackRoundTrip ? exportedRun?.priorSpecs?.[0] : exportedRun
    expect(activeRun).toEqual(exportStatus === 'active' ? expectedActive : null)
    const scope = resultScopeOf(project, restoredBoard.map(({ id }) => id), implementationTasks.length)
    const current = currentResult(embedded, ctxId, savedRun, specDigest, scope)
    expect(current).toEqual(error ? null : embedded)
    if (error) expect(resultExpiryMessage(embedded, ctxId, savedRun, specDigest, scope)).toContain(
      stackRoundTrip ? 'superseded history' : error,
    )
    if (stackRoundTrip === 'superseded') {
      expect(applyResultImport({
        text: JSON.stringify(embedded), expectedCtxId: ctxId, expectedSpecDigest: specDigest,
        exportedRun: savedRun, projectName: project, boardTaskIds: restoredBoard.map(({ id }) => id),
        implementation: taskNames.map(() => true),
      })).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('runId mismatch')]) })
    }
    expect(evidenceLabel({
      result: embedded, repo: null, pin: null, currentCtxId: ctxId, currentSpecDigest: specDigest,
      activeRun, exportedRun: savedRun, resultScope: scope,
    }).stale).toBe(Boolean(error))
    const taskSources = effectiveTaskSources(
      cached<TaskSourceRecord>('task-sources'), ctxId, resultAttestationKey(current),
      new Set(current?.tasks.filter(({ status }) => status === 'done').map(({ id }) => id)),
    )
    const implementation = implementationCompletion(cached<boolean[]>('tasks'), taskSources, implementationTasks.length)
    expect(implementation.agentReported).toBe(error ? 0 : implementationTasks.length)
    const evidence = buildTestsDone({
      imported: embedded, currentCtxId: ctxId, currentSpecDigest: specDigest, scope, exportedRun: savedRun,
      implementationComplete: implementation.complete,
    })
    expect(evidence).toMatchObject({ buildDone: !error, testsDone: !error })
    expect(deployReadiness({
      ...evidence, designApproved: true, checks: cached<{ Production: boolean[] }>('preflight').Production,
    }).ready).toBe(!error)
    if (exportStatus === 'inconsistent') {
      expect(buildTestsDone({
        imported: null, currentCtxId: ctxId, currentSpecDigest: specDigest, scope, exportedRun: savedRun,
        implementationComplete: true, manualCheckAttestations: { build: true, typecheck: true, unit: true, ui: true },
      })).toMatchObject({ buildDone: false, testsDone: false, awaitingActiveRunResult: true })
      expect(resultExpiryMessage(null, ctxId, savedRun, specDigest, scope)).toContain('inconsistent spec identity')
    }
  })
}

test('shareable snapshot smuggling secrets is rejected on import', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const shareable = await store.export(summary.projectId, 'shareable')
  const tampered = {
    ...shareable,
    state: { ...shareable.state, 'environment-vars': [{ key: 'K', value: 'V' }] },
  }
  expect(() => parseSnapshotV2(JSON.stringify(tampered))).toThrow(/secrets/)
})

test('overlap: same UUID different content prompts; keep-both / replace / skip; retry idempotent', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  // identical re-import: already restored, no duplicate
  expect((await store.import(snap)).status).toBe('already-restored')
  const changed = { ...snap, state: { ...snap.state, branch: 'other', branches: ['other'] } }
  const overlap = await store.import(changed)
  expect(overlap.status).toBe('overlap')
  expect((await store.import(changed, 'skip')).status).toBe('skipped')
  expect((await store.load(summary.projectId))!.state['branch']).toBe('main')
  const both = await store.import(changed, 'keep-both')
  expect(both.status).toBe('imported')
  expect(await store.list()).toHaveLength(2)
  expect((await store.list()).map((p) => p.name).sort()).toEqual(['demo', 'demo (2)'])
  const replaced = await store.import(changed, 'replace')
  expect(replaced.status).toBe('imported')
  expect((await store.load(summary.projectId))!.state['branch']).toBe('other')
})

test('quota: oversized restore fails atomically, destination unchanged, retry after freeing works', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const source = newStore()
  await migrateV1Projects(storage, source)
  const [summary] = await source.list()
  const snap = await source.export(summary.projectId, 'private-backup')
  const tiny = newStore(64)
  await expect(tiny.import(snap)).rejects.toThrow(/quota/i)
  expect(await tiny.list()).toEqual([])
  const roomy = newStore()
  expect((await roomy.import(snap)).status).toBe('imported')
})

test('v1 snapshot import assigns UUID; importing twice prompts instead of overwriting', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const v1 = collectProjectSnapshot(storage, 'demo', 'blank')
  const text = serializeProjectSnapshot(v1)
  expect(parseAnySnapshot(text).version).toBe(1)
  const store = newStore()
  const first = recordFromV1(v1)
  await store.save(first)
  const second = recordFromV1(v1)
  expect(second.projectId).not.toBe(first.projectId)
  const snap2 = await store.export(first.projectId, 'private-backup')
  const outcome = await store.import(
    { ...snap2, project: { ...snap2.project, projectId: second.projectId } },
  )
  expect(outcome.status).toBe('overlap') // same name, different UUID
})

test('sync write-through keeps UUID stable across edits', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  const first = await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"feature"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["feature"]')
  const second = await syncProjectToStore(storage, 'demo', 'blank', store)
  expect(second.projectId).toBe(first.projectId)
  expect(second.createdAt).toBe(first.createdAt)
  expect((await store.load(first.projectId))!.state['branch']).toBe('feature')
})

test('future snapshot version rejected visibly', () => {
  expect(() =>
    parseAnySnapshot(JSON.stringify({ app: 'bikinpakeai', schemaVersion: 3 })),
  ).toThrow(/Unsupported snapshot schema version 3/)
})

test('record validation rejects invalid state shapes', async () => {
  const store = newStore()
  const bad = {
    projectId: '123e4567-e89b-42d3-a456-426614174000',
    name: 'x', template: 'blank', schemaVersion: 2,
    createdAt: '', updatedAt: '',
    state: { branch: 42 }, globals: {},
  } as unknown as ProjectRecord
  await expect(store.save(bad)).rejects.toThrow(/invalid shape/)
})


test('cross-store: cache quota failure rolls IDB back (existing project, second step)', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  const changed = { ...snap, state: { ...snap.state, notes: [{ id: 'n2', text: 'x'.repeat(4000), time: 't' }] } }
  storage.quota = storage.bytes() + 10
  await expect(importV2CrossStore(storage, store, changed, 'replace')).rejects.toThrow(/rolled back/)
  // IDB prior restored, cache unchanged
  expect((await store.load(summary.projectId))!.state['notes']).toEqual([{ id: 'n1', text: 'note demo', time: '9:00 AM' }])
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('notes', 'demo')}`)!)).toEqual([{ id: 'n1', text: 'note demo', time: '9:00 AM' }])
  // retry after freeing space succeeds both stores
  storage.quota = Number.POSITIVE_INFINITY
  expect((await importV2CrossStore(storage, store, changed, 'replace')).status).toBe('imported')
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('notes', 'demo')}`)!)[0].id).toBe('n2')
})

test('cross-store: IDB quota failure leaves cache untouched; new project cache failure leaves no record', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const source = newStore()
  await migrateV1Projects(storage, source)
  const [summary] = await source.list()
  const snap = await source.export(summary.projectId, 'private-backup')
  const freshCache = new MemoryStorage()
  const tinyStore = newStore(64)
  await expect(importV2CrossStore(freshCache, tinyStore, snap)).rejects.toThrow(/quota/i)
  expect(freshCache.length).toBe(0)
  freshCache.quota = 10
  const roomy = newStore()
  await expect(importV2CrossStore(freshCache, roomy, snap)).rejects.toThrow(/rolled back/)
  expect(await roomy.list()).toEqual([])
  expect(freshCache.getItem('studio-v1:projects')).toBeNull()
})

test('cross-store v1: cache failure rolls IDB back', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const v1 = collectProjectSnapshot(storage, 'demo', 'blank')
  const big = { ...v1, state: { ...v1.state, [projectKey('notes', 'demo')]: [{ id: 'n2', text: 'y'.repeat(4000), time: 't' }] } }
  storage.quota = storage.bytes() + 10
  await expect(importV1CrossStore(storage, store, big)).rejects.toThrow(/rolled back/)
  const [summary] = await store.list()
  expect((await store.load(summary.projectId))!.state['notes']).toEqual([{ id: 'n1', text: 'note demo', time: '9:00 AM' }])
})

test('boot reconcile: IDB primary overwrites stale cache; quota failure reported + retry', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const record = (await store.load(summary.projectId))!
  record.state['branch'] = 'from-idb'
  record.state['branches'] = ['from-idb']
  record.updatedAt = new Date(Date.now() + 1000).toISOString()
  await store.save(record)
  storage.quota = storage.bytes() // any growth fails; branch value longer
  const failed = await reconcileStoreToCache(storage, store)
  expect(failed.failed.map((f) => f.name)).toEqual(['demo'])
  storage.quota = Number.POSITIVE_INFINITY
  const ok = await reconcileStoreToCache(storage, store)
  expect(ok.hydrated).toEqual(['demo'])
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('from-idb')
  const again = await reconcileStoreToCache(storage, store)
  expect(again.hydrated).toEqual([])
})

test.each(['matching-marker', 'no-marker', 'pending'] as const)('Astra A2: boot leaves schema 99 and newer cache bytes intact (%s)', async (mode) => {
  const storage = new MemoryStorage()
  const store = newStore()
  seedV1(storage, 'demo')
  const beforeRecord = await syncProjectToStore(storage, 'demo', 'blank', store)
  if (mode === 'no-marker') storage.removeItem(syncMarkerKey('demo'))
  if (mode === 'pending') markPendingSync(storage, 'demo')
  storage.setItem(`studio-v1:${projectKey('schema-version', 'demo')}`, '99')
  storage.setItem(`studio-v1:${projectKey('notes', 'demo')}`, '[{"id":"future","text":"newer schema","time":"now","newField":true}]')
  const before = storageDump(storage)
  const report = await reconcileStoreToCache(storage, store)
  expect(report.hydrated).toEqual([])
  expect(report.recovered).toEqual([])
  expect(report.failed).toEqual([{ name: 'demo', reason: expect.stringContaining('unsupported schema version 99') }])
  expect(storageDump(storage)).toEqual(before)
  expect(await store.load(beforeRecord.projectId)).toEqual(beforeRecord)
})

test.each([false, true])('Astra A3: automatic repair preserves another project’s newer globals, conflict=%s', async (conflict) => {
  const storage = new MemoryStorage()
  const store = newStore()
  seedV1(storage, 'A')
  const global = 'studio-v1:environment-vars'
  storage.setItem(global, '[{"key":"SITE","value":"old"}]')
  const a = await syncProjectToStore(storage, 'A', 'blank', store)
  seedV1(storage, 'B')
  const newer = ' [{"key":"SITE","value":"newer"}] '
  storage.setItem(global, newer)
  await syncProjectToStore(storage, 'B', 'blank', store)
  const branch = `studio-v1:${projectKey('branch', 'A')}`
  storage.setItem(branch, '"cache-edit"')
  if (conflict) {
    markPendingSync(storage, 'A')
    await store.save({ ...a, updatedAt: new Date(Date.now() + 5000).toISOString() })
  }
  const report = await reconcileStoreToCache(storage, store)
  expect(report.failed).toEqual([])
  expect(report.hydrated).toEqual(conflict ? [] : ['A'])
  expect(report.conflicts).toEqual(conflict ? ['A (pending edit)'] : [])
  expect(storage.getItem(branch)).toBe('"main"')
  expect(storage.getItem(global)).toBe(newer)
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [], hydrated: [], conflicts: [] })
  expect(storage.getItem(global)).toBe(newer)
  // Explicit restore may still intentionally replace included globals.
  await importV2CrossStore(storage, store, await store.export(a.projectId, 'private-backup'), 'replace')
  expect(storage.getItem(global)).toBe('[{"key":"SITE","value":"old"}]')
})

test('Astra B3: restore accepts newer evidence for the identical run and is then idempotent', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  const handoff = buildHandoff(approvedIntentInput)
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const set = (base: string, value: unknown) => storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
  set('tasks', [false])
  set('imported-result', null)
  set('handoff-run', { ...exportedRunRecordOf(handoff), exportGeneration: 1 })
  const before = await syncProjectToStore(storage, project, template, store)
  const backup = await store.export(before.projectId, 'private-backup')
  const result = { ...resultForHandoff(handoff), importedAt: handoff.exportedAt }
  backup.state['imported-result'] = result
  backup.state.tasks = [true]
  expect((await importV2CrossStore(storage, store, backup)).status).toBe('overlap')
  expect((await importV2CrossStore(storage, store, backup, 'replace')).status).toBe('imported')
  expect((await importV2CrossStore(storage, store, backup)).status).toBe('already-restored')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [] })
  const cache = recordFromV1(collectProjectSnapshot(storage, project, template), before.projectId)
  for (const state of [cache.state, (await store.load(before.projectId))!.state]) {
    expect(state['imported-result']).toEqual(result)
    expect(state.tasks).toEqual([true])
  }
})

test.each(['no-run', 'wrong-repo', 'older-run', 'successor'] as const)('Astra B4: first-export hold is restored independently of history (%s)', async (mode) => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'repo-target' })
  const hold = {
    attemptId: 'run-00000000-0000-4000-8000-000000000041',
    ctxId: handoff.ctxId, specDigest: handoff.run.specDigest, repositoryId: 'repo-target', exportGeneration: 2,
  }
  const established = await syncProjectToStore(storage, project, template, store)
  const backup = await store.export(established.projectId, 'private-backup')
  storage.setItem(`studio-v1:${projectKey('handoff-write-holds', project)}`, JSON.stringify([hold]))
  markPendingSync(storage, project)
  if (mode !== 'no-run') {
    const delivery = {
      ...exportedRunRecordOf(handoff),
      repositoryId: mode === 'wrong-repo' ? 'repo-other' : hold.repositoryId,
      exportGeneration: mode === 'older-run' ? 1 : 3,
      settlement: 'repo-write' as const,
    }
    const source = new MemoryStorage()
    setDeliveredHandoff(source, project, delivery, hold)
    backup.state['handoff-run'] = JSON.parse(source.getItem(`studio-v1:${projectKey('handoff-run', project)}`)!)
  }
  await importV2CrossStore(storage, store, backup, 'replace')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [] })
  const record = (await store.load(established.projectId))!
  const cache = recordFromV1(collectProjectSnapshot(storage, project, template), established.projectId)
  const expected = mode === 'successor' ? [] : [hold]
  expect(record.state['handoff-write-holds']).toEqual(expected)
  expect(cache.state['handoff-write-holds']).toEqual(expected)
  // Re-importing the pre-attempt backup after a qualifying export must
  // not bring back the hold, even if a historical copy contains it.
  if (mode === 'successor') {
    backup.state['handoff-write-holds'] = [hold]
    await importV2CrossStore(storage, store, backup, 'replace')
    expect((await store.load(established.projectId))?.state['handoff-write-holds']).toEqual([])
  }
})

test('Astra C1: restoring an old strict A backup keeps reconnected B protected after reopen', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const a = buildHandoff({ ...approvedIntentInput, repositoryId: 'repo' })
  const b = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
  const oldRun = { ...exportedRunRecordOf(a), exportGeneration: 1 }
  const newRun = { ...exportedRunRecordOf(b), exportGeneration: 2 }
  const resultB = { ...resultForHandoff(b), importedAt: b.exportedAt }
  const strictA = strictRecordFor(project, { ...resultForHandoff(a), importedAt: a.exportedAt })
  const strictB = nextStrictRecord({ project, strict: strictA, result: resultB, activeRun: newRun })
  const set = (base: string, value: unknown) => storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
  // Old backup already contains accepted B, but predates its reconnect.
  expect(strictRequired(strictA, project, resultB, newRun)).toBe(false)
  set('handoff-run', newRun)
  set('imported-result', resultB)
  set('evidence-strict', strictA)
  const record = await syncProjectToStore(storage, project, template, store)
  const old = await store.export(record.projectId, 'private-backup')
  set('evidence-strict', strictB)
  await syncProjectToStore(storage, project, template, store)
  await importV2CrossStore(storage, store, old, 'replace')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [] })
  const cache = recordFromV1(collectProjectSnapshot(storage, project, template), record.projectId)
  for (const state of [cache.state, (await store.load(record.projectId))!.state]) {
    const strict = state['evidence-strict'] as StrictEvidence
    expect(strict?.priorExecutionIds).toContain(strictA?.executionId)
    expect(strictRequired(strict, project, state['imported-result'] as ImportedResult, newRun)).toBe(true)
    expect(strictRequired(strict, project, { ...resultForHandoff(a), importedAt: a.exportedAt }, oldRun)).toBe(true)
  }
})

function setDeliveredHandoff(storage: MemoryStorage, project: string, delivery: ExportedRunRecord, hold: HandoffWriteHold) {
  storage.setItem(`studio-v1:${projectKey('handoff-run', project)}`, JSON.stringify(delivery))
  storage.setItem(`studio-v1:${projectKey('handoff-write-holds', project)}`, JSON.stringify([hold]))
  expect(persistExportSettlement({ project, confirmed: delivery, observed: [hold] }, storage)).toBe(true)
}

test.each(['download-repo-hold', 'repo-write', 'download-clipboard-hold', 'legacy'] as const)(
  'Astra C2: live and restored holds require confirmed transport (%s)', async (mode) => {
    const storage = new MemoryStorage()
    const store = newStore()
    const { project, template } = approvedIntentInput
    seedV1(storage, project)
    const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'repo-target' })
    const hold = {
      attemptId: 'run-00000000-0000-4000-8000-000000000041', ctxId: handoff.ctxId,
      specDigest: handoff.run.specDigest, repositoryId: mode === 'download-clipboard-hold' ? null : 'repo-target', exportGeneration: 2,
    }
    const run = { ...exportedRunRecordOf(handoff), exportGeneration: 3,
      ...(mode !== 'legacy' && { settlement: mode === 'repo-write' ? 'repo-write' as const : 'download' as const }) }
    const record = await syncProjectToStore(storage, project, template, store)
    const holdKey = `studio-v1:${projectKey('handoff-write-holds', project)}`
    const backup = await store.export(record.projectId, 'private-backup')
    const clears = mode === 'repo-write' || mode === 'download-clipboard-hold'
    expect(exportSettlesHold(run, hold)).toBe(clears)
    if (mode === 'download-clipboard-hold') {
      // Restore an old backup containing the now-settled clipboard hold.
      backup.state['handoff-write-holds'] = [hold]
      setDeliveredHandoff(storage, project, run, hold)
      await syncProjectToStore(storage, project, template, store)
    } else {
      const source = new MemoryStorage()
      setDeliveredHandoff(source, project, run, hold)
      backup.state['handoff-run'] = JSON.parse(source.getItem(`studio-v1:${projectKey('handoff-run', project)}`)!)
      storage.setItem(holdKey, JSON.stringify([hold]))
      await syncProjectToStore(storage, project, template, store)
    }
    await importV2CrossStore(storage, store, backup, 'replace')
    expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [] })
    expect(JSON.parse(storage.getItem(holdKey)!)).toEqual(clears ? [] : [hold])
    expect((await store.load(record.projectId))?.state['handoff-write-holds']).toEqual(clears ? [] : [hold])
  },
)

test.each([false, true])('Astra C3: empty cache prefers newer cleared globals and never writes old values back (legacy=%s)', async (legacy) => {
  const store = newStore()
  const olderCache = new MemoryStorage()
  const newerCache = new MemoryStorage()
  seedV1(olderCache, 'A')
  seedV1(newerCache, 'B')
  olderCache.setItem('studio-v1:environment-vars', '[{"key":"OLD","value":"stale"}]')
  newerCache.setItem('studio-v1:environment-vars', '[]')
  newerCache.setItem('studio-v1:tech-stack', '["Current stack"]')
  if (legacy) {
    const old = recordFromV1(collectProjectSnapshot(olderCache, 'A', 'blank'))
    const next = recordFromV1(collectProjectSnapshot(newerCache, 'B', 'blank'))
    await store.save({ ...old, updatedAt: '2026-01-01T00:00:00Z' })
    await store.save({ ...next, updatedAt: '2026-02-01T00:00:00Z' })
  } else {
    await syncProjectToStore(olderCache, 'A', 'blank', store)
    await syncProjectToStore(newerCache, 'B', 'blank', store)
    // A later project-only save using its previously stamped cache cannot
    // make its old global snapshot authoritative again.
    olderCache.setItem(`studio-v1:${projectKey('stage-v2', 'A')}`, '4')
    expect((await syncProjectToStore(olderCache, 'A', 'blank', store)).globals['environment-vars']).toEqual([])
  }
  const empty = new MemoryStorage()
  expect(await reconcileStoreToCache(empty, store)).toMatchObject({ hydrated: ['A', 'B'], failed: [] })
  expect(empty.getItem('studio-v1:environment-vars')).toBe('[]')
  expect(empty.getItem('studio-v1:tech-stack')).toBe('["Current stack"]')
  empty.setItem(`studio-v1:${projectKey('stage-v2', 'B')}`, '4')
  const saved = await syncProjectToStore(empty, 'B', 'blank', store)
  expect(saved.globals['environment-vars']).toEqual([])
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
  expect(reopened.getItem('studio-v1:environment-vars')).toBe('[]')
})

test('Astra C4: an unrelated supersession preserves a backup result whose own binding still wins', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const a = buildHandoff(approvedIntentInput)
  const b = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
  const c = buildHandoff({ ...approvedIntentInput, branch: 'other', runId: 'run-00000000-0000-4000-8000-000000000032' })
  const aRun = { ...exportedRunRecordOf(a), exportGeneration: 1 }
  const bRun = { ...exportedRunRecordOf(b), exportGeneration: 3 }
  const cRun = { ...exportedRunRecordOf(c), exportGeneration: 2 }
  const set = (base: string, value: unknown) => storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
  set('handoff-run', { ...bRun, priorSpecs: [cRun] })
  set('imported-result', { ...resultForHandoff(b), importedAt: b.exportedAt })
  const record = await syncProjectToStore(storage, project, template, store)
  const backup = await store.export(record.projectId, 'private-backup')
  const resultC = { ...resultForHandoff(c), importedAt: c.exportedAt }
  Object.assign(backup.state, { 'handoff-run': { ...aRun, priorSpecs: [cRun] }, 'imported-result': resultC, branch: 'other' })
  await importV2CrossStore(storage, store, backup, 'replace')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [] })
  const cache = recordFromV1(collectProjectSnapshot(storage, project, template), record.projectId)
  for (const state of [cache.state, (await store.load(record.projectId))!.state]) {
    const history = state['handoff-run'] as ExportedRunHistory
    expect(activeExportedRun(history, a.ctxId, a.run.specDigest)?.runId).toBe(b.run.runId)
    expect(currentResult(state['imported-result'] as ImportedResult, c.ctxId, history, c.run.specDigest)).toEqual(resultC)
  }
})

test('Astra C5: differently named UUID replacement is refused without writes or later migration resurrection', async () => {
  const storage = new MarkerFailStorage()
  const store = newStore()
  seedV1(storage, 'original')
  const prior = await syncProjectToStore(storage, 'original', 'blank', store)
  const backup = await store.export(prior.projectId, 'private-backup')
  backup.project.name = 'renamed'
  markPendingSync(storage, 'original')
  storage.setItem(`studio-v1:${projectKey('stage-v2', 'original')}`, '4')
  const before = storageDump(storage)
  const registry = await store.registry()
  for (const fail of [false, true]) {
    storage.failMarker = fail
    await expect(importV2CrossStore(storage, store, backup, 'replace')).rejects.toThrow(/differently named backup.*separate copy/)
    expect(storageDump(storage)).toEqual(before)
    expect(await store.registry()).toEqual(registry)
    expect(await store.load(prior.projectId)).toEqual(prior)
  }
  storage.failMarker = false
  expect((await migrateV1Projects(storage, store)).migrated).toEqual([])
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ failed: [], hydrated: [], recovered: ['original'] })
  expect(await store.list()).toEqual([expect.objectContaining({ name: 'original', projectId: prior.projectId })])
  expect((await store.load(prior.projectId))?.state['stage-v2']).toBe(4)
})

test.each([false, true])('Astra D1: an overlap only accepts a proven descendant (descendant=%s)', async (descendant) => {
  const destination = new MemoryStorage()
  const source = new MemoryStorage()
  const destinationStore = newStore()
  const sourceStore = newStore()
  const { project, template } = approvedIntentInput
  seedV1(destination, project)
  const set = (storage: MemoryStorage, base: string, value: unknown) =>
    storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
  const a = buildHandoff(approvedIntentInput)
  const b = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
  const c = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000032' })
  const a1 = { ...exportedRunRecordOf(a), exportGeneration: 1 }
  const result = (handoff: typeof a) => ({ ...resultForHandoff(handoff), importedAt: handoff.exportedAt })
  set(destination, 'handoff-run', a1)
  set(destination, 'imported-result', result(a))
  const initial = await syncProjectToStore(destination, project, template, destinationStore)
  const copy = () => destinationStore.export(initial.projectId, 'private-backup')
  if (!descendant) await importV2CrossStore(source, sourceStore, await copy())
  const b2 = recordExportedRun(a1, { ...exportedRunRecordOf(b), exportGeneration: 2 })
  set(destination, 'handoff-run', b2)
  set(destination, 'imported-result', result(b))
  set(destination, 'tasks', [true])
  await syncProjectToStore(destination, project, template, destinationStore)
  if (descendant) await importV2CrossStore(source, sourceStore, await copy())
  const remote = descendant ? c : a
  const previous = descendant ? b2 : a1
  if (descendant) {
    // B gets two more companion exports locally. C still descends from B.
    set(destination, 'handoff-run', recordExportedRun(b2, { ...exportedRunRecordOf(b), exportGeneration: 4 }))
    await syncProjectToStore(destination, project, template, destinationStore)
  } else {
    expect(currentResult(result(a), a.ctxId, b2, a.run.specDigest)).toBeNull()
  }
  set(source, 'handoff-run', recordExportedRun(previous, { ...exportedRunRecordOf(remote), exportGeneration: 3, settlement: 'download' }))
  set(source, 'imported-result', result(remote))
  set(source, 'tasks', [false])
  await syncProjectToStore(source, project, template, sourceStore)
  const backup = parseSnapshotV2(serializeSnapshotV2(await sourceStore.export(initial.projectId, 'private-backup')))
  await importV2CrossStore(destination, destinationStore, backup, 'replace')
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, destinationStore)).toMatchObject({ failed: [] })
  const expected = descendant ? remote : b
  for (const state of [(await destinationStore.load(initial.projectId))!.state,
    recordFromV1(collectProjectSnapshot(reopened, project, template), initial.projectId).state]) {
    const history = state['handoff-run'] as ExportedRunHistory
    expect(history.runId).toBe(expected.run.runId)
    expect(currentResult(state['imported-result'] as ImportedResult, expected.ctxId, history, expected.run.specDigest)).toEqual(result(expected))
    expect(currentResult(result(a), a.ctxId, history, a.run.specDigest)).toBeNull()
    expect(state.tasks).toEqual([!descendant])
  }
})

test('Astra D2: an earlier confirmed repo delivery cannot clear a legacy unnumbered hold', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'target' })
  const hold = { attemptId: 'run-00000000-0000-4000-8000-000000000041',
    ctxId: handoff.ctxId, specDigest: handoff.run.specDigest, repositoryId: 'target' }
  storage.setItem(`studio-v1:${projectKey('handoff-run', project)}`, JSON.stringify({
    ...exportedRunRecordOf(handoff), exportGeneration: 1, settlement: 'repo-write',
  }))
  const record = await syncProjectToStore(storage, project, template, store)
  const earlier = await store.export(record.projectId, 'private-backup')
  const key = `studio-v1:${projectKey('handoff-write-holds', project)}`
  storage.setItem(key, JSON.stringify([hold]))
  markPendingSync(storage, project)
  await importV2CrossStore(storage, store, earlier, 'replace')
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
  expect(JSON.parse(reopened.getItem(key)!)).toEqual([hold])
})

test.each([false, true])('Astra D3: explicit null cannot erase a pre-ID strict binding (legacy destination=%s)', async (legacyDestination) => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const handoff = buildHandoff(approvedIntentInput)
  const result = { ...resultForHandoff(handoff), importedAt: handoff.exportedAt }
  const run = exportedRunRecordOf(handoff)
  const legacy = { project, resultId: 'old-imported-execution' }
  const explicitNull = { project, resultId: 'unrelated-v1-result', executionId: null }
  expect(strictRequired(legacy, project, result, run)).toBe(true)
  expect(strictRequired(explicitNull, project, result, run)).toBe(false)
  const set = (base: string, value: unknown) => storage.setItem(`studio-v1:${projectKey(base, project)}`, JSON.stringify(value))
  set('handoff-run', run)
  set('imported-result', result)
  set('evidence-strict', legacyDestination ? legacy : explicitNull)
  const record = await syncProjectToStore(storage, project, template, store)
  const backup = await store.export(record.projectId, 'private-backup')
  backup.state['evidence-strict'] = legacyDestination ? explicitNull : legacy
  await importV2CrossStore(storage, store, parseSnapshotV2(serializeSnapshotV2(backup)), 'replace')
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
  const state = recordFromV1(collectProjectSnapshot(reopened, project, template), record.projectId).state
  const history = state['handoff-run'] as ExportedRunHistory
  const current = currentResult(state['imported-result'] as ImportedResult, handoff.ctxId, history, handoff.run.specDigest)
  expect(current).toEqual(result)
  expect(strictRequired(state['evidence-strict'] as StrictEvidence, project, current, history)).toBe(true)
})

test('Astra D4: pending agent and env equal to an old project copy are still new global edits', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  seedV1(storage, 'A')
  const agent = 'studio-v1:coding-agent'
  const env = 'studio-v1:environment-vars'
  storage.setItem(agent, '"Codex"')
  storage.setItem(env, '[]')
  await syncProjectToStore(storage, 'A', 'blank', store)
  seedV1(storage, 'B')
  storage.setItem(agent, '"Claude Code"')
  storage.setItem(env, '[{"key":"OLD","value":"stale"}]')
  await syncProjectToStore(storage, 'B', 'blank', store)
  const previous = (await store.registry()).globals!
  storage.setItem('studio-v1:active-project', '"A"')
  markPendingSync(storage, 'A')
  storage.setItem(agent, '"Codex"')
  storage.setItem(env, '[]')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ recovered: ['A'], failed: [] })
  expect(readPendingSync(storage, 'A')).toBeNull()
  expect((await store.registry()).globals).toMatchObject({
    'coding-agent': { revision: previous['coding-agent'].revision + 1, value: 'Codex' },
    'environment-vars': { revision: previous['environment-vars'].revision + 1, value: [] },
  })
  const empty = new MemoryStorage()
  expect(await reconcileStoreToCache(empty, store)).toMatchObject({ failed: [] })
  expect(empty.getItem(agent)).toBe('"Codex"')
  expect(empty.getItem(env)).toBe('[]')
})

test.each(['successor', 'exact'] as const)('Astra D5: a later download cannot resurrect a settled %s hold', async (mode) => {
  const storage = new MemoryStorage()
  const store = newStore()
  const { project, template } = approvedIntentInput
  seedV1(storage, project)
  const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'target' })
  const hold = { attemptId: 'run-00000000-0000-4000-8000-000000000041',
    ctxId: handoff.ctxId, specDigest: handoff.run.specDigest, repositoryId: 'target',
    exportGeneration: mode === 'exact' ? 3 : 2 }
  const unresolved = { ...hold, attemptId: 'run-00000000-0000-4000-8000-000000000042', repositoryId: 'other' }
  const holdsKey = `studio-v1:${projectKey('handoff-write-holds', project)}`
  const runKey = `studio-v1:${projectKey('handoff-run', project)}`
  const write = { ...exportedRunRecordOf(handoff), exportGeneration: 3, settlement: 'repo-write' as const }
  storage.setItem(holdsKey, JSON.stringify([hold, unresolved]))
  const record = await syncProjectToStore(storage, project, template, store)
  const historic = await store.export(record.projectId, 'private-backup')
  // Confirm the repo write through the same durable path used by AppShell.
  storage.setItem(runKey, JSON.stringify(write))
  expect(persistExportSettlement({ project, confirmed: write, observed: [hold, unresolved],
    attemptId: mode === 'exact' ? hold.attemptId : undefined }, storage)).toBe(true)
  expect(JSON.parse(storage.getItem(holdsKey)!)).toEqual([unresolved])
  const delivered = JSON.parse(storage.getItem(runKey)!) as ExportedRunHistory
  const companion = recordExportedRun(delivered, { ...write, exportGeneration: 4, settlement: 'download' })
  storage.setItem(runKey, JSON.stringify(companion))
  await syncProjectToStore(storage, project, template, store)
  const settled = parseSnapshotV2(serializeSnapshotV2(await store.export(record.projectId, 'private-backup')))
  // Exercise receipt union in both restore directions.
  await importV2CrossStore(storage, store, historic, 'replace')
  const otherCache = new MemoryStorage()
  const otherStore = newStore()
  await importV2CrossStore(otherCache, otherStore, historic)
  await importV2CrossStore(otherCache, otherStore, settled, 'replace')
  expect(JSON.parse(otherCache.getItem(holdsKey)!)).toEqual([unresolved])
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
  expect(JSON.parse(reopened.getItem(holdsKey)!)).toEqual([unresolved])
})

test('Astra D6: a private backup immediately after pending boot recovery includes recovered stack and env', async () => {
  const storage = new MemoryStorage()
  const store = newStore()
  seedV1(storage, 'demo')
  const stack = ['Vue + Vite']
  const env = [{ key: 'PROJECT_URL', value: 'https://example.test' }]
  storage.setItem('studio-v1:tech-stack', JSON.stringify(stack))
  storage.setItem('studio-v1:environment-vars', JSON.stringify(env))
  const record = await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.removeItem('studio-v1:tech-stack')
  storage.removeItem('studio-v1:environment-vars')
  markPendingSync(storage, 'demo')
  storage.setItem(`studio-v1:${projectKey('stage-v2', 'demo')}`, '4')
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ recovered: ['demo'], failed: [] })
  const snapshot = composeCoherentBackup(storage, 'demo', 'blank', [['stage-v2', 4, 0]], { 'tech-stack': ['React + Vite'] })
  const backup = await store.exportRecord(recordFromV1(snapshot, record.projectId), 'private-backup')
  expect(backup.state['stage-v2']).toBe(4)
  expect(backup.globals).toMatchObject({ 'tech-stack': stack, 'environment-vars': env })
})

test.each([false, true])('Astra E1: independent counters cannot clear a destination hold (receipt=%s)', async (receipt) => {
  const local = new MemoryStorage()
  const remote = new MemoryStorage()
  const store = newStore()
  const other = newStore()
  const { project, template } = approvedIntentInput
  seedV1(local, project)
  const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'target' })
  const run = { ...exportedRunRecordOf(handoff), exportGeneration: 3, settlement: 'repo-write' as const }
  const hold = { attemptId: 'run-00000000-0000-4000-8000-000000000041',
    ctxId: run.ctxId, specDigest: run.specDigest, repositoryId: 'target', exportGeneration: 2 }
  const runKey = `studio-v1:${projectKey('handoff-run', project)}`
  const holdsKey = `studio-v1:${projectKey('handoff-write-holds', project)}`
  const row = await syncProjectToStore(local, project, template, store)
  // The receipt case starts with the same hold on both sides. In the
  // other case the independent backup predates the destination hold.
  if (receipt) {
    local.setItem(holdsKey, JSON.stringify([hold]))
    await syncProjectToStore(local, project, template, store)
  }
  await importV2CrossStore(remote, other, await store.export(row.projectId, 'private-backup'))
  if (receipt) setDeliveredHandoff(remote, project, run, hold)
  else remote.setItem(runKey, JSON.stringify(run))
  await syncProjectToStore(remote, project, template, other)
  const backup = await other.export(row.projectId, 'private-backup')
  if (!receipt) {
    markPendingSync(local, project)
    local.setItem(holdsKey, JSON.stringify([hold]))
  }
  await importV2CrossStore(local, store, backup, 'replace')
  const reopened = new MemoryStorage()
  expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
  const holds = JSON.parse(reopened.getItem(holdsKey)!) as HandoffWriteHold[]
  expect(holds).toEqual(receipt ? [] : [hold])
  expect(hasHandoffWriteHold(holds, run.ctxId, run.specDigest)).toBe(!receipt)
})

test.each(['demo', 'other-tab'] as const)('Astra E2: a clear during pending recovery wins even when it matches the old saved bytes (%s)', async (owner) => {
  const storage = new MemoryStorage()
  const backend = new AfterCommitBackend()
  const store = new ProjectStoreImpl(backend)
  seedV1(storage, 'demo')
  const env = 'studio-v1:environment-vars'
  storage.setItem(env, '[]')
  await syncProjectToStore(storage, 'demo', 'blank', store)
  if (owner !== 'demo') {
    seedV1(storage, owner)
    storage.setItem(env, '[]')
    await syncProjectToStore(storage, owner, 'blank', store)
  }
  // Simulate a pending add based on an older cached revision (stamp
  // still describes []). The clearing tab journals before writing.
  markPendingSync(storage, 'demo')
  storage.setItem(env, '[{"key":"SITE","value":"in-flight"}]')
  backend.afterCommit = () => {
    markPendingSync(storage, owner, owner === 'demo' ? undefined : 'environment-vars')
    storage.setItem(env, '[]')
  }
  const first = await reconcileStoreToCache(storage, store)
  expect(first.failed).toEqual([])
  expect(storage.getItem(env)).toBe('[]')
  if (owner === 'demo') expect(readPendingSync(storage, owner)).not.toBeNull()
  else expect(first.recovered).toContain(owner)
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ recovered: owner === 'demo' ? ['demo'] : [], failed: [] })
  expect(readPendingSync(storage, owner)).toBeNull()
  expect(storage.getItem(env)).toBe('[]')
  const empty = new MemoryStorage()
  expect(await reconcileStoreToCache(empty, store)).toMatchObject({ failed: [] })
  expect(empty.getItem(env)).toBe('[]')
})

test.each([false, true])('Astra E3: a conflict copy preserves project edits and commits pending global clears (intervening edit=%s)', async (intervening) => {
  const storage = new MemoryStorage()
  const backend = new AfterCommitBackend()
  const store = new ProjectStoreImpl(backend)
  seedV1(storage, 'demo')
  const env = 'studio-v1:environment-vars'
  const branchKey = projectKey('branch', 'demo')
  const branch = `studio-v1:${branchKey}`
  const record = await syncProjectToStore(storage, 'demo', 'blank', store)
  markPendingSync(storage, 'demo', branchKey)
  storage.setItem(branch, '"pending-branch"')
  markPendingSync(storage, 'demo', 'environment-vars')
  storage.setItem(env, intervening ? '[{"key":"SITE","value":"in-flight"}]' : '[]')
  await store.save({ ...record, state: { ...record.state, branch: 'newer-idb' } })
  if (intervening) {
    backend.afterCommit = () => {
      markPendingSync(storage, 'demo', 'environment-vars')
      storage.setItem(env, '[]')
      markPendingSync(storage, 'demo', branchKey)
      storage.setItem(branch, '"latest-branch"')
    }
    const first = await reconcileStoreToCache(storage, store)
    expect(first.conflicts).toEqual([])
    expect(first.failed.map(({ name }) => name)).toEqual(['demo'])
    expect(storage.getItem(env)).toBe('[]')
    expect(readPendingSync(storage, 'demo')).not.toBeNull()
  }
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ conflicts: ['demo (pending edit)'], failed: [] })
  expect(readPendingSync(storage, 'demo')).toBeNull()
  expect(await store.list()).toHaveLength(2)
  const empty = new MemoryStorage()
  expect(await reconcileStoreToCache(empty, store)).toMatchObject({ failed: [] })
  expect(empty.getItem(branch)).toBe('"newer-idb"')
  expect(empty.getItem(`studio-v1:${projectKey('branch', 'demo (pending edit)')}`)).toBe(intervening ? '"latest-branch"' : '"pending-branch"')
  expect(empty.getItem(env)).toBe('[]')
})

test('Astra F1: debounce after an interrupted conflict copy preserves the authoritative row and the latest edit', async () => {
  const storage = new MemoryStorage()
  const backend = new AfterCommitBackend()
  const store = new ProjectStoreImpl(backend)
  seedV1(storage, 'demo')
  const key = projectKey('stage-v2', 'demo')
  const stage = `studio-v1:${key}`
  const base = await syncProjectToStore(storage, 'demo', 'blank', store)
  markPendingSync(storage, 'demo', key)
  storage.setItem(stage, '4')
  await store.save({ ...base, state: { ...base.state, 'stage-v2': 2 } })
  backend.afterCommit = () => {
    markPendingSync(storage, 'demo', key)
    storage.setItem(stage, '5')
  }
  const boot = await reconcileStoreToCache(storage, store)
  expect(boot.conflicts).toEqual([])
  expect(boot.failed.map(({ name }) => name)).toEqual(['demo'])
  const firstCopy = (await store.list()).find(({ name }) => name === 'demo (pending edit)')!
  expect((await store.load(firstCopy.projectId))?.state['stage-v2']).toBe(4)

  await syncPendingProjectToStore(storage, 'demo', store)
  expect((await store.load(base.projectId))?.state['stage-v2']).toBe(2)
  expect((await store.load(firstCopy.projectId))?.state['stage-v2']).toBe(5)
  expect(await store.list()).toHaveLength(2)
  expect(readPendingSync(storage, 'demo')).toBeNull()
  expect(storage.getItem(stage)).toBe('2')
  expect(storage.getItem(`studio-v1:${projectKey('stage-v2', firstCopy.name)}`)).toBe('5')
})

test('Astra G1: stored append after live conflict recovery keeps the owner and pending clone through the second debounce and reopen', async () => {
  const storage = new MemoryStorage()
  const backend = new AfterCommitBackend()
  const store = new ProjectStoreImpl(backend)
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  clearStoredSessionState()
  setStoredWriteListener((key, phase) => {
    const name = storedWriteProject(key, storage)
    if (phase === 'intent' && name) markPendingSync(storage, name, key)
  })
  try {
    const project = 'demo'
    seedV1(storage, project)
    const noteKey = projectKey('notes', project)
    const branchKey = projectKey('branch', project)
    const note = (id: string): Note => ({ id, text: id, time: '9:00 AM' })
    const append = (id: string) => updateStoredValue<Note[]>(noteKey, [], (old) => [...old, note(id)])
    storage.setItem(`${STORAGE_PREFIX}${noteKey}`, JSON.stringify([note('base')]))
    const base = await syncProjectToStore(storage, project, 'blank', store)
    expect(readStoredValue(branchKey, 'main')).toBe('main')
    expect(readStoredValue('environment-vars', [])).toEqual(base.globals['environment-vars'])
    expect(readStoredValue('projects', [])).toEqual([project])
    const guardedBranch = createStoredSetter(branchKey, { current: 'main' }, () => {}, () => storage)
    append('pending')
    const env = [{ key: 'SITE', value: 'owner' }]
    await store.save({ ...base, state: { ...base.state, notes: [note('base'), note('owner')], branch: 'owner' }, globals: { ...base.globals, 'environment-vars': env } }, { 'environment-vars': env })
    backend.afterCommit = () => { append('intervening') }
    await expect(syncPendingProjectToStore(storage, project, store)).rejects.toThrow('Pending edits changed')
    const clone = await syncPendingProjectToStore(storage, project, store)
    expect(clone?.name).toBe('demo (pending edit)')

    expect(append('next')).toBe(true)
    const saved = await syncPendingProjectToStore(storage, project, store)
    expect(saved?.state.notes).toEqual(['base', 'owner', 'next'].map(note))
    expect(guardedBranch('stale-branch')).toBe(false)
    expect(readPendingSync(storage, project)).toBeNull()
    expect(readStoredValue(branchKey, 'main')).toBe('owner')
    expect(readStoredValue('projects', [])).toEqual([project, clone!.name])
    expect(updateStoredValue('environment-vars', [] as typeof env, (old) => [...old, { key: 'NEXT', value: 'next' }])).toBe(true)
    await syncPendingProjectToStore(storage, project, store)
    expect(readPendingSync(storage, project)).toBeNull()

    const reopened = new MemoryStorage()
    expect(await reconcileStoreToCache(reopened, store)).toMatchObject({ failed: [] })
    const readNotes = (name: string) => JSON.parse(reopened.getItem(`${STORAGE_PREFIX}${projectKey('notes', name)}`)!)
    expect(readNotes(project)).toEqual(['base', 'owner', 'next'].map(note))
    expect(readNotes(clone!.name)).toEqual(['base', 'pending', 'intervening'].map(note))
    expect(JSON.parse(reopened.getItem(`${STORAGE_PREFIX}environment-vars`)!)).toEqual([...env, { key: 'NEXT', value: 'next' }])
    expect(await store.list()).toHaveLength(2)
  } finally {
    setStoredWriteListener(null)
    clearStoredSessionState()
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('Astra F2: a stage edit during recovery cannot suppress missing globals in the next private backup', async () => {
  const storage = new MemoryStorage()
  const backend = new AfterCommitBackend()
  const store = new ProjectStoreImpl(backend)
  seedV1(storage, 'demo')
  const env = [{ key: 'SITE', value: 'https://example.test' }]
  storage.setItem('studio-v1:environment-vars', JSON.stringify(env))
  const base = await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.removeItem('studio-v1:environment-vars')
  const key = projectKey('stage-v2', 'demo')
  const edit = (value: number) => {
    markPendingSync(storage, 'demo', key)
    storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
  }
  edit(4)
  backend.afterCommit = () => edit(5)
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ recovered: ['demo'], failed: [] })
  expect(readPendingSync(storage, 'demo')).not.toBeNull()
  await syncPendingProjectToStore(storage, 'demo', store)
  expect(readPendingSync(storage, 'demo')).toBeNull()
  const snapshot = composeCoherentBackup(storage, 'demo', 'blank', [['stage-v2', 5, 0]], {})
  const backup = await store.exportRecord(recordFromV1(snapshot, base.projectId), 'private-backup')
  expect(backup.state['stage-v2']).toBe(5)
  expect((await store.registry()).globals?.['environment-vars'].value).toEqual(env)
  expect(backup.globals?.['environment-vars']).toEqual(env)
})

test.each([true, false])('Astra E4: only an identical newer binding lets the confirmed retry clear older holds (%s)', (same) => {
  const storage = new MemoryStorage()
  const { project } = approvedIntentInput
  const run = exportedRunRecordOf(buildHandoff({ ...approvedIntentInput, repositoryId: 'target' }))
  const older = { attemptId: 'run-00000000-0000-4000-8000-000000000041',
    ctxId: run.ctxId, specDigest: run.specDigest, repositoryId: 'target', exportGeneration: 1 }
  const retry = { ...older, attemptId: 'run-00000000-0000-4000-8000-000000000042', exportGeneration: 2 }
  const unrelated = { ...older, attemptId: 'run-00000000-0000-4000-8000-000000000043', repositoryId: 'other' }
  const unobserved = { ...older, attemptId: 'run-00000000-0000-4000-8000-000000000044' }
  const runKey = `studio-v1:${projectKey('handoff-run', project)}`
  const holdsKey = `studio-v1:${projectKey('handoff-write-holds', project)}`
  storage.setItem(holdsKey, JSON.stringify([older, retry, unrelated, unobserved]))
  const active = same ? run : { ...run, runId: 'run-00000000-0000-4000-8000-000000000031' }
  const history = recordExportedRun(run, { ...active, exportGeneration: 3, settlement: 'download' })
  storage.setItem(runKey, JSON.stringify(history))
  const position = exportGenerationPosition(history, run, 2)
  expect(position).toBe('superseded')
  expect(persistExportSettlement({ project, confirmed: { ...run, exportGeneration: 2, settlement: 'repo-write' },
    observed: [older, retry, unrelated], attemptId: retry.attemptId, superseded: position === 'superseded' }, storage)).toBe(true)
  expect(JSON.parse(storage.getItem(holdsKey)!)).toEqual(same ? [unrelated, unobserved] : [older, unrelated, unobserved])
  expect(JSON.parse(storage.getItem(runKey)!)).toMatchObject({
    runId: active.runId, exportGeneration: 3, settlement: 'download',
    settledHolds: (same ? [older, retry] : [retry]).map((hold) => ({ ...hold, deliveryGeneration: 2, transport: 'repo-write' })),
  })
})

test('already-restored requires template + globals identical too', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  const diffTemplate = { ...snap, project: { ...snap.project, template: 'clinic' as const } }
  expect((await store.import(diffTemplate)).status).toBe('overlap')
  const diffGlobals = { ...snap, globals: { ...snap.globals, 'coding-agent': 'Other' } }
  expect((await store.import(diffGlobals)).status).toBe('overlap')
})

test('keep-both clone remaps evidence strict/pin identity to new name', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  const changed = { ...snap, state: { ...snap.state, branch: 'other', branches: ['other'] } }
  const outcome = await importV2CrossStore(storage, store, changed, 'keep-both')
  expect(outcome.status).toBe('imported')
  if (outcome.status !== 'imported') return
  const clone = (await store.load(outcome.projectId))!
  expect(clone.name).toBe('demo (2)')
  expect(clone.state['evidence-strict']).toEqual({ project: 'demo (2)', resultId: 'run-abc' })
  expect((clone.state['evidence-pin'] as { project: string }).project).toBe('demo (2)')
  // cache materialized under new name with remapped strict (gate survives reload)
  const cached = JSON.parse(storage.getItem(`studio-v1:${projectKey('evidence-strict', 'demo (2)')}`)!)
  expect(cached).toEqual({ project: 'demo (2)', resultId: 'run-abc' })
})

// --- Dot re-review c589434: marker-only fault, rollback failure, pending edits ---

function storageDump(storage: MemoryStorage): Record<string, string> {
  const dump: Record<string, string> = {}
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!
    dump[key] = storage.getItem(key)!
  }
  return dump
}

class MarkerFailStorage extends MemoryStorage {
  failMarker = false
  onMarkerFail: (() => void) | null = null
  override setItem(key: string, value: string) {
    if (this.failMarker && key.includes('store-sync:')) {
      this.onMarkerFail?.()
      throw new Error('QuotaExceededError (marker only)')
    }
    super.setItem(key, value)
  }
}

test('R15 F3: silent cache write mismatch rolls back V1 and refuses V2 already-restored without changing IDB', async () => {
  const branchKey = `studio-v1:${projectKey('branch', 'demo')}`
  class DroppedWriteStorage extends MarkerFailStorage {
    dropBranch: string | null = null
    override setItem(key: string, value: string) {
      if (key === branchKey && value === this.dropBranch) return
      super.setItem(key, value)
    }
  }
  const storage = new DroppedWriteStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  const prior = await syncProjectToStore(storage, 'demo', 'blank', store)
  const v1 = recordToV1Snapshot(prior)
  v1.state[projectKey('branch', 'demo')] = 'backup'
  storage.dropBranch = '"backup"'
  const before = storageDump(storage)
  const registryBefore = await store.registry()
  await expect(importV1CrossStore(storage, store, v1)).rejects.toThrow(/read-back.*rolled back and verified/)
  expect(storageDump(storage)).toEqual(before)
  expect(await store.load(prior.projectId)).toEqual(prior)
  expect(await store.registry()).toEqual(registryBefore)

  const stale = new DroppedWriteStorage()
  stale.dropBranch = '"main"'
  const staleBefore = storageDump(stale)
  const snapshot = await store.export(prior.projectId, 'private-backup')
  expect((await store.import(snapshot)).status).toBe('already-restored')
  await expect(importV2CrossStore(stale, store, snapshot)).rejects.toThrow(/read-back/)
  expect(storageDump(stale)).toEqual(staleBefore)
  expect(await store.load(prior.projectId)).toEqual(prior)
})

test('marker-only failure: cache restored exactly, IDB rollback verified (v2 replace + v1 + new)', async () => {
  const storage = new MarkerFailStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store) // prior marker exists
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  const changed = { ...snap, state: { ...snap.state, branch: 'other', branches: ['other'] } }
  const cacheBefore = storageDump(storage)
  storage.failMarker = true
  await expect(importV2CrossStore(storage, store, changed, 'replace'))
    .rejects.toThrow(/rolled back and verified/)
  expect(storageDump(storage)).toEqual(cacheBefore) // new cache content NOT left behind
  expect((await store.load(summary.projectId))!.state['branch']).toBe('main')
  // v1 import, same fault
  const v1 = collectProjectSnapshot(storage, 'demo', 'blank')
  const v1Changed = { ...v1, state: { ...v1.state, [projectKey('branch', 'demo')]: 'v1-other', [projectKey('branches', 'demo')]: ['v1-other'] } }
  await expect(importV1CrossStore(storage, store, v1Changed))
    .rejects.toThrow(/rolled back and verified/)
  expect(storageDump(storage)).toEqual(cacheBefore)
  expect((await store.load(summary.projectId))!.state['branch']).toBe('main')
  // new project into empty cache
  const fresh = new MarkerFailStorage()
  fresh.failMarker = true
  const roomy = newStore()
  await expect(importV2CrossStore(fresh, roomy, snap)).rejects.toThrow(/rolled back and verified/)
  expect(fresh.length).toBe(0)
  expect(await roomy.list()).toEqual([])
})

test('IDB rollback failure is reported as partial commit, then boot reconcile recovers from IDB', async () => {
  const storage = new MarkerFailStorage()
  seedV1(storage, 'demo')
  const backend = new MemoryBackend()
  let failWrites = false
  const flaky = {
    get: (s: never, k: string) => backend.get(s, k),
    all: (s: never) => backend.all(s),
    putMany: async (...args: Parameters<MemoryBackend['putMany']>) => { if (failWrites) throw new Error('IDB write failed'); return backend.putMany(...args) },
    deleteMany: async (e: never[]) => { if (failWrites) throw new Error('IDB delete failed'); return backend.deleteMany(e) },
  }
  const store = new ProjectStoreImpl(flaky as never)
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  const changed = { ...snap, state: { ...snap.state, branch: 'other', branches: ['other'] } }
  const cacheBefore = storageDump(storage)
  storage.failMarker = true
  storage.onMarkerFail = () => { failWrites = true } // rollback writes will fail
  await expect(importV2CrossStore(storage, store, changed, 'replace'))
    .rejects.toThrow(/partially committed.*could NOT be rolled back.*IndexedDB is authoritative/s)
  expect(storageDump(storage)).toEqual(cacheBefore) // cache pre-import
  expect((await store.load(summary.projectId))!.state['branch']).toBe('other') // IDB holds import
  // recovery: next boot reconciles cache from authoritative IDB
  storage.failMarker = false
  failWrites = false
  const report = await reconcileStoreToCache(storage, store)
  expect(report.hydrated).toEqual(['demo'])
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('other')
})

test('Astra B1: partial private import backfills missing globals and retains them after next edit and reopen', async () => {
  const storage = new MarkerFailStorage()
  const backend = new MemoryBackend()
  let failWrites = false
  const store = new ProjectStoreImpl({
    get: backend.get.bind(backend),
    all: backend.all.bind(backend),
    putMany: (...args) => backend.putMany(...args),
    deleteMany: (entries) => failWrites ? Promise.reject(new Error('IDB rollback failed')) : backend.deleteMany(entries),
  })
  const source = new MemoryStorage()
  seedV1(source, 'demo')
  source.setItem('studio-v1:tech-stack', '["Custom stack"]')
  const record = recordFromV1(collectProjectSnapshot(source, 'demo', 'blank'))
  const snapshot = await store.exportRecord(record, 'private-backup')
  storage.failMarker = true
  storage.onMarkerFail = () => { failWrites = true }
  await expect(importV2CrossStore(storage, store, snapshot)).rejects.toThrow(/partially committed/)
  expect(storage.length).toBe(0)
  expect((await store.load(record.projectId))?.globals).toEqual(record.globals)
  storage.failMarker = false
  failWrites = false
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ hydrated: ['demo'], failed: [] })
  for (const [key, value] of Object.entries(record.globals))
    expect(JSON.parse(storage.getItem(`studio-v1:${key}`)!)).toEqual(value)
  // A cache entry missing again before the next save is not deletion.
  storage.removeItem('studio-v1:tech-stack')
  markPendingSync(storage, 'demo')
  storage.setItem(`studio-v1:${projectKey('stage-v2', 'demo')}`, '4')
  const synced = await syncProjectToStore(storage, 'demo', 'blank', store)
  expect(synced.globals).toEqual(record.globals)
  expect(JSON.parse(storage.getItem('studio-v1:tech-stack')!)).toEqual(['Custom stack'])
  expect(await reconcileStoreToCache(storage, store)).toMatchObject({ hydrated: [], failed: [] })
  expect((await store.load(record.projectId))?.globals).toEqual(record.globals)
  expect((await store.load(record.projectId))?.state['stage-v2']).toBe(4)
})

test('pending edit inside debounce: reload commits cache -> IDB, hydration does not overwrite', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  // edit + synchronous pending intent, then "reload" before debounce fires
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"pending-edit"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["pending-edit"]')
  markPendingSync(storage, 'demo')
  storage.removeItem(syncMarkerKey('demo')) // even with sync marker lost
  const report = await reconcileStoreToCache(storage, store)
  expect(report.recovered).toEqual(['demo'])
  expect(report.hydrated).toEqual([])
  const [summary] = await store.list()
  expect((await store.load(summary.projectId))!.state['branch']).toBe('pending-edit')
  expect(readPendingSync(storage, 'demo')).toBeNull()
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('pending-edit')
})

test('pending edit commit failure keeps cache + intent; next boot recovers', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const backend = new MemoryBackend()
  let failWrites = false
  const flaky = {
    get: (s: never, k: string) => backend.get(s, k),
    all: (s: never) => backend.all(s),
    putMany: async (...args: Parameters<MemoryBackend['putMany']>) => { if (failWrites) throw new Error('IDB quota'); return backend.putMany(...args) },
    deleteMany: (e: never[]) => backend.deleteMany(e),
  }
  const store = new ProjectStoreImpl(flaky as never)
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"kept"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["kept"]')
  markPendingSync(storage, 'demo')
  failWrites = true
  const failed = await reconcileStoreToCache(storage, store)
  expect(failed.recovered).toEqual([])
  expect(failed.failed.map((f) => f.name)).toEqual(['demo'])
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('kept')
  expect(readPendingSync(storage, 'demo')).not.toBeNull()
  const [summary] = await store.list()
  expect((await store.load(summary.projectId))!.state['branch']).toBe('main')
  failWrites = false
  const ok = await reconcileStoreToCache(storage, store)
  expect(ok.recovered).toEqual(['demo'])
  expect((await store.load(summary.projectId))!.state['branch']).toBe('kept')
  expect(readPendingSync(storage, 'demo')).toBeNull()
})

test('sync marker write failure keeps pending intent; boot recovers instead of hydrating', async () => {
  const storage = new MarkerFailStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"markerless"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["markerless"]')
  markPendingSync(storage, 'demo')
  storage.failMarker = true
  await expect(syncProjectToStore(storage, 'demo', 'blank', store)).rejects.toThrow(/marker only/)
  expect(readPendingSync(storage, 'demo')).not.toBeNull()
  storage.failMarker = false
  const report = await reconcileStoreToCache(storage, store)
  expect(report.recovered).toEqual(['demo'])
  const [summary] = await store.list()
  expect((await store.load(summary.projectId))!.state['branch']).toBe('markerless')
  expect(readPendingSync(storage, 'demo')).toBeNull()
})

test('old pending intent + partial import: boot keeps both versions, IDB import not overwritten', async () => {
  const storage = new MarkerFailStorage()
  seedV1(storage, 'demo')
  const backend = new class extends MemoryBackend {
    onCommit: (() => void) | undefined
    override async putMany(...args: Parameters<MemoryBackend['putMany']>) {
      await super.putMany(...args)
      const hook = this.onCommit
      this.onCommit = undefined
      hook?.()
    }
  }()
  let failWrites = false
  const flaky = {
    get: (s: never, k: string) => backend.get(s, k),
    all: (s: never) => backend.all(s),
    putMany: async (...args: Parameters<MemoryBackend['putMany']>) => { if (failWrites) throw new Error('IDB write failed'); return backend.putMany(...args) },
    deleteMany: async (e: never[]) => { if (failWrites) throw new Error('IDB delete failed'); return backend.deleteMany(e) },
  }
  const store = new ProjectStoreImpl(flaky as never)
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  const [summary] = await store.list()
  const snap = await store.export(summary.projectId, 'private-backup')
  // A pending edit races the restore after preflight. Capture it against
  // the old marker while the IDB commit lands, then fail the IDB rollback.
  backend.onCommit = () => {
    storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"pending-edit"')
    storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["pending-edit"]')
    markPendingSync(storage, 'demo')
    failWrites = true
  }
  const changed = { ...snap, state: { ...snap.state, branch: 'imported', branches: ['imported'] } }
  await expect(importV2CrossStore(storage, store, changed, 'replace'))
    .rejects.toThrow(/partially committed/)
  expect((await store.load(summary.projectId))!.state['branch']).toBe('imported')
  expect(readPendingSync(storage, 'demo')).not.toBeNull()
  // boot: stale intent must NOT overwrite the imported record
  storage.failMarker = false
  failWrites = false
  const report = await reconcileStoreToCache(storage, store)
  expect(report.failed).toEqual([])
  expect(report.conflicts).toEqual(['demo (pending edit)'])
  expect(report.recovered).toEqual([])
  expect((await store.load(summary.projectId))!.state['branch']).toBe('imported')
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('imported')
  const clone = (await store.list()).find((p) => p.name === 'demo (pending edit)')!
  expect((await store.load(clone.projectId))!.state['branch']).toBe('pending-edit')
  // clone materialized in the SAME boot: project list + cache entry
  // visible to AppShell immediately, active stays on the original
  expect(JSON.parse(storage.getItem('studio-v1:projects')!)).toContain('demo (pending edit)')
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo (pending edit)')}`)!)).toBe('pending-edit')
  expect(JSON.parse(storage.getItem('studio-v1:active-project')!)).toBe('demo')
  expect(readPendingSync(storage, 'demo')).toBeNull()
  // retry boot: no duplicate clone
  const again = await reconcileStoreToCache(storage, store)
  expect(again.conflicts).toEqual([])
  expect(await store.list()).toHaveLength(2)
})

test('intent appearing during in-flight save is kept and rebased, then recovered (incl. revision=null start)', async () => {
  for (const withPriorIntent of [true, false]) {
    const storage = new MemoryStorage()
    seedV1(storage, 'demo')
    const backend = new MemoryBackend()
    let hook: (() => void) | null = null
    const hooked = {
      get: (s: never, k: string) => backend.get(s, k),
      all: (s: never) => backend.all(s),
      putMany: async (...args: Parameters<MemoryBackend['putMany']>) => { const r = await backend.putMany(...args); hook?.(); hook = null; return r },
      deleteMany: (e: never[]) => backend.deleteMany(e),
    }
    const store = new ProjectStoreImpl(hooked as never)
    await migrateV1Projects(storage, store)
    await syncProjectToStore(storage, 'demo', 'blank', store)
    if (withPriorIntent) {
      storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"edit-1"')
      storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["edit-1"]')
      markPendingSync(storage, 'demo')
    }
    hook = () => {
      // newer edit lands while the save is in flight
      storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"edit-2"')
      storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["edit-2"]')
      markPendingSync(storage, 'demo')
    }
    await syncProjectToStore(storage, 'demo', 'blank', store)
    const pending = readPendingSync(storage, 'demo')
    expect(pending).not.toBeNull() // never deleted by the finishing sync
    const report = await reconcileStoreToCache(storage, store)
    expect(report.conflicts).toEqual([])
    expect(report.recovered).toEqual(['demo'])
    const [summary] = await store.list()
    expect((await store.load(summary.projectId))!.state['branch']).toBe('edit-2')
    expect(readPendingSync(storage, 'demo')).toBeNull()
  }
})

test('pending-key-only fault: journal failure aborts cache write; order is intent before edit', async () => {
  const { createStoredSetter, setStoredWriteListener } = await import('../src/model')
  const key = projectKey('branch', 'demo')
  // success order
  const order: string[] = []
  const okStorage = new MemoryStorage()
  seedV1(okStorage, 'demo')
  const recording = {
    getItem: (k: string) => okStorage.getItem(k),
    setItem: (k: string, v: string) => { order.push(k); okStorage.setItem(k, v) },
    removeItem: (k: string) => okStorage.removeItem(k),
    key: (i: number) => okStorage.key(i),
    get length() { return okStorage.length },
  }
  setStoredWriteListener((k, phase) => {
    if (phase === 'intent') markPendingSync(recording, 'demo')
  })
  try {
    const latest = { current: 'main' }
    const setValue = createStoredSetter<string>(key, latest, () => {}, () => recording)
    setValue('journaled')
    expect(order[0]).toContain('store-pending:')
    expect(order[1]).toContain(':branch')
    expect(JSON.parse(okStorage.getItem(`studio-v1:${key}`)!)).toBe('journaled')

    // pending-key-only fault: cache must stay at prior value
    class PendingFailStorage extends MemoryStorage {
      override setItem(k: string, v: string) {
        if (k.includes('store-pending:')) throw new Error('QuotaExceededError (pending only)')
        super.setItem(k, v)
      }
    }
    const fault = new PendingFailStorage()
    seedV1(fault, 'demo')
    let notice = false
    setStoredWriteListener((k, phase) => {
      if (phase !== 'intent') return
      try { markPendingSync(fault, 'demo') } catch (e) { notice = true; throw e }
    })
    const latest2 = { current: 'main' }
    const setValue2 = createStoredSetter<string>(key, latest2, () => {}, () => fault)
    setValue2('unjournaled')
    expect(notice).toBe(true)
    expect(latest2.current).toBe('unjournaled') // session advances
    expect(JSON.parse(fault.getItem(`studio-v1:${key}`)!)).toBe('main') // cache untouched

    // persist failure after intent: listener is told, intent kept
    class BranchFailStorage extends MemoryStorage {
      failBranch = false
      override setItem(k: string, v: string) {
        if (this.failBranch && k.endsWith(':branch')) throw new Error('QuotaExceededError (branch only)')
        super.setItem(k, v)
      }
    }
    const branchFault = new BranchFailStorage()
    seedV1(branchFault, 'demo')
    branchFault.failBranch = true
    const phases: string[] = []
    setStoredWriteListener((k, phase) => {
      phases.push(phase)
      if (phase === 'intent') markPendingSync(branchFault, 'demo')
    })
    const latest3 = { current: 'main' }
    createStoredSetter<string>(key, latest3, () => {}, () => branchFault)('session-only')
    expect(phases).toEqual(['intent', 'persist-failed'])
    expect(readPendingSync(branchFault, 'demo')).not.toBeNull()
  } finally {
    setStoredWriteListener(null)
  }
})

test('shared evidence reads remote holds, history and strict changes without waiting for events', async () => {
  const { readSharedEvidence } = await import('../src/model')
  const storage = new MemoryStorage()
  const project = approvedIntentInput.project
  const runA = exportedRunRecordOf(buildHandoff(approvedIntentInput))
  const runB = { ...runA, runId: 'run-00000000-0000-4000-8000-000000000031' }
  const holdsKey = projectKey('handoff-write-holds', project)
  const historyKey = projectKey('handoff-run', project)
  const strictKey = projectKey('evidence-strict', project)
  const hold = { attemptId: runB.runId, ctxId: runB.ctxId, specDigest: runB.specDigest, repositoryId: 'test-repo' }
  storage.setItem(`studio-v1:${historyKey}`, JSON.stringify(runA))
  expect(readSharedEvidence(holdsKey, [], storage)?.value).toEqual([])
  expect(readSharedEvidence(historyKey, null, storage)?.value).toEqual(runA)
  expect(readSharedEvidence(strictKey, null, storage)?.value).toBe(null)
  storage.setItem(`studio-v1:${holdsKey}`, JSON.stringify([hold]))
  expect(readSharedEvidence(holdsKey, [], storage)?.value).toEqual([hold])
  const strict = { project, resultId: null }
  storage.setItem(`studio-v1:${strictKey}`, JSON.stringify(strict))
  storage.setItem(`studio-v1:${historyKey}`, JSON.stringify(runB))
  storage.setItem(`studio-v1:${holdsKey}`, '[]')
  expect(readSharedEvidence(holdsKey, [], storage)?.value).toEqual([])
  expect(readSharedEvidence(historyKey, null, storage)?.value).toEqual(runB)
  expect(readSharedEvidence(strictKey, null, storage)?.value).toEqual(strict)
})

test('persisted readiness reads do not reuse cached approvals or preflight', async () => {
  const { createStoredSetter, readPersistedValue, readSharedEvidence } = await import('../src/model')
  const storage = new MemoryStorage()
  const project = 'Cross-tab preflight'
  const preflightKey = projectKey('preflight', project)
  const approvalKey = projectKey('approved-v2', project)
  const ready = { Production: [false, false, true, true, true] }
  const withdrawn = { Production: [false, false, false, true, true] }
  const local = { current: ready }
  createStoredSetter(preflightKey, local, () => {}, () => storage)(ready)
  expect(readSharedEvidence(preflightKey, {}, storage)?.value).toEqual(ready)
  storage.setItem(`studio-v1:${preflightKey}`, JSON.stringify(withdrawn))
  storage.setItem(`studio-v1:${approvalKey}`, '[]')
  expect(local.current).toEqual(ready)
  expect(readPersistedValue(preflightKey, {}, storage)?.value).toEqual(withdrawn)
  expect(readPersistedValue(approvalKey, [2], storage)?.value).toEqual([])
  storage.setItem(`studio-v1:${approvalKey}`, 'false')
  expect(readPersistedValue(approvalKey, [2], storage)).toBeNull()
})

test('a failed durable reservation does not advance session or persisted evidence', async () => {
  const { createStoredSetter, getStoredSessionState, readSharedEvidence } = await import('../src/model')
  const key = projectKey('handoff-write-holds', 'Failed durable reservation')
  const storage = new MemoryStorage()
  const hold = { attemptId: 'run-00000000-0000-4000-8000-000000000032', ctxId: 'ctx-01234567', specDigest: `sha256:${'a'.repeat(64)}`, repositoryId: null, exportGeneration: 1 }
  const latest = { current: readSharedEvidence<typeof hold[]>(key, [], storage)!.value }
  storage.quota = 0
  const setter = createStoredSetter(key, latest, () => { throw new Error('Unexpected state update') }, () => storage, true)
  expect(setter([hold])).toBe(false)
  expect(latest.current).toEqual([])
  expect(getStoredSessionState()[key]).toEqual([])
  expect(readSharedEvidence(key, [], storage)?.value).toEqual([])
})

test('shared evidence fails closed for corrupt storage or a failed local strict write', async () => {
  const { createStoredSetter, readSharedEvidence, readStoredValue } = await import('../src/model')
  const storage = new MemoryStorage()
  const project = 'Evidence store fault'
  const key = projectKey('evidence-strict', project)
  const latest = { current: null as { project: string; resultId: null } | null }
  const setStrict = createStoredSetter(key, latest, () => {}, () => storage)
  storage.setItem(`studio-v1:${key}`, '{broken')
  expect(readSharedEvidence(key, null, storage)).toBeNull()
  storage.removeItem(`studio-v1:${key}`)
  storage.quota = 0
  const strict = { project, resultId: null }
  expect(setStrict(strict)).toBe(false)
  expect(readStoredValue(key, null)).toEqual(strict)
  expect(readSharedEvidence(key, null, storage)).toBeNull()
  storage.quota = Infinity
  expect(setStrict(strict)).toBe(true)
  expect(readSharedEvidence(key, null, storage)?.value).toEqual(strict)
})

test('legacy pending intent shape (no baseDigest/superseded) recovers, not conflicts', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"legacy-pending"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["legacy-pending"]')
  storage.setItem('studio-v1:store-pending:demo', JSON.stringify({
    revision: 'old-1', baseProjectId: null, baseUpdatedAt: null,
    since: new Date(Date.now() + 1000).toISOString(),
  }))
  const report = await reconcileStoreToCache(storage, store)
  expect(report.conflicts).toEqual([])
  expect(report.recovered).toEqual(['demo'])
})

test('store-only project hydrates into empty cache at boot (visible first boot, no second reload)', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  const emptyCache = new MemoryStorage() // localStorage evicted, IDB intact
  const report = await reconcileStoreToCache(emptyCache, store)
  expect(report.hydrated).toEqual(['demo'])
  expect(JSON.parse(emptyCache.getItem('studio-v1:projects')!)).toEqual(['demo'])
  expect(JSON.parse(emptyCache.getItem('studio-v1:active-project')!)).toBe('demo')
  expect(JSON.parse(emptyCache.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('main')
})

test('rename-replace drops stale registry alias for same UUID', async () => {
  const storage = new MemoryStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  const [summary] = await store.list()
  const record = (await store.load(summary.projectId))!
  await store.save({ ...record, name: 'renamed' })
  const registry = await store.registry()
  expect(registry.byName).toEqual({ renamed: summary.projectId })
})

test('conflict clone hydration failure: retry same boot path, no duplicate clone', async () => {
  const storage = new MarkerFailStorage()
  seedV1(storage, 'demo')
  const store = newStore()
  await migrateV1Projects(storage, store)
  await syncProjectToStore(storage, 'demo', 'blank', store)
  const [summary] = await store.list()
  const record = (await store.load(summary.projectId))!
  // IDB moves ahead (imported revision), cache keeps stale pending edit
  await store.save({ ...record, state: { ...record.state, branch: 'imported', branches: ['imported'] }, updatedAt: new Date(Date.now() + 5000).toISOString() })
  storage.setItem(`studio-v1:${projectKey('branch', 'demo')}`, '"pending-edit"')
  storage.setItem(`studio-v1:${projectKey('branches', 'demo')}`, '["pending-edit"]')
  markPendingSync(storage, 'demo') // base = pre-import marker
  storage.failMarker = true // clone materialization will fail
  const failed = await reconcileStoreToCache(storage, store)
  expect(failed.conflicts).toEqual([])
  expect(failed.failed.map((f) => f.name)).toEqual(['demo'])
  expect(readPendingSync(storage, 'demo')).not.toBeNull()
  expect(await store.list()).toHaveLength(2) // deterministic clone saved
  storage.failMarker = false
  const ok = await reconcileStoreToCache(storage, store)
  expect(ok.conflicts).toEqual(['demo (pending edit)'])
  expect(await store.list()).toHaveLength(2) // reused, not duplicated
  expect(JSON.parse(storage.getItem('studio-v1:projects')!)).toContain('demo (pending edit)')
  expect(JSON.parse(storage.getItem(`studio-v1:${projectKey('branch', 'demo')}`)!)).toBe('imported')
})

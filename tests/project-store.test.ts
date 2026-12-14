import { expect, test } from 'bun:test'
import {
  MemoryBackend,
  ProjectStoreImpl,
  cleanupV1Source,
  migrateV1Projects,
  parseAnySnapshot,
  parseSnapshotV2,
  recordFromV1,
  serializeSnapshotV2,
  syncProjectToStore,
  type ProjectRecord,
} from '../src/project-store'
import {
  collectProjectSnapshot,
  serializeProjectSnapshot,
  type StorageLike,
} from '../src/project-snapshot'
import { projectKey } from '../src/storage-keys'

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>()
  get length() { return this.map.size }
  key(index: number) { return [...this.map.keys()][index] ?? null }
  getItem(key: string) { return this.map.get(key) ?? null }
  setItem(key: string, value: string) { this.map.set(key, value) }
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

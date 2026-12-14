import { expect, test } from 'bun:test'
import {
  applyProjectSnapshot,
  assertStoredSchemaVersion,
  collectProjectSnapshot,
  composeProjectSnapshot,
  exportableSessionState,
  MAX_SNAPSHOT_BYTES,
  serializeProjectSnapshot,
  migrateStoredProject,
  parseProjectSnapshot,
  SnapshotError,
  type StorageLike,
} from '../src/project-snapshot'
import { getStoredSessionState, registerStoredValue } from '../src/model'
import { projectKey } from '../src/storage-keys'

/** Canonical storage key for the seeded clinic project. */
const k = (base: string) => `studio-v1:${projectKey(base, 'Klinik Gigi')}`

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  clear() {
    this.map.clear()
  }
  dump() {
    return Object.fromEntries(this.map)
  }
}

function seedProject(storage: MemoryStorage) {
  const set = (key: string, value: unknown) =>
    storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
  set('projects', ['Klinik Gigi'])
  set('active-project', 'Klinik Gigi')
  set('project-templates', { 'Klinik Gigi': 'clinic' })
  set('preferences', { name: 'Alex Morgan', grid: true, reduceMotion: false })
  set('stage-v2-Klinik Gigi', 2)
  set('approved-v2-Klinik Gigi', [0, 1])
  set('product-plan-Klinik Gigi', {
    overview: 'Clinic',
    requirements: [
      { id: 'req-1', text: 'Booking', priority: 'High', branch: 'appointments', note: '' },
    ],
    flows: [{ id: 'flow-1', name: 'Book', steps: 'Pick > Confirm', branch: 'appointments' }],
    scope: [true, true, true, false],
    criteria: ['Patients can book without logging in.'],
  })
  set('task-board-Klinik Gigi', [
    {
      id: 't1', number: 1, title: 'Design booking', description: 'd',
      status: 'todo', priority: 'High', area: 'Design', assignee: 'agent',
      source: { id: 'requirement:req-1', label: 'Booking' },
      checklist: [{ id: 'c1', text: 'Desktop', done: false }],
    },
  ])
  set('screens-Klinik Gigi', [{ id: 'home', name: 'Landing / Home', kind: 'home' }])
  set('design-Klinik Gigi', { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' })
  set('branches-Klinik Gigi', ['main'])
  set('branch-Klinik Gigi', 'main')
  set('task-plan-version-Klinik Gigi', 'fp-1')
  set('plan-stage-review-Klinik Gigi', [])
  set('screen-Klinik Gigi', 'home')
  set('branch-snapshots-Klinik Gigi', {})
  set('notes-Klinik Gigi', [{ id: 'n1', text: 'Check hero', time: '9:00 AM' }])
  set('test-fix-Klinik Gigi', false)
  set('environment-Klinik Gigi', 'Production')
  set('releases-Klinik Gigi', [{ version: 'v0.1.0', env: 'Local', date: 'Today' }])
  set('published-Klinik Gigi', false)
  set('tasks-Klinik Gigi', [true, false])
  set('tests-Klinik Gigi', [true, null])
  set('preflight-Klinik Gigi', [false, false, true, true, true])
  set('coding-agent', 'Claude Code')
  // Another project's state must not leak into the export.
  set('stage-v2-Other', 5)
}

/** Minimal complete v1 state for a project (all required bases). */
function completeState(name: string): Record<string, unknown> {
  return {
    [`schema-version-${name}`]: 1,
    [`stage-v2-${name}`]: 0,
    [`approved-v2-${name}`]: [],
    [`product-plan-${name}`]: { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
    [`task-board-${name}`]: [],
    [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [],
    [`screens-${name}`]: [],
    [`screen-${name}`]: '',
    [`design-${name}`]: { accent: '#7250d5', typography: 'Modern', headline: '' },
    [`branches-${name}`]: ['main'],
    [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {},
    [`notes-${name}`]: [],
    [`tasks-${name}`]: [],
    [`tests-${name}`]: [],
    [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production',
    [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  }
}

function snapshotText(name: string, state: Record<string, unknown>) {
  return JSON.stringify({
    app: 'bikinpakeai', schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name, template: 'blank' },
    state,
  })
}

test('export -> wipe -> import restores 100% of project state', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  const before = storage.dump()

  const snapshot = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  expect(snapshot.schemaVersion).toBe(1)
  expect(snapshot.state['stage-v2-Other']).toBeUndefined()
  expect(snapshot.state['preferences']).toBeUndefined()

  const text = JSON.stringify(snapshot)
  storage.clear()
  expect(storage.length).toBe(0)

  applyProjectSnapshot(storage, parseProjectSnapshot(text))
  const after = storage.dump()
  // Every exported entry is back byte-for-byte, plus the registry keys.
  for (const [key, value] of Object.entries(snapshot.state))
    expect(JSON.parse(after[`studio-v1:${key}`])).toEqual(value)
  expect(JSON.parse(after['studio-v1:projects'])).toEqual(['Klinik Gigi'])
  expect(JSON.parse(after['studio-v1:active-project'])).toBe('Klinik Gigi')
  expect(JSON.parse(after['studio-v1:project-templates'])).toEqual({
    'Klinik Gigi': 'clinic',
  })
  expect(JSON.parse(after[k('schema-version')])).toBe(1)
  // Seeded under the legacy key, restored under the canonical key.
  expect(before['studio-v1:stage-v2-Klinik Gigi']).toBe(after[k('stage-v2')])
})

test('v0 stored state migrates to schemaVersion 1 without data loss', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  expect(storage.getItem('studio-v1:schema-version-Klinik Gigi')).toBeNull()
  const before = storage.dump()
  expect(migrateStoredProject(storage, 'Klinik Gigi')).toEqual({ from: 0, to: 1 })
  const after = storage.dump()
  // Every seeded project value survives under its canonical key;
  // registry/global entries are untouched.
  for (const [key, value] of Object.entries(before)) {
    if (key.endsWith('-Klinik Gigi')) {
      const base = key.slice('studio-v1:'.length, -'-Klinik Gigi'.length)
      expect(after[k(base)]).toBe(value)
    } else {
      expect(after[key]).toBe(value)
    }
  }
  expect(JSON.parse(after[k('schema-version')])).toBe(1)
  expect(migrateStoredProject(storage, 'Klinik Gigi')).toEqual({ from: 1, to: 1 })
})

test('unsupported stored schema version is rejected loudly', () => {
  const storage = new MemoryStorage()
  storage.setItem('studio-v1:schema-version-X', '99')
  expect(() => migrateStoredProject(storage, 'X')).toThrow(SnapshotError)
})

test('malformed, wrong-version and foreign files are rejected', () => {
  expect(() => parseProjectSnapshot('not json')).toThrow('not valid JSON')
  expect(() => parseProjectSnapshot('[]')).toThrow('JSON object')
  const base = {
    app: 'bikinpakeai',
    schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name: 'X', template: 'blank' },
    state: {},
  }
  expect(() => parseProjectSnapshot(JSON.stringify({ ...base, app: 'other' })))
    .toThrow('not a bikinpakeai')
  expect(() => parseProjectSnapshot(JSON.stringify({ ...base, schemaVersion: 2 })))
    .toThrow('Unsupported snapshot schema version 2')
  expect(() =>
    parseProjectSnapshot(JSON.stringify({ ...base, project: { name: '', template: 'blank' } })),
  ).toThrow('project.name')
  expect(() =>
    parseProjectSnapshot(JSON.stringify({ ...base, project: { name: 'X', template: 'nope' } })),
  ).toThrow('project.template')
})

test('import cannot write arbitrary or mistyped state keys', () => {
  const base = {
    app: 'bikinpakeai',
    schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name: 'X', template: 'blank' },
  }
  const withState = (state: Record<string, unknown>) =>
    JSON.stringify({ ...base, state })
  expect(() => parseProjectSnapshot(withState({ 'evil-key': 1 }))).toThrow(
    'unexpected state key',
  )
  expect(() => parseProjectSnapshot(withState({ 'stage-v2-Other': 1 }))).toThrow(
    'unexpected state key',
  )
  expect(() => parseProjectSnapshot(withState({ 'stage-v2-X': 'two' }))).toThrow(
    'stage index',
  )
  expect(() =>
    parseProjectSnapshot(withState({ 'product-plan-X': { overview: 3 } })),
  ).toThrow('overview')
  expect(() =>
    parseProjectSnapshot(withState({ 'screens-X': [{ id: 'a', name: 'A', kind: 'nope' }] })),
  ).toThrow('screens')
  expect(() =>
    parseProjectSnapshot(withState({ 'task-board-X': [{ id: 't' }] })),
  ).toThrow('task-board')
})

test('re-import replaces stale entries of the same project', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  const snapshot = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  storage.setItem('studio-v1:appointments-Klinik Gigi', JSON.stringify([{ name: 'A', email: 'a@b.c', service: 'S', date: 'D', time: 'T' }]))
  applyProjectSnapshot(storage, snapshot)
  expect(storage.getItem('studio-v1:appointments-Klinik Gigi')).toBeNull()
})

test('prototype-pollution keys are rejected by the whitelist', () => {
  const base = {
    app: 'bikinpakeai', schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name: 'X', template: 'blank' },
  }
  for (const key of ['__proto__', 'constructor', 'prototype', '__proto__-X'])
    expect(() =>
      parseProjectSnapshot(JSON.stringify({ ...base, state: { [key]: {} } })),
    ).toThrow('unexpected state key')
})

test('mid-write storage failure rolls back to the previous project', () => {
  class FailingStorage extends MemoryStorage {
    writes = 0
    failAfter = Infinity
    override setItem(key: string, value: string) {
      if (++this.writes === this.failAfter) throw new Error('QuotaExceededError')
      super.setItem(key, value)
    }
  }
  const storage = new FailingStorage()
  seedProject(storage)
  const snapshot = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  const before = storage.dump()
  snapshot.state[projectKey('stage-v2', 'Klinik Gigi')] = 5
  storage.writes = 0
  storage.failAfter = 4
  expect(() => applyProjectSnapshot(storage, snapshot)).toThrow('restored')
  expect(storage.dump()).toEqual(before)
})

test('global keys survive suffix collision and are never pruned on import', () => {
  const snapshot = parseProjectSnapshot(JSON.stringify({
    app: 'bikinpakeai', schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name: 'vars', template: 'blank' },
    state: { ...completeState('vars'), 'environment-vars': [{ key: 'A', value: '1' }] },
  }))
  expect(snapshot.project.name).toBe('vars')
  // The global rows stay global; vars' own environment (unrepresentable
  // in the legacy spelling) defaults instead of rejecting the file.
  expect(snapshot.state['environment-vars']).toEqual([{ key: 'A', value: '1' }])
  expect(snapshot.state[projectKey('environment', 'vars')]).toBe('Production')

  const storage = new MemoryStorage()
  seedProject(storage)
  const other = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  delete other.state['coding-agent']
  applyProjectSnapshot(storage, other)
  expect(JSON.parse(storage.getItem('studio-v1:coding-agent')!)).toBe('Claude Code')
})

test('corrupt entries inside arrays/objects are rejected before any write', () => {
  const corrupt: Record<string, unknown>[] = [
    { 'notes-X': [null] },
    { 'notes-X': [{ id: 'n', text: 't' }] },
    { 'appointments-X': [null] },
    { 'releases-X': [{ version: 'v1' }] },
    { 'diagram-actors-X': [null] },
    { 'chat-Design-X': [null] },
    { 'chat-Design-X': [{ id: 'm', role: 'system', text: 't', time: '1' }] },
    { 'branch-snapshots-X': { main: { settings: null, screens: [] } } },
    { 'branch-snapshots-X': { main: { settings: { accent: '#000', typography: 'Modern', headline: '' }, screens: [null] } } },
    { 'tech-stack': [42] },
    { 'environment-vars': [null] },
    { 'treatment-notes': [{ id: 'n' }] },
    { 'task-board-X': [{ id: 't', number: 1, title: 'T', description: '', status: 'todo', priority: 'High', area: 'Design', assignee: 'agent', checklist: [], sourceReview: { kind: 'changed', before: null } }] },
  ]
  for (const patch of corrupt)
    expect(() =>
      parseProjectSnapshot(snapshotText('X', { ...completeState('X'), ...patch })),
    ).toThrow(SnapshotError)
})

test('state:{} and snapshots missing required keys are rejected', () => {
  expect(() => parseProjectSnapshot(snapshotText('X', {}))).toThrow(
    'missing required project state',
  )
  const partial = completeState('X')
  delete partial['notes-X']
  expect(() => parseProjectSnapshot(snapshotText('X', partial))).toThrow('notes')
  // A complete minimal snapshot parses.
  expect(parseProjectSnapshot(snapshotText('X', completeState('X'))).project.name).toBe('X')
})

test('quota rollback deletes enlarged entries before restoring old values', () => {
  // Total-size quota simulation: capacity barely above the old footprint.
  class QuotaStorage extends MemoryStorage {
    capacity = Infinity
    override setItem(key: string, value: string) {
      const dump = this.dump()
      dump[key] = value
      const total = Object.entries(dump).reduce(
        (sum, [k, v]) => sum + k.length + v.length, 0,
      )
      if (total > this.capacity) throw new Error('QuotaExceededError')
      super.setItem(key, value)
    }
  }
  const storage = new QuotaStorage()
  seedProject(storage)
  // Old notes are large; old branch is small.
  storage.setItem('studio-v1:notes-Klinik Gigi',
    JSON.stringify([{ id: 'n1', text: 'x'.repeat(2000), time: '9:00 AM' }]))
  const snapshot = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  const before = storage.dump()
  const oldTotal = Object.entries(before).reduce(
    (sum, [k, v]) => sum + k.length + v.length, 0,
  )
  storage.capacity = oldTotal + 50
  // Import shrinks notes (freeing quota), enlarges branch into the freed
  // space, then fails writing an enlarged screen entry.
  const {
    [projectKey('notes', 'Klinik Gigi')]: _n,
    [projectKey('branch', 'Klinik Gigi')]: _b,
    [projectKey('screen', 'Klinik Gigi')]: _s,
    ...rest
  } = snapshot.state
  snapshot.state = {
    [projectKey('notes', 'Klinik Gigi')]: [],
    [projectKey('branch', 'Klinik Gigi')]: 'b'.repeat(1800),
    [projectKey('screen', 'Klinik Gigi')]: 's'.repeat(1800),
    ...rest,
  }
  expect(() => applyProjectSnapshot(storage, snapshot)).toThrow('restored and verified')
  expect(storage.dump()).toEqual(before)
})

test('rollback that cannot restore reports failure honestly', () => {
  class DeadStorage extends MemoryStorage {
    dead = false
    override setItem(key: string, value: string) {
      if (this.dead) throw new Error('QuotaExceededError')
      super.setItem(key, value)
    }
  }
  const storage = new DeadStorage()
  seedProject(storage)
  const snapshot = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  snapshot.state[projectKey('stage-v2', 'Klinik Gigi')] = 5
  // First write succeeds, then storage dies for import AND rollback.
  const original = storage.setItem.bind(storage)
  let writes = 0
  storage.setItem = (key: string, value: string) => {
    if (++writes > 1) storage.dead = true
    original(key, value)
  }
  expect(() => applyProjectSnapshot(storage, snapshot)).toThrow(
    'rollback could not restore',
  )
})

test('export composes from active state even when setItem fails', () => {
  class ReadOnlyStorage extends MemoryStorage {
    override setItem(): never {
      throw new Error('QuotaExceededError')
    }
  }
  const storage = new ReadOnlyStorage()
  // Seed via the parent implementation, bypassing the failing override.
  const seed = new MemoryStorage()
  seedProject(seed)
  seed.setItem('studio-v1:schema-version-Klinik Gigi', '1')
  for (const [k, v] of Object.entries(seed.dump()))
    MemoryStorage.prototype.setItem.call(storage, k, v)

  const activeNotes = [{ id: 'n2', text: 'Unsaved in-memory edit', time: '10:00 AM' }]
  const snapshot = composeProjectSnapshot(storage, 'Klinik Gigi', 'clinic', {
    'notes-Klinik Gigi': activeNotes,
    'stage-v2-Klinik Gigi': 4,
  })
  expect(snapshot.state[projectKey('notes', 'Klinik Gigi')]).toEqual(activeNotes)
  expect(snapshot.state[projectKey('stage-v2', 'Klinik Gigi')]).toBe(4)
})

test('unsupported version is rejected before export materializes anything', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  storage.setItem('studio-v1:schema-version-Klinik Gigi', '99')
  const before = storage.dump()
  expect(() => assertStoredSchemaVersion(storage, 'Klinik Gigi')).toThrow(
    'unsupported schema version 99',
  )
  expect(() =>
    composeProjectSnapshot(storage, 'Klinik Gigi', 'clinic', {
      'notes-Klinik Gigi': [{ id: 'n', text: 'edit', time: '1' }],
    }),
  ).toThrow('unsupported schema version 99')
  // Nothing was written or materialized.
  expect(storage.dump()).toEqual(before)
})

test('child-component session changes export despite quota-full storage', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  storage.setItem('studio-v1:schema-version-Klinik Gigi', '1')
  storage.setItem('studio-v1:tech-stack', JSON.stringify(['Old stack']))
  storage.setItem('studio-v1:environment-vars',
    JSON.stringify([{ key: 'APP_NAME', value: 'Old' }]))
  // WorkflowStages edits these in its own useStored; setItem fails (quota),
  // so only the shared session store holds the new values.
  registerStoredValue('tech-stack', ['New stack', 'Bun'])
  registerStoredValue('environment-vars', [{ key: 'APP_NAME', value: 'New' }])
  registerStoredValue('preferences', { name: 'Private' })

  const snapshot = composeProjectSnapshot(
    storage, 'Klinik Gigi', 'clinic',
    exportableSessionState(getStoredSessionState(), 'Klinik Gigi'),
  )
  expect(snapshot.state['tech-stack']).toEqual(['New stack', 'Bun'])
  expect(snapshot.state['environment-vars']).toEqual([{ key: 'APP_NAME', value: 'New' }])
  expect(snapshot.state['preferences']).toBeUndefined()

  // And the exported file re-imports with the latest values.
  const restored = new MemoryStorage()
  applyProjectSnapshot(restored, parseProjectSnapshot(serializeProjectSnapshot(snapshot)))
  expect(JSON.parse(restored.getItem('studio-v1:tech-stack')!)).toEqual(['New stack', 'Bun'])
})

test('export serialization enforces the 5 MiB byte limit incl. UTF-8', () => {
  const makeSnapshot = (noteText: string) =>
    parseProjectSnapshot(snapshotText('X', {
      ...completeState('X'),
      'notes-X': [{ id: 'n', text: noteText, time: '1' }],
    }))
  const byteLength = (text: string) => new TextEncoder().encode(text).length

  // Find the padding that lands the indented JSON exactly on the limit.
  const probe = serializeProjectSnapshot(makeSnapshot(''))
  const room = MAX_SNAPSHOT_BYTES - byteLength(probe)
  const exact = serializeProjectSnapshot(makeSnapshot('x'.repeat(room)))
  expect(byteLength(exact)).toBe(MAX_SNAPSHOT_BYTES)
  // One more byte cannot be exported (and could not be re-imported).
  expect(() => serializeProjectSnapshot(makeSnapshot('x'.repeat(room + 1))))
    .toThrow('larger than 5 MB')
  // UTF-8: 'é' is 2 bytes. room-1 ASCII + one é = exactly the limit;
  // room ASCII + one é exceeds it by one byte despite equal char count
  // growth of one.
  const utf8Exact = serializeProjectSnapshot(
    makeSnapshot('x'.repeat(room - 2) + 'é'),
  )
  expect(byteLength(utf8Exact)).toBe(MAX_SNAPSHOT_BYTES)
  expect(() =>
    serializeProjectSnapshot(makeSnapshot('x'.repeat(room - 1) + 'é')),
  ).toThrow('larger than 5 MB')
})

test('corrupt imported-result / handoff-ctx rejected, project unchanged (Dot P1)', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  const before = storage.dump()
  const corrupt: Record<string, unknown>[] = [
    { 'imported-result-X': {} },
    { 'imported-result-X': { verification: 'nope' } },
    { 'handoff-ctx-X': 123 },
    { 'handoff-ctx-X': 'not-a-ctx' },
  ]
  for (const extra of corrupt) {
    const text = snapshotText('X', { ...completeState('X'), ...extra })
    expect(() => parseProjectSnapshot(text)).toThrow(/imported-result|handoff-ctx/)
  }
  // Parse rejects before any storage write: existing project untouched.
  expect(storage.dump()).toEqual(before)
  // Absent (old snapshot) and null/empty (new project) are accepted.
  expect(() => parseProjectSnapshot(snapshotText('X', completeState('X')))).not.toThrow()
  expect(() => parseProjectSnapshot(snapshotText('X', {
    ...completeState('X'), 'imported-result-X': null, 'handoff-ctx-X': '',
  }))).not.toThrow()
  expect(() => parseProjectSnapshot(snapshotText('X', {
    ...completeState('X'), 'imported-result-X': null, 'handoff-ctx-X': null,
  }))).not.toThrow()
  expect(() => parseProjectSnapshot(snapshotText('X', {
    ...completeState('X'), 'handoff-ctx-X': 'ctx-0123abcd',
  }))).not.toThrow()
})

import { expect, test } from 'bun:test'
import {
  applyProjectSnapshot,
  collectProjectSnapshot,
  migrateStoredProject,
  parseProjectSnapshot,
  SnapshotError,
  type StorageLike,
} from '../src/project-snapshot'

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
  set('tasks-Klinik Gigi', [true, false])
  set('tests-Klinik Gigi', [true, null])
  set('preflight-Klinik Gigi', [false, false, true, true, true])
  set('coding-agent', 'Claude Code')
  // Another project's state must not leak into the export.
  set('stage-v2-Other', 5)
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
  expect(JSON.parse(after['studio-v1:schema-version-Klinik Gigi'])).toBe(1)
  expect(before['studio-v1:stage-v2-Klinik Gigi']).toBe(
    after['studio-v1:stage-v2-Klinik Gigi'],
  )
})

test('v0 stored state migrates to schemaVersion 1 without data loss', () => {
  const storage = new MemoryStorage()
  seedProject(storage)
  expect(storage.getItem('studio-v1:schema-version-Klinik Gigi')).toBeNull()
  const before = storage.dump()
  expect(migrateStoredProject(storage, 'Klinik Gigi')).toEqual({ from: 0, to: 1 })
  const after = storage.dump()
  for (const [key, value] of Object.entries(before)) expect(after[key]).toBe(value)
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
  storage.setItem('studio-v1:notes-Klinik Gigi', JSON.stringify([{ id: 'n', text: 'stale', time: '1' }]))
  applyProjectSnapshot(storage, snapshot)
  expect(storage.getItem('studio-v1:notes-Klinik Gigi')).toBeNull()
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
  snapshot.state['stage-v2-Klinik Gigi'] = 5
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
    state: { 'environment-vars': [{ key: 'A', value: '1' }] },
  }))
  expect(snapshot.project.name).toBe('vars')

  const storage = new MemoryStorage()
  seedProject(storage)
  const other = collectProjectSnapshot(storage, 'Klinik Gigi', 'clinic')
  delete other.state['coding-agent']
  applyProjectSnapshot(storage, other)
  expect(JSON.parse(storage.getItem('studio-v1:coding-agent')!)).toBe('Claude Code')
})

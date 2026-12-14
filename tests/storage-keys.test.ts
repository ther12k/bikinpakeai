import { describe, expect, test } from 'bun:test'
import {
  legacyFallbackKey,
  legacyProjectKey,
  parseProjectKey,
  projectKey,
} from '../src/storage-keys'
import {
  applyProjectSnapshot,
  collectProjectSnapshot,
  migrateStoredProject,
  parseProjectSnapshot,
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
  dump() {
    return Object.fromEntries(this.map)
  }
}

const put = (s: MemoryStorage, key: string, value: unknown) =>
  s.setItem(`studio-v1:${key}`, JSON.stringify(value))
const get = (s: MemoryStorage, key: string) => {
  const raw = s.getItem(`studio-v1:${key}`)
  return raw === null ? null : JSON.parse(raw)
}

describe('canonical project keys (Astra Check A)', () => {
  test('reproduction: legacy spelling collided, canonical does not', () => {
    // The bug: branch-snapshots/demo === branch/snapshots-demo.
    expect(legacyProjectKey('branch-snapshots', 'demo')).toBe(
      legacyProjectKey('branch', 'snapshots-demo'),
    )
    expect(projectKey('branch-snapshots', 'demo')).not.toBe(
      projectKey('branch', 'snapshots-demo'),
    )
    // The bug: global environment-vars === environment/vars.
    expect(legacyProjectKey('environment', 'vars')).toBe('environment-vars')
    expect(projectKey('environment', 'vars')).not.toBe('environment-vars')
    // Other overlapping bases: screens/screen, branches/branch,
    // environment-vars/environment.
    expect(projectKey('screens', 'demo')).not.toBe(projectKey('screen', 's-demo'))
    expect(projectKey('branches', 'demo')).not.toBe(projectKey('branch', 'es-demo'))
    expect(projectKey('environment-vars', 'demo')).not.toBe(
      projectKey('environment', 'vars-demo'),
    )
  })

  test('parse round-trips any project name and rejects foreign keys', () => {
    for (const project of ['Klinik Gigi', 'a:b', 'p:4:demo:branch', '🚀 launch', 'x'.repeat(50)])
      expect(parseProjectKey(projectKey('branch', project))).toEqual({
        project,
        base: 'branch',
      })
    expect(parseProjectKey('environment-vars')).toBeNull()
    expect(parseProjectKey('branch-demo')).toBeNull()
    expect(parseProjectKey('p:04:demo:branch')).toBeNull() // leading zero
    expect(parseProjectKey('p:4:demo:')).toBeNull()
    expect(parseProjectKey('p:9:demo:branch')).toBeNull() // wrong length
  })

  test('legacy fallback never claims a global key', () => {
    expect(legacyFallbackKey(projectKey('branch', 'demo'))).toBe('branch-demo')
    expect(legacyFallbackKey(projectKey('environment', 'vars'))).toBeNull()
    expect(legacyFallbackKey('environment-vars')).toBeNull()
  })
})

describe('legacy migration without data loss', () => {
  test('colliding projects each keep the shared legacy value, then diverge', () => {
    const storage = new MemoryStorage()
    const shared = { main: { settings: { accent: '#000', typography: 'Modern', headline: '' }, screens: [] } }
    // One legacy entry that both demo (branch-snapshots) and
    // snapshots-demo (branch) used to read/write.
    put(storage, 'branch-snapshots-demo', shared)

    migrateStoredProject(storage, 'demo')
    expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual(shared)
    // Legacy copy survives until the other claimant has migrated.
    expect(get(storage, 'branch-snapshots-demo')).toEqual(shared)

    migrateStoredProject(storage, 'snapshots-demo')
    expect(get(storage, projectKey('branch', 'snapshots-demo'))).toEqual(shared)
    // Now every claimant has a canonical entry: legacy is cleaned up.
    expect(storage.getItem('studio-v1:branch-snapshots-demo')).toBeNull()

    // From here the two projects are fully independent.
    put(storage, projectKey('branch-snapshots', 'demo'), { feature: shared.main })
    put(storage, projectKey('branch', 'snapshots-demo'), 'feature/x')
    const demo = collectProjectSnapshot(storage, 'demo', 'blank')
    const other = collectProjectSnapshot(storage, 'snapshots-demo', 'blank')
    expect(demo.state[projectKey('branch-snapshots', 'demo')]).toEqual({ feature: shared.main })
    expect(demo.state[projectKey('branch', 'snapshots-demo')]).toBeUndefined()
    expect(other.state[projectKey('branch', 'snapshots-demo')]).toBe('feature/x')
    expect(other.state[projectKey('branch-snapshots', 'demo')]).toBeUndefined()
  })

  test('global environment-vars is never adopted by project "vars"', () => {
    const storage = new MemoryStorage()
    const clinicVars = [{ key: 'APP_NAME', value: 'Klinik' }]
    put(storage, 'environment-vars', clinicVars)

    migrateStoredProject(storage, 'vars')
    // Not copied into vars' environment, and the global entry is intact.
    expect(get(storage, projectKey('environment', 'vars'))).toBeNull()
    expect(get(storage, 'environment-vars')).toEqual(clinicVars)

    put(storage, projectKey('environment', 'vars'), 'Staging')
    const snapshot = collectProjectSnapshot(storage, 'vars', 'blank')
    expect(snapshot.state['environment-vars']).toEqual(clinicVars)
    expect(snapshot.state[projectKey('environment', 'vars')]).toBe('Staging')
  })

  test('unambiguous legacy keys load, migrate, and are cleaned up', () => {
    const storage = new MemoryStorage()
    put(storage, 'notes-Klinik Gigi', [{ id: 'n1', text: 'hi', time: '9:00 AM' }])
    put(storage, 'stage-v2-Klinik Gigi', 3)
    expect(migrateStoredProject(storage, 'Klinik Gigi')).toEqual({ from: 0, to: 1 })
    expect(get(storage, projectKey('notes', 'Klinik Gigi'))).toEqual([
      { id: 'n1', text: 'hi', time: '9:00 AM' },
    ])
    expect(get(storage, projectKey('stage-v2', 'Klinik Gigi'))).toBe(3)
    expect(get(storage, projectKey('schema-version', 'Klinik Gigi'))).toBe(1)
    expect(storage.getItem('studio-v1:notes-Klinik Gigi')).toBeNull()
    expect(storage.getItem('studio-v1:stage-v2-Klinik Gigi')).toBeNull()
    // Idempotent.
    expect(migrateStoredProject(storage, 'Klinik Gigi')).toEqual({ from: 1, to: 1 })
  })

  test('export maps unmigrated legacy entries to canonical state keys', () => {
    const storage = new MemoryStorage()
    put(storage, 'notes-demo', [{ id: 'n1', text: 'legacy', time: '1' }])
    put(storage, 'notes-snapshots-demo', [{ id: 'n2', text: 'other', time: '2' }])
    const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(snapshot.state[projectKey('notes', 'demo')]).toEqual([
      { id: 'n1', text: 'legacy', time: '1' },
    ])
    expect(Object.keys(snapshot.state)).not.toContain('notes-demo')
  })
})

describe('snapshot import compatibility', () => {
  const completeLegacyState = (name: string): Record<string, unknown> => ({
    [`schema-version-${name}`]: 1,
    [`stage-v2-${name}`]: 2,
    [`approved-v2-${name}`]: [0],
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
    [`notes-${name}`]: [{ id: 'n1', text: 'old export', time: '1' }],
    [`tasks-${name}`]: [],
    [`tests-${name}`]: [],
    [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production',
    [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  })
  const text = (name: string, state: Record<string, unknown>) =>
    JSON.stringify({
      app: 'bikinpakeai', schemaVersion: 1,
      exportedAt: '2026-12-14T00:00:00.000Z',
      project: { name, template: 'blank' },
      state,
    })

  test('old (legacy-key) snapshot imports into canonical storage keys', () => {
    const snapshot = parseProjectSnapshot(text('demo', completeLegacyState('demo')))
    expect(snapshot.state[projectKey('notes', 'demo')]).toEqual([
      { id: 'n1', text: 'old export', time: '1' },
    ])
    expect(Object.keys(snapshot.state).some((k) => k.endsWith('-demo'))).toBe(false)

    const storage = new MemoryStorage()
    applyProjectSnapshot(storage, snapshot)
    expect(get(storage, projectKey('notes', 'demo'))).toEqual([
      { id: 'n1', text: 'old export', time: '1' },
    ])
    expect(storage.getItem('studio-v1:notes-demo')).toBeNull()
    // Re-export is canonical and round-trips.
    const again = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(again.state).toEqual(snapshot.state)
  })

  test('snapshot with both spellings of one entry is rejected', () => {
    const state = {
      ...completeLegacyState('demo'),
      [projectKey('notes', 'demo')]: [],
    }
    expect(() => parseProjectSnapshot(text('demo', state))).toThrow('duplicate')
  })

  test('importing demo does not delete snapshots-demo legacy-only data', () => {
    const storage = new MemoryStorage()
    // snapshots-demo has not migrated yet; its branch lives only in the
    // shared legacy entry.
    put(storage, 'branch-snapshots-demo', 'feature/keep-me')
    const snapshot = parseProjectSnapshot(text('demo', completeLegacyState('demo')))
    applyProjectSnapshot(storage, snapshot)
    expect(get(storage, 'branch-snapshots-demo')).toBe('feature/keep-me')
    // And it still migrates to snapshots-demo afterwards.
    migrateStoredProject(storage, 'snapshots-demo')
    expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('feature/keep-me')
  })
})

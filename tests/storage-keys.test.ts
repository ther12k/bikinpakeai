import { describe, expect, test } from 'bun:test'
import {
  legacyFallbackKey,
  legacyProjectKey,
  parseProjectKey,
  projectKey,
  tombstoneKey,
} from '../src/storage-keys'
import {
  applyProjectSnapshot,
  collectProjectSnapshot,
  composeProjectSnapshot,
  migrateStoredProject,
  parseProjectSnapshot,
  serializeProjectSnapshot,
  type StorageLike,
} from '../src/project-snapshot'
import { resolveStoredValue } from '../src/model'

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
  test('colliding projects: compatible claimant keeps raw, other defaults, then diverge', () => {
    const storage = new MemoryStorage()
    const shared = { main: { settings: { accent: '#000', typography: 'Modern', headline: '' }, screens: [] } }
    // One legacy entry that both demo (branch-snapshots, object) and
    // snapshots-demo (branch, string) used to read/write. The object
    // shape belongs to demo; snapshots-demo must not freeze it as its
    // branch (Dot P2-01).
    put(storage, 'branch-snapshots-demo', shared)

    migrateStoredProject(storage, 'demo')
    expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual(shared)
    // Legacy copy survives until the other claimant has migrated.
    expect(get(storage, 'branch-snapshots-demo')).toEqual(shared)

    migrateStoredProject(storage, 'snapshots-demo')
    expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('main')
    // Now every claimant is resolved: legacy is cleaned up.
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

describe('cross-type collision shape validation (Dot P2-01)', () => {
  const snap = { main: { settings: { accent: '#000', typography: 'Modern', headline: '' }, screens: [] } }
  /** Complete canonical required state, minus the bases under test. */
  const seedComplete = (s: MemoryStorage, name: string, omit: string[] = []) => {
    const required: Record<string, unknown> = {
      'schema-version': 1, 'stage-v2': 0, 'approved-v2': [],
      'product-plan': { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
      'task-board': [], 'task-plan-version': '', 'plan-stage-review': [],
      screens: [], screen: '',
      design: { accent: '#7250d5', typography: 'Modern', headline: '' },
      branches: ['main'], branch: 'main', 'branch-snapshots': {},
      notes: [], tasks: [], tests: [], 'test-fix': false,
      environment: 'Production', releases: [],
      preflight: [false, false, false, false, false], published: false,
    }
    for (const [base, value] of Object.entries(required))
      if (!omit.includes(base)) put(s, projectKey(base, name), value)
  }
  const roundTrip = (s: MemoryStorage, name: string) => {
    const snapshot = collectProjectSnapshot(s, name, 'blank')
    // Export must be accepted by our own import parser.
    expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
      .toEqual(snapshot.state)
    return snapshot
  }

  test('branch-snapshots object vs branch string, both open orders round-trip', () => {
    for (const order of [['demo', 'snapshots-demo'], ['snapshots-demo', 'demo']]) {
      const storage = new MemoryStorage()
      seedComplete(storage, 'demo', ['branch-snapshots'])
      seedComplete(storage, 'snapshots-demo', ['branch'])
      put(storage, 'branch-snapshots-demo', snap)
      for (const name of order) migrateStoredProject(storage, name)
      // Compatible owner keeps the raw object; incompatible gets default.
      expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual(snap)
      expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('main')
      expect(storage.getItem('studio-v1:branch-snapshots-demo')).toBeNull()
      expect(roundTrip(storage, 'demo').state[projectKey('branch-snapshots', 'demo')])
        .toEqual(snap)
      expect(roundTrip(storage, 'snapshots-demo').state[projectKey('branch', 'snapshots-demo')])
        .toBe('main')
    }
  })

  test('branch string vs branch-snapshots object, both open orders round-trip', () => {
    for (const order of [['demo', 'snapshots-demo'], ['snapshots-demo', 'demo']]) {
      const storage = new MemoryStorage()
      seedComplete(storage, 'demo', ['branch-snapshots'])
      seedComplete(storage, 'snapshots-demo', ['branch'])
      put(storage, 'branch-snapshots-demo', 'feature/keep-me')
      for (const name of order) migrateStoredProject(storage, name)
      expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('feature/keep-me')
      expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual({})
      expect(storage.getItem('studio-v1:branch-snapshots-demo')).toBeNull()
      roundTrip(storage, 'demo')
      roundTrip(storage, 'snapshots-demo')
    }
  })

  test('environment-vars rows vs environment string, both open orders', () => {
    const rows = [{ key: 'APP_NAME', value: 'demo' }]
    for (const order of [['demo', 'vars-demo'], ['vars-demo', 'demo']]) {
      const storage = new MemoryStorage()
      seedComplete(storage, 'demo')
      seedComplete(storage, 'vars-demo', ['environment'])
      put(storage, 'environment-vars-demo', rows)
      for (const name of order) migrateStoredProject(storage, name)
      expect(get(storage, projectKey('environment-vars', 'demo'))).toEqual(rows)
      expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Production')
      expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
      roundTrip(storage, 'demo')
      roundTrip(storage, 'vars-demo')
    }
  })

  test('already-poisoned canonical entries are repaired on migrate', () => {
    const storage = new MemoryStorage()
    seedComplete(storage, 'snapshots-demo', ['branch'])
    // Pre-fix migration froze demo's object as snapshots-demo's branch.
    put(storage, projectKey('branch', 'snapshots-demo'), snap)
    migrateStoredProject(storage, 'snapshots-demo')
    expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('main')
    roundTrip(storage, 'snapshots-demo')

    // A shape-valid legacy copy repairs a poisoned canonical entry.
    const storage2 = new MemoryStorage()
    seedComplete(storage2, 'snapshots-demo', ['branch'])
    put(storage2, projectKey('branch', 'snapshots-demo'), snap)
    put(storage2, 'branch-snapshots-demo', 'feature/repair')
    migrateStoredProject(storage2, 'snapshots-demo')
    expect(get(storage2, projectKey('branch', 'snapshots-demo'))).toBe('feature/repair')
  })

  test('useStored fallback validates shape per destination base', () => {
    const storage = new MemoryStorage()
    put(storage, 'branch-snapshots-demo', snap)
    // Incompatible destination: initial wins, materialized canonically,
    // raw legacy entry kept for its compatible owner.
    expect(resolveStoredValue(projectKey('branch', 'snapshots-demo'), 'main', storage))
      .toBe('main')
    expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('main')
    expect(get(storage, 'branch-snapshots-demo')).toEqual(snap)
    // Compatible destination adopts the raw value.
    expect(resolveStoredValue(projectKey('branch-snapshots', 'demo'), {}, storage))
      .toEqual(snap)
    expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual(snap)

    // Poisoned canonical resolves to initial and is overwritten.
    const storage2 = new MemoryStorage()
    put(storage2, projectKey('branch', 'snapshots-demo'), snap)
    expect(resolveStoredValue(projectKey('branch', 'snapshots-demo'), 'main', storage2))
      .toBe('main')
    expect(get(storage2, projectKey('branch', 'snapshots-demo'))).toBe('main')
  })

  test('compose exports defaults/omissions instead of parser-rejected state', () => {
    const storage = new MemoryStorage()
    seedComplete(storage, 'demo')
    put(storage, projectKey('branch', 'demo'), snap) // poisoned required
    put(storage, projectKey('environment-vars', 'demo'), 'Staging') // poisoned optional
    const snapshot = composeProjectSnapshot(storage, 'demo', 'blank', {})
    expect(snapshot.state[projectKey('branch', 'demo')]).toBe('main')
    expect(snapshot.state[projectKey('environment-vars', 'demo')]).toBeUndefined()
    expect(() => serializeProjectSnapshot(snapshot)).not.toThrow()
  })
})

describe('import omission tombstones (Dot P2-02)', () => {
  const completeLegacyState = (name: string): Record<string, unknown> => ({
    [`schema-version-${name}`]: 1, [`stage-v2-${name}`]: 0,
    [`approved-v2-${name}`]: [],
    [`product-plan-${name}`]: { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
    [`task-board-${name}`]: [], [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [], [`screens-${name}`]: [],
    [`screen-${name}`]: '',
    [`design-${name}`]: { accent: '#7250d5', typography: 'Modern', headline: '' },
    [`branches-${name}`]: ['main'], [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {}, [`notes-${name}`]: [],
    [`tasks-${name}`]: [], [`tests-${name}`]: [], [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production', [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  })
  const importDemo = (storage: MemoryStorage, extra: Record<string, unknown> = {}) =>
    applyProjectSnapshot(storage, parseProjectSnapshot(JSON.stringify({
      app: 'bikinpakeai', schemaVersion: 1,
      exportedAt: '2026-12-14T00:00:00.000Z',
      project: { name: 'demo', template: 'blank' },
      state: { ...completeLegacyState('demo'), ...extra },
    })))

  test('omitted environment-vars does not resurrect old rows on reload/re-export', () => {
    const storage = new MemoryStorage()
    const oldRows = [{ key: 'SECRET', value: 'old' }]
    // Legacy entry retained: vars-demo (environment claimant) unmigrated.
    put(storage, 'environment-vars-demo', oldRows)
    importDemo(storage) // complete import, environment-vars omitted

    // Other claimant's copy untouched; deletion recorded as tombstone.
    expect(get(storage, 'environment-vars-demo')).toEqual(oldRows)
    expect(get(storage, tombstoneKey('environment-vars', 'demo'))).toBe(true)
    expect(get(storage, projectKey('environment-vars', 'demo'))).toBeNull()

    // Reload: migration + hook fallback must not resurrect/materialize.
    migrateStoredProject(storage, 'demo')
    expect(resolveStoredValue(projectKey('environment-vars', 'demo'), [], storage))
      .toEqual([])
    expect(get(storage, projectKey('environment-vars', 'demo'))).toBeNull()
    expect(get(storage, 'environment-vars-demo')).toEqual(oldRows)

    // Re-export omits it and round-trips through our own parser.
    const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(snapshot.state[projectKey('environment-vars', 'demo')]).toBeUndefined()
    expect(JSON.stringify(snapshot.state)).not.toContain('SECRET')
    expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
      .toEqual(snapshot.state)

    // The other claimant then resolves (rows are not its string shape,
    // so it defaults) and the shared legacy entry is finally released.
    migrateStoredProject(storage, 'vars-demo')
    expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Production')
    expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
    // Still no resurrection for demo afterwards.
    migrateStoredProject(storage, 'demo')
    expect(collectProjectSnapshot(storage, 'demo', 'blank')
      .state[projectKey('environment-vars', 'demo')]).toBeUndefined()
  })

  test('tombstone preserves other claimant string until it migrates', () => {
    const storage = new MemoryStorage()
    put(storage, 'environment-vars-demo', 'Staging') // vars-demo environment
    importDemo(storage)
    migrateStoredProject(storage, 'demo')
    // Not materialized as demo's default rows, legacy string intact.
    expect(get(storage, projectKey('environment-vars', 'demo'))).toBeNull()
    expect(get(storage, 'environment-vars-demo')).toBe('Staging')
    expect(collectProjectSnapshot(storage, 'demo', 'blank')
      .state[projectKey('environment-vars', 'demo')]).toBeUndefined()

    migrateStoredProject(storage, 'vars-demo')
    expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Staging')
    expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
  })

  test('later import including the entry clears the tombstone', () => {
    const storage = new MemoryStorage()
    put(storage, 'environment-vars-demo', [{ key: 'SECRET', value: 'old' }])
    importDemo(storage)
    expect(get(storage, tombstoneKey('environment-vars', 'demo'))).toBe(true)

    const newRows = [{ key: 'APP_NAME', value: 'new' }]
    importDemo(storage, { [projectKey('environment-vars', 'demo')]: newRows })
    expect(get(storage, tombstoneKey('environment-vars', 'demo'))).toBeNull()
    expect(get(storage, projectKey('environment-vars', 'demo'))).toEqual(newRows)
    migrateStoredProject(storage, 'demo')
    expect(collectProjectSnapshot(storage, 'demo', 'blank')
      .state[projectKey('environment-vars', 'demo')]).toEqual(newRows)
  })

  test('tombstone write failure rolls the whole import back', () => {
    class TombstoneFailingStorage extends MemoryStorage {
      override setItem(key: string, value: string) {
        if (key.includes(':tombstone-')) throw new Error('QuotaExceededError')
        super.setItem(key, value)
      }
    }
    const storage = new TombstoneFailingStorage()
    put(storage, 'environment-vars-demo', [{ key: 'SECRET', value: 'old' }])
    const before = storage.dump()
    expect(() => importDemo(storage)).toThrow('restored')
    expect(storage.dump()).toEqual(before)
  })
})

describe('corrupt canonical claimant resolution (Dot P2)', () => {
  const snap = { main: { settings: { accent: '#000', typography: 'Modern', headline: '' }, screens: [] } }
  const putRaw = (s: MemoryStorage, key: string, raw: string) =>
    s.setItem(`studio-v1:${key}`, raw)
  /** Complete canonical required state, minus the bases under test. */
  const seedComplete = (s: MemoryStorage, name: string, omit: string[] = []) => {
    const required: Record<string, unknown> = {
      'schema-version': 1, 'stage-v2': 0, 'approved-v2': [],
      'product-plan': { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
      'task-board': [], 'task-plan-version': '', 'plan-stage-review': [],
      screens: [], screen: '',
      design: { accent: '#7250d5', typography: 'Modern', headline: '' },
      branches: ['main'], branch: 'main', 'branch-snapshots': {},
      notes: [], tasks: [], tests: [], 'test-fix': false,
      environment: 'Production', releases: [],
      preflight: [false, false, false, false, false], published: false,
    }
    for (const [base, value] of Object.entries(required))
      if (!omit.includes(base)) put(s, projectKey(base, name), value)
  }
  const completeLegacyState = (name: string): Record<string, unknown> => ({
    [`schema-version-${name}`]: 1, [`stage-v2-${name}`]: 0,
    [`approved-v2-${name}`]: [],
    [`product-plan-${name}`]: { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
    [`task-board-${name}`]: [], [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [], [`screens-${name}`]: [],
    [`screen-${name}`]: '',
    [`design-${name}`]: { accent: '#7250d5', typography: 'Modern', headline: '' },
    [`branches-${name}`]: ['main'], [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {}, [`notes-${name}`]: [],
    [`tasks-${name}`]: [], [`tests-${name}`]: [], [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production', [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  })
  const importProject = (storage: MemoryStorage, name: string) =>
    applyProjectSnapshot(storage, parseProjectSnapshot(JSON.stringify({
      app: 'bikinpakeai', schemaVersion: 1,
      exportedAt: '2026-12-14T00:00:00.000Z',
      project: { name, template: 'blank' },
      state: completeLegacyState(name),
    })))
  class RepairFailingStorage extends MemoryStorage {
    failKey: string | null = null
    override setItem(key: string, value: string) {
      if (key === this.failKey) throw new Error('QuotaExceededError')
      super.setItem(key, value)
    }
  }

  test('corrupt canonical + valid legacy survives both migrate orders, incl. failed repair', () => {
    // Unparseable and parseable-but-shape-invalid canonical entries:
    // neither counts the owner as resolved, in either open order, even
    // when migration's repair write fails (quota).
    for (const order of [['demo', 'snapshots-demo'], ['snapshots-demo', 'demo']])
      for (const corruptRaw of ['{not json', '"oops"']) {
        const storage = new RepairFailingStorage()
        seedComplete(storage, 'demo', ['branch-snapshots'])
        seedComplete(storage, 'snapshots-demo', ['branch'])
        putRaw(storage, projectKey('branch-snapshots', 'demo'), corruptRaw)
        put(storage, 'branch-snapshots-demo', snap)
        storage.failKey = `studio-v1:${projectKey('branch-snapshots', 'demo')}`

        for (const name of order) migrateStoredProject(storage, name)
        // Other claimant defaulted; owner's repair failed, so the valid
        // legacy raw must still be there to recover from.
        expect(get(storage, projectKey('branch', 'snapshots-demo'))).toBe('main')
        expect(storage.getItem(`studio-v1:${projectKey('branch-snapshots', 'demo')}`))
          .toBe(corruptRaw)
        expect(get(storage, 'branch-snapshots-demo')).toEqual(snap)

        // Quota freed: the owner recovers the exact valid raw, and only
        // then is the shared legacy entry released.
        storage.failKey = null
        migrateStoredProject(storage, 'demo')
        expect(get(storage, projectKey('branch-snapshots', 'demo'))).toEqual(snap)
        expect(storage.getItem('studio-v1:branch-snapshots-demo')).toBeNull()
        const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
        expect(snapshot.state[projectKey('branch-snapshots', 'demo')]).toEqual(snap)
        expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
          .toEqual(snapshot.state)
      }
  })

  test('other claimant importing first does not discard corrupt owner\u2019s valid legacy copy', () => {
    const rows = [{ key: 'APP_NAME', value: 'keep-me' }]
    const storage = new MemoryStorage()
    seedComplete(storage, 'demo')
    putRaw(storage, projectKey('environment-vars', 'demo'), '{corrupt')
    put(storage, 'environment-vars-demo', rows)

    // vars-demo imports first: demo's corrupt canonical entry is not a
    // backup, so the shared legacy rows are retained, not pruned.
    importProject(storage, 'vars-demo')
    expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Production')
    expect(get(storage, 'environment-vars-demo')).toEqual(rows)

    migrateStoredProject(storage, 'demo')
    expect(get(storage, projectKey('environment-vars', 'demo'))).toEqual(rows)
    expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
    const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(snapshot.state[projectKey('environment-vars', 'demo')]).toEqual(rows)
    expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
      .toEqual(snapshot.state)
  })

  test('import omitting an entry tombstones instead of pruning other claimant\u2019s copy when its canonical is corrupt', () => {
    const storage = new MemoryStorage()
    seedComplete(storage, 'vars-demo', ['environment'])
    // Shape-invalid canonical (number, not string); the valid raw for
    // vars-demo's environment is the shared legacy string.
    putRaw(storage, projectKey('environment', 'vars-demo'), '123')
    put(storage, 'environment-vars-demo', 'Staging')

    // Demo imports a complete snapshot omitting environment-vars. The
    // corrupt canonical entry does not resolve vars-demo, so import
    // must tombstone demo's deletion and retain the legacy string.
    importProject(storage, 'demo')
    expect(get(storage, 'environment-vars-demo')).toBe('Staging')
    expect(get(storage, tombstoneKey('environment-vars', 'demo'))).toBe(true)
    expect(get(storage, projectKey('environment-vars', 'demo'))).toBeNull()

    // vars-demo recovers its environment; demo's valid tombstone then
    // resolves its claim, so the legacy entry is finally released and
    // demo's deleted rows never resurrect.
    migrateStoredProject(storage, 'vars-demo')
    expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Staging')
    expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
    migrateStoredProject(storage, 'demo')
    const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(snapshot.state[projectKey('environment-vars', 'demo')]).toBeUndefined()
    expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
      .toEqual(snapshot.state)
  })

  test('invalid tombstone neither resolves a claimant nor blocks legacy recovery', () => {
    const rows = [{ key: 'APP_NAME', value: 'keep-me' }]
    for (const markerRaw of ['false', '{corrupt', '1', '"true"']) {
      const storage = new MemoryStorage()
      seedComplete(storage, 'demo')
      seedComplete(storage, 'vars-demo', ['environment'])
      putRaw(storage, projectKey('environment-vars', 'demo'), '{corrupt')
      putRaw(storage, tombstoneKey('environment-vars', 'demo'), markerRaw)
      put(storage, 'environment-vars-demo', rows)

      // Other claimant migrates first: demo is unresolved (corrupt
      // canonical, invalid marker), so the legacy rows survive.
      migrateStoredProject(storage, 'vars-demo')
      expect(get(storage, projectKey('environment', 'vars-demo'))).toBe('Production')
      expect(get(storage, 'environment-vars-demo')).toEqual(rows)

      // The invalid marker is not a deletion record: demo recovers.
      migrateStoredProject(storage, 'demo')
      expect(get(storage, projectKey('environment-vars', 'demo'))).toEqual(rows)
      expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
      expect(collectProjectSnapshot(storage, 'demo', 'blank')
        .state[projectKey('environment-vars', 'demo')]).toEqual(rows)
    }

    // Same for the useStored fallback.
    const storage = new MemoryStorage()
    put(storage, 'environment-vars-demo', rows)
    putRaw(storage, tombstoneKey('environment-vars', 'demo'), 'false')
    expect(resolveStoredValue(projectKey('environment-vars', 'demo'), [], storage))
      .toEqual(rows)
  })

  test('valid tombstone resolves a claimant even with a corrupt canonical entry', () => {
    const rows = [{ key: 'SECRET', value: 'old' }]
    const storage = new MemoryStorage()
    seedComplete(storage, 'demo')
    seedComplete(storage, 'vars-demo')
    putRaw(storage, projectKey('environment-vars', 'demo'), '{corrupt')
    put(storage, tombstoneKey('environment-vars', 'demo'), true)
    put(storage, 'environment-vars-demo', rows)

    migrateStoredProject(storage, 'demo')
    // Deleted by import: poisoned canonical dropped, legacy released
    // (other claimant valid), and the rows do not resurrect on export.
    expect(get(storage, projectKey('environment-vars', 'demo'))).toBeNull()
    expect(storage.getItem('studio-v1:environment-vars-demo')).toBeNull()
    const snapshot = collectProjectSnapshot(storage, 'demo', 'blank')
    expect(snapshot.state[projectKey('environment-vars', 'demo')]).toBeUndefined()
    expect(JSON.stringify(snapshot.state)).not.toContain('SECRET')
    expect(parseProjectSnapshot(serializeProjectSnapshot(snapshot)).state)
      .toEqual(snapshot.state)
  })
})

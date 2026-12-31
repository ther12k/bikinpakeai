import { expect, test } from 'bun:test'
import {
  applyDesignStarter,
  designStarters,
  getDesignStarter,
  isStarterScreenRef,
  starterCopyFor,
} from '../src/design-starters'
import { createInitialDesignSettings, type Screen } from '../src/model'
import {
  applyProjectSnapshot,
  isValidStoredEntry,
  parseProjectSnapshot,
  serializeProjectSnapshot,
  type StorageLike,
} from '../src/project-snapshot'
import { buildHandoff, specIdentityOf, validateHandoff } from '../src/handoff-contract'
import { projectKey } from '../src/storage-keys'

test('three original starters, each with at least four distinct screens', () => {
  expect(designStarters.map((s) => s.id)).toEqual(['umkm', 'booking', 'crud'])
  for (const starter of designStarters) {
    expect(starter.screens.length).toBeGreaterThanOrEqual(4)
    const variants = starter.screens.map((s) => s.variant)
    expect(new Set(variants).size).toBe(variants.length)
    for (const screen of starter.screens) {
      expect(screen.name.length).toBeGreaterThan(0)
      expect(screen.summary.length).toBeGreaterThan(0)
      expect(isStarterScreenRef(starter.id, screen.variant)).toBe(true)
    }
    // Not clinic renamed: no clinic/dental/patient vocabulary.
    const text = JSON.stringify(starter).toLowerCase()
    for (const word of ['clinic', 'dental', 'patient', 'treatment', 'dentist'])
      expect(text).not.toContain(word)
  }
  expect(isStarterScreenRef('umkm', 'nope')).toBe(false)
  expect(isStarterScreenRef('nope', 'catalog')).toBe(false)
  expect(isStarterScreenRef(undefined, undefined)).toBe(false)
})

test('applying to an empty (blank/Q&A) project copies screens and settings', () => {
  const result = applyDesignStarter([], 'umkm', 'append')
  expect(result.screens).toHaveLength(5)
  expect(result.firstScreenId).toBe('umkm-catalog')
  expect(result.screens[0]).toEqual({
    id: 'umkm-catalog',
    name: 'Katalog Produk',
    kind: 'home',
    starter: 'umkm',
    variant: 'catalog',
  })
  expect(result.settings).toEqual(getDesignStarter('umkm')!.settings)
})

test('append keeps existing screens and settings; replace is explicit', () => {
  const existing: Screen[] = [{ id: 'custom-1', name: 'My page', kind: 'custom' }]
  const appended = applyDesignStarter(existing, 'booking', 'append')
  expect(appended.screens[0]).toEqual(existing[0])
  expect(appended.screens).toHaveLength(6)
  // Append must not clobber the project's design settings.
  expect(appended.settings).toBeNull()

  const replaced = applyDesignStarter(existing, 'booking', 'replace')
  expect(replaced.screens).toHaveLength(5)
  expect(replaced.screens.some((s) => s.id === 'custom-1')).toBe(false)
  expect(replaced.settings).toEqual(getDesignStarter('booking')!.settings)
})

test('copies are independent: editing them never mutates the starter source', () => {
  const first = applyDesignStarter([], 'crud', 'append')
  first.screens[0].name = 'Edited by user'
  first.settings!.headline = 'Edited headline'
  const second = applyDesignStarter([], 'crud', 'append')
  expect(second.screens[0].name).toBe('Ringkasan')
  expect(second.settings!.headline).toBe(
    getDesignStarter('crud')!.settings.headline,
  )
  expect(Object.isFrozen(getDesignStarter('crud'))).toBe(true)
  expect(Object.isFrozen(getDesignStarter('crud')!.screens)).toBe(true)
  expect(Object.isFrozen(getDesignStarter('crud')!.screens[0])).toBe(true)
})

test('appending the same starter twice keeps screen ids unique', () => {
  const once = applyDesignStarter([], 'umkm', 'append')
  const twice = applyDesignStarter(once.screens, 'umkm', 'append')
  const ids = twice.screens.map((s) => s.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(twice.firstScreenId).toBe('umkm-catalog-2')
  // A colliding custom id is suffixed the same way.
  const colliding = applyDesignStarter(
    [{ id: 'booking-slots', name: 'Mine', kind: 'custom' }],
    'booking',
    'append',
  )
  expect(
    colliding.screens.filter((s) => s.variant === 'slots')[0].id,
  ).toBe('booking-slots-2')
  const secondBooking = applyDesignStarter(colliding.screens, 'booking', 'append')
  const opening = secondBooking.screens.find((s) => s.id === secondBooking.firstScreenId)!
  const siblings = starterCopyFor(secondBooking.screens, opening)!
  expect(siblings.find((s) => s.variant === 'slots')?.id).toBe('booking-slots-3')
  expect(starterCopyFor(secondBooking.screens, siblings[1])?.[0]).toEqual(opening)
  const missingSlots = secondBooking.screens.filter((s) => s.id !== 'booking-slots-3')
  expect(starterCopyFor(missingSlots, opening)).toBeUndefined()
})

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
}

/** Complete v1 state (legacy key spelling) for a blank project. */
function completeState(
  name: string,
  screens: Screen[],
  design: unknown,
): Record<string, unknown> {
  return {
    [`schema-version-${name}`]: 1,
    [`stage-v2-${name}`]: 2,
    [`approved-v2-${name}`]: [],
    [`product-plan-${name}`]: {
      overview: '',
      requirements: [],
      flows: [],
      scope: [],
      criteria: [],
    },
    [`task-board-${name}`]: [],
    [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [],
    [`screens-${name}`]: screens,
    [`screen-${name}`]: screens[0]?.id ?? '',
    [`design-${name}`]: design,
    [`branches-${name}`]: ['main'],
    [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {
      main: { settings: design, screens },
    },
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
    app: 'bikinpakeai',
    schemaVersion: 1,
    exportedAt: '2026-12-27T00:00:00.000Z',
    project: { name, template: 'blank' },
    state,
  })
}

test('starter screens and settings survive snapshot export/import round-trip', () => {
  const name = 'Toko Berkah'
  const applied = applyDesignStarter([], 'umkm', 'append')
  const text = snapshotText(
    name,
    completeState(name, applied.screens, applied.settings),
  )
  const parsed = parseProjectSnapshot(text)
  // Serialize through the same validation export uses, then re-import
  // into fresh storage (the reload/restore path).
  const exported = serializeProjectSnapshot(parsed)
  const storage = new MemoryStorage()
  applyProjectSnapshot(storage, parseProjectSnapshot(exported))
  const screens = JSON.parse(
    storage.getItem(`studio-v1:${projectKey('screens', name)}`)!,
  )
  const design = JSON.parse(
    storage.getItem(`studio-v1:${projectKey('design', name)}`)!,
  )
  expect(screens).toEqual(applied.screens)
  expect(design).toEqual(applied.settings)
  expect(isValidStoredEntry('screens', screens)).toBe(true)
})

test('imported partial starter copies cannot share a complete copy’s siblings', () => {
  const name = 'Partial copies'
  const first = applyDesignStarter([], 'umkm', 'append')
  const second = applyDesignStarter(first.screens, 'umkm', 'append')
  const third = applyDesignStarter(second.screens, 'umkm', 'append')
  for (const removed of [
    ['umkm-catalog-2'],
    ['umkm-catalog', 'umkm-product-2', 'umkm-cart-2', 'umkm-tracking-2', 'umkm-seller-2'],
    ['umkm-catalog', 'umkm-product', 'umkm-cart', 'umkm-tracking', 'umkm-seller'],
  ]) {
    const screens = third.screens.filter((s) => !removed.includes(s.id))
    const parsed = parseProjectSnapshot(snapshotText(name, completeState(name, screens, first.settings)))
    const imported = parsed.state[projectKey('screens', name)] as Screen[]
    const original = imported.find((s) => s.id === 'umkm-product')
    if (original) {
      expect(starterCopyFor(imported, original)?.find((s) => s.variant === 'cart')?.id)
        .toBe(removed.includes('umkm-catalog') ? undefined : 'umkm-cart')
    }
    for (const screen of imported.filter((s) => /-[23]$/.test(s.id))) {
      expect(starterCopyFor(imported, screen)).toBeUndefined()
    }

    // First-free suffixes can differ between the fresh opening and its
    // siblings; an orphan gap must neither capture nor poison the new copy.
    const appended = applyDesignStarter(imported, 'umkm', 'append')
    const copy = appended.screens.slice(imported.length)
    for (const screen of copy) {
      expect(starterCopyFor(appended.screens, screen)).toEqual(copy)
    }
    for (const orphan of imported.filter((s) => /-[23]$/.test(s.id))) {
      expect(starterCopyFor(appended.screens, orphan)).toBeUndefined()
    }
  }
})

test('old snapshots without starter fields still import', () => {
  const name = 'Proyek Lama'
  const legacyScreens: Screen[] = [
    { id: 'home', name: 'Landing / Home', kind: 'home' },
    { id: 'custom-abc', name: 'Halaman saya', kind: 'custom' },
  ]
  const parsed = parseProjectSnapshot(
    snapshotText(
      name,
      completeState(name, legacyScreens, createInitialDesignSettings('blank')),
    ),
  )
  expect(parsed.state[projectKey('screens', name)]).toEqual(legacyScreens)
})

test('forged or half-present starter provenance is rejected on import', () => {
  const name = 'Toko Berkah'
  const design = createInitialDesignSettings('blank')
  const forged = [
    { id: 'x', name: 'X', kind: 'home', starter: 'umkm', variant: 'nope' },
  ] as Screen[]
  expect(() =>
    parseProjectSnapshot(snapshotText(name, completeState(name, forged, design))),
  ).toThrow()
  const half = [
    { id: 'x', name: 'X', kind: 'home', starter: 'umkm' },
  ] as Screen[]
  expect(() =>
    parseProjectSnapshot(snapshotText(name, completeState(name, half, design))),
  ).toThrow()
  expect(isValidStoredEntry('screens', forged)).toBe(false)
})

test('applying a starter changes handoff/spec identity', () => {
  const base = {
    project: 'Toko Berkah',
    template: 'blank' as const,
    agent: 'Claude Code',
    branch: 'main',
    stack: ['React + Vite'],
    plan: { overview: '', criteria: [], requirements: [], flows: [], scope: [] },
    boardTasks: [],
    implementationTasks: [],
  }
  const before = specIdentityOf({
    ...base,
    screens: [],
    settings: createInitialDesignSettings('blank'),
  })
  const applied = applyDesignStarter([], 'umkm', 'append')
  const after = specIdentityOf({
    ...base,
    screens: applied.screens,
    settings: applied.settings!,
  })
  expect(after.ctxId).not.toBe(before.ctxId)
  expect(after.specDigest).not.toBe(before.specDigest)

  // A different starter (or a renamed starter screen) is a different spec.
  const booking = applyDesignStarter([], 'booking', 'append')
  const bookingIdentity = specIdentityOf({
    ...base,
    screens: booking.screens,
    settings: booking.settings!,
  })
  expect(bookingIdentity.specDigest).not.toBe(after.specDigest)
  const renamed = specIdentityOf({
    ...base,
    screens: applied.screens.map((s, i) =>
      i === 0 ? { ...s, name: 'Katalog Baru' } : s,
    ),
    settings: applied.settings!,
  })
  expect(renamed.specDigest).not.toBe(after.specDigest)

  const name = base.project
  const settings = applied.settings!
  const mutated = [{ ...applied.screens[0], starter: 'booking', variant: 'services' }, ...applied.screens.slice(1)]
  const parsed = parseProjectSnapshot(snapshotText(name, completeState(name, mutated, settings)))
  const imported = parsed.state[projectKey('screens', name)] as Screen[]
  expect(imported).toEqual(mutated)
  const changed = specIdentityOf({ ...base, settings, screens: imported })
  expect(changed.ctxId).not.toBe(after.ctxId)
  expect(changed.specDigest).not.toBe(after.specDigest)

  const { starter: _starter, variant: _variant, ...plain } = applied.screens[0]
  expect(specIdentityOf({ ...base, settings, screens: [plain, ...applied.screens.slice(1)] }).specDigest)
    .not.toBe(after.specDigest)
  const handoff = buildHandoff({ ...base, settings, screens: applied.screens })
  expect(handoff.design.screens[0]).toEqual(applied.screens[0])
  expect(validateHandoff(handoff).ok).toBe(true)
  handoff.design.screens = imported
  expect(validateHandoff(handoff).ok).toBe(false)
})

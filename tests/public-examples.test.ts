import { expect, test } from 'bun:test'
import { stages } from '../src/model'
import {
  EVIDENCE_LABELS,
  PUBLIC_EXAMPLES,
  ShareError,
  copyExampleToWorkspace,
  decodeExampleShare,
  earnedEvidenceLabels,
  encodeExampleShare,
  exampleRouteUrl,
  exampleShareUrl,
  getPublicExample,
  readPublicExampleRoute,
  uniqueCopyName,
  type ExampleCopyStorage,
  type PublicExample,
} from '../src/public-examples'
import { STORAGE_PREFIX, projectKey } from '../src/storage-keys'

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  const storage: ExampleCopyStorage & { map: Map<string, string> } = {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
  return storage
}

test('bundled examples cover all six stages in canonical order', () => {
  expect(PUBLIC_EXAMPLES.length).toBeGreaterThanOrEqual(2)
  expect(PUBLIC_EXAMPLES.length).toBeLessThanOrEqual(3)
  const slugs = new Set<string>()
  for (const example of PUBLIC_EXAMPLES) {
    expect(slugs.has(example.slug)).toBe(false)
    slugs.add(example.slug)
    expect(example.stages.map((stage) => stage.stage)).toEqual([...stages])
    for (const stage of example.stages) {
      expect(stage.items.length).toBeGreaterThanOrEqual(1)
      expect(stage.evidence.length).toBeGreaterThanOrEqual(1)
      for (const entry of stage.evidence) {
        expect(EVIDENCE_LABELS).toContain(entry.label)
        expect(entry.basis.length).toBeGreaterThan(0)
        expect(entry.limitation.length).toBeGreaterThan(0)
      }
    }
  }
})

test('fictional examples never claim verification or a live preview', () => {
  for (const example of PUBLIC_EXAMPLES) {
    const earned = earnedEvidenceLabels(example)
    // Nothing fictional was run, matched, verified, or deployed.
    expect(earned).not.toContain('Agent reported')
    expect(earned).not.toContain('Repo matched')
    expect(earned).not.toContain('Locally verified')
    expect(earned).not.toContain('Preview reachable')
    expect(earned).toContain('Simulated')
  }
  // The one GitHub observed entry is scoped to this repo's own
  // history and states what a merge does not prove.
  const dogfood = getPublicExample('dogfood-bikinpakeai')!
  const observed = dogfood.stages
    .flatMap((stage) => stage.evidence)
    .filter((entry) => entry.label === 'GitHub observed')
  expect(observed).toHaveLength(1)
  expect(observed[0].claim).toContain('#40')
  expect(observed[0].limitation).toContain('not that it is correct')
})

test('share encode/decode round-trips unicode and returns a frozen snapshot', () => {
  const example = PUBLIC_EXAMPLES[0]
  const encoded = encodeExampleShare(example)
  expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
  const decoded = decodeExampleShare(encoded)
  expect(decoded).toEqual(JSON.parse(JSON.stringify(example)))
  expect(Object.isFrozen(decoded)).toBe(true)
  expect(Object.isFrozen(decoded.stages)).toBe(true)
  expect(Object.isFrozen(decoded.stages[0].evidence[0])).toBe(true)
  // Mutating the snapshot is impossible, so a recipient cannot alter
  // the source example through the share view.
  expect(() => {
    ;(decoded as { title: string }).title = 'tampered'
  }).toThrow()
  expect(example.title).not.toBe('tampered')
})

test('share decode rejects tampered, mislabeled, and oversized payloads', () => {
  const example = JSON.parse(JSON.stringify(PUBLIC_EXAMPLES[0])) as PublicExample
  const encodeRaw = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

  // Unknown evidence label cannot be smuggled in.
  const badLabel = structuredClone(example)
  ;(badLabel.stages[0].evidence[0] as { label: string }).label = 'Verified!!'
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 1, kind: 'bikinbisa-example-share', example: badLabel })),
  ).toThrow(ShareError)

  // Stages out of canonical order are rejected.
  const reordered = structuredClone(example)
  ;[reordered.stages[0], reordered.stages[1]] = [reordered.stages[1], reordered.stages[0]]
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 1, kind: 'bikinbisa-example-share', example: reordered })),
  ).toThrow(ShareError)

  // Extra fields (smuggled state) are rejected.
  const smuggled = { ...structuredClone(example), secrets: { token: 'x' } }
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 1, kind: 'bikinbisa-example-share', example: smuggled })),
  ).toThrow(ShareError)

  // A forged KNOWN label is rejected too: shape-valid relabeling of a
  // Simulated entry to "Locally verified" must never render as earned
  // evidence (Dot PR #41 R1 P2-1). Share snapshots must match a
  // bundled canonical example exactly.
  const forged = structuredClone(example)
  forged.stages[4].evidence[0].label = 'Locally verified'
  forged.stages[4].evidence[0].claim = 'All checks passed.'
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 1, kind: 'bikinbisa-example-share', example: forged })),
  ).toThrow(/does not match a bundled public example/)
  const retitled = structuredClone(example)
  retitled.title = 'Totally verified clinic'
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 1, kind: 'bikinbisa-example-share', example: retitled })),
  ).toThrow(ShareError)
  // Encoding refuses non-canonical content as well, so we never mint
  // a link our decoder rejects.
  expect(() => encodeExampleShare(forged)).toThrow(ShareError)

  expect(() => decodeExampleShare('!!!not-base64!!!')).toThrow(ShareError)
  expect(() => decodeExampleShare('a'.repeat(64 * 1024 + 1))).toThrow(ShareError)
  expect(() =>
    decodeExampleShare(encodeRaw({ v: 2, kind: 'bikinbisa-example-share', example })),
  ).toThrow(ShareError)
})

test('routes parse gallery, static example, share snapshot, and invalid links', () => {
  expect(readPublicExampleRoute('?view=examples', '')).toEqual({ kind: 'gallery' })
  const staticRoute = readPublicExampleRoute(
    '?view=example&example=warung-stok-kasir',
    '',
  )
  expect(staticRoute?.kind).toBe('example')
  if (staticRoute?.kind === 'example') {
    expect(staticRoute.source).toBe('static')
    expect(staticRoute.example.slug).toBe('warung-stok-kasir')
  }
  expect(readPublicExampleRoute('?view=example&example=nope', '')?.kind).toBe('invalid')
  const shareUrl = exampleShareUrl('https://example.test/app?x=1', PUBLIC_EXAMPLES[1])
  const parsed = new URL(shareUrl)
  const shareRoute = readPublicExampleRoute(parsed.search, parsed.hash)
  expect(shareRoute?.kind).toBe('example')
  if (shareRoute?.kind === 'example') expect(shareRoute.source).toBe('share')
  expect(readPublicExampleRoute('?view=share', '#garbage!!')?.kind).toBe('invalid')
  expect(readPublicExampleRoute('', '')).toBeNull()
  expect(exampleRouteUrl('https://example.test/app', 'a-b')).toBe(
    'https://example.test/app?view=example&example=a-b',
  )
})

test('copy creates a new local project and never mutates the example', () => {
  const example = PUBLIC_EXAMPLES[1]
  const before = JSON.stringify(example)
  const storage = memoryStorage({
    [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Existing']),
    [`${STORAGE_PREFIX}project-templates`]: JSON.stringify({ Existing: 'clinic' }),
  })
  const { name } = copyExampleToWorkspace(storage, example)
  expect(name).toContain('(copy)')
  expect(JSON.stringify(example)).toBe(before)

  const projects = JSON.parse(storage.map.get(`${STORAGE_PREFIX}projects`)!)
  expect(projects).toEqual(['Existing', name])
  expect(JSON.parse(storage.map.get(`${STORAGE_PREFIX}active-project`)!)).toBe(name)
  const templates = JSON.parse(storage.map.get(`${STORAGE_PREFIX}project-templates`)!)
  expect(templates[name]).toBe('blank')
  expect(templates.Existing).toBe('clinic')

  const plan = JSON.parse(
    storage.map.get(`${STORAGE_PREFIX}${projectKey('product-plan', name)}`)!,
  )
  expect(plan.overview).toContain('not verification for this copy')
  expect(plan.requirements.length).toBeGreaterThan(0)
  expect(plan.criteria.length).toBeGreaterThan(0)
  const board = JSON.parse(
    storage.map.get(`${STORAGE_PREFIX}${projectKey('task-board', name)}`)!,
  )
  expect(board.length).toBeGreaterThan(0)
  expect(board.every((task: { status: string }) => task.status === 'todo')).toBe(true)

  // Editing the copy cannot reach back into the frozen example.
  plan.requirements[0].text = 'changed by owner'
  expect(JSON.stringify(example)).toBe(before)

  // A second copy gets its own project instead of overwriting.
  const second = copyExampleToWorkspace(storage, example)
  expect(second.name).not.toBe(name)
  expect(JSON.parse(storage.map.get(`${STORAGE_PREFIX}projects`)!)).toHaveLength(3)
})

test('copy refuses to overwrite an unreadable registry', () => {
  const storage = memoryStorage({
    [`${STORAGE_PREFIX}projects`]: '{corrupt',
  })
  expect(() => copyExampleToWorkspace(storage, PUBLIC_EXAMPLES[0])).toThrow(
    /unreadable/,
  )
  // Nothing was written.
  expect([...storage.map.keys()]).toEqual([`${STORAGE_PREFIX}projects`])
})

test('copy failure at any write restores the exact pre-copy state', () => {
  // Dot PR #41 R1 P2-2: quota failure on the final active-project
  // write used to leave the new project registered with seeds deleted.
  const initial = {
    [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Existing']),
    [`${STORAGE_PREFIX}project-templates`]: JSON.stringify({ Existing: 'clinic' }),
    [`${STORAGE_PREFIX}active-project`]: JSON.stringify('Existing'),
  }
  // Count writes with a clean run, then fail each position in turn.
  const probe = memoryStorage({ ...initial })
  let writeCount = 0
  const counting: ExampleCopyStorage = {
    getItem: probe.getItem,
    setItem: (key, value) => {
      writeCount++
      probe.setItem(key, value)
    },
    removeItem: probe.removeItem,
  }
  copyExampleToWorkspace(counting, PUBLIC_EXAMPLES[0])
  expect(writeCount).toBeGreaterThan(3)

  for (let failAt = 1; failAt <= writeCount; failAt++) {
    const storage = memoryStorage({ ...initial })
    let seen = 0
    const failing: ExampleCopyStorage = {
      getItem: storage.getItem,
      setItem: (key, value) => {
        seen++
        if (seen === failAt) throw new Error('QuotaExceededError')
        storage.setItem(key, value)
      },
      removeItem: storage.removeItem,
    }
    expect(() => copyExampleToWorkspace(failing, PUBLIC_EXAMPLES[0])).toThrow(
      'QuotaExceededError',
    )
    expect(Object.fromEntries(storage.map)).toEqual(initial)
  }
})

test('unique copy names respect the 50 character project limit', () => {
  const long = 'x'.repeat(80)
  const first = uniqueCopyName(long, [])
  expect(first.length).toBeLessThanOrEqual(50)
  const second = uniqueCopyName(long, [first])
  expect(second).not.toBe(first)
  expect(second.length).toBeLessThanOrEqual(50)
})

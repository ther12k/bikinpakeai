import { expect, test } from 'bun:test'
import { HONO_SQLITE_PRESET, STACK_OFFERS, recommendOffer } from '../src/stack-offers'

const expectedStatuses = {
  'hostinger-free-hono-sqlite': 'recommended',
  'cloudflare-workers-d1': 'recommended',
  'vercel-hobby-external-db': 'conditional',
  'railway-free-volume': 'conditional',
  'netlify-free-credits': 'conditional',
  'render-free': 'excluded',
  koyeb: 'excluded',
} as const

function offerById(id: keyof typeof expectedStatuses) {
  const offer = STACK_OFFERS.find((offer) => offer.id === id)
  if (!offer) throw new Error(`Missing offer: ${id}`)
  return offer
}

test('catalog has exactly the seven unique offers with their intended statuses', () => {
  const ids = STACK_OFFERS.map((offer) => offer.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(Object.fromEntries(STACK_OFFERS.map(({ id, status }) => [id, status]))).toEqual(expectedStatuses)
})

test('each offer has the verification date and at least one HTTPS source', () => {
  for (const { verifiedAt, sources } of STACK_OFFERS) {
    expect(verifiedAt).toBe('2026-12-24')
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources) expect(new URL(source).protocol).toBe('https:')
  }
})

test('Hostinger does not claim verified SQLite persistence', () => {
  expect(offerById('hostinger-free-hono-sqlite').persistence).toMatch(/not proven|unverified/i)
  expect(HONO_SQLITE_PRESET.persistenceVerified).toBe(false)
})

test('Vercel Hobby is explicitly non-commercial', () => {
  expect(offerById('vercel-hobby-external-db').commercial).toContain('non-commercial')
})

test('each app type recommends its intended eligible catalog offer', () => {
  const expected = [
    ['crud-internal', 'hostinger-free-hono-sqlite'],
    ['commercial-api', 'cloudflare-workers-d1'],
    ['personal-site', 'vercel-hobby-external-db'],
    ['container-sqlite', 'railway-free-volume'],
  ] as const
  for (const [appType, id] of expected) {
    const recommended = recommendOffer(appType)
    expect(recommended).toBe(offerById(id))
    expect(recommended.status).not.toBe('excluded')
  }
})

test('Hostinger preset sets the Hono entry, runtime, and required SQLite pragmas', () => {
  expect(HONO_SQLITE_PRESET).toMatchObject({
    framework: 'Hono',
    runtime: 'Bun',
    entry: 'src/server.js',
    buildCommand: null,
    deploySource: 'GitHub',
  })
  const pragmas = HONO_SQLITE_PRESET.sqlitePragmas
  expect(pragmas).toContain('journal_mode = WAL')
  expect(pragmas).toContain('synchronous = FULL')
  expect(pragmas).toContain('foreign_keys = ON')
  expect(pragmas.some((setting) => /^busy_timeout = [1-9]\d*$/.test(setting))).toBe(true)
})

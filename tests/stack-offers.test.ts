import { expect, test } from 'bun:test'
import { HONO_SQLITE_PRESET, STACK_OFFERS, recommendOffer } from '../src/stack-offers'

const expectedOffers = {
  'hostinger-free-hono-sqlite': { status: 'recommended', hostname: 'www.hostinger.com' },
  'cloudflare-workers-d1': { status: 'recommended', hostname: 'developers.cloudflare.com' },
  'vercel-hobby-external-db': { status: 'conditional', hostname: 'vercel.com' },
  'railway-free-volume': { status: 'conditional', hostname: 'docs.railway.com' },
  'netlify-free-credits': { status: 'conditional', hostname: 'docs.netlify.com' },
  'render-free': { status: 'excluded', hostname: 'render.com' },
  koyeb: { status: 'excluded', hostname: 'www.koyeb.com' },
} as const

type OfferId = keyof typeof expectedOffers
const expectedIds = Object.keys(expectedOffers) as OfferId[]

function offerById(id: OfferId) {
  const offer = STACK_OFFERS.find((offer) => offer.id === id)
  if (!offer) throw new Error(`Missing offer: ${id}`)
  return offer
}

test('catalog has exactly the seven unique offers with their intended statuses', () => {
  const ids = STACK_OFFERS.map((offer) => offer.id)
  expect(ids.sort()).toEqual([...expectedIds].sort())
  for (const id of expectedIds) expect(offerById(id).status).toBe(expectedOffers[id].status)
})

test('each offer has the verification date and HTTPS sources on its official hostname', () => {
  for (const id of expectedIds) {
    const { verifiedAt, sources } = offerById(id)
    expect(verifiedAt).toBe('2026-12-24')
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources) {
      const url = new URL(source)
      expect(url.protocol).toBe('https:')
      expect(url.hostname).toBe(expectedOffers[id].hostname)
    }
  }
})

test('every offer states its eligibility', () => {
  for (const id of expectedIds) expect(offerById(id).eligibility.trim().length).toBeGreaterThan(0)
})

test('Hostinger Free discloses account restrictions, expiry, and the no-card claim', () => {
  const { bestFor, eligibility, limits, card } = offerById('hostinger-free-hono-sqlite')
  expect(bestFor).toContain('if the account is eligible for Free')
  expect(eligibility).toContain('Only some accounts qualify.')
  expect(eligibility).toContain('Accounts that already have any hosting plan are excluded.')
  expect(eligibility).toContain('One free claim per account.')
  expect(eligibility).toContain('Verify eligibility before planning to use this offer.')
  expect(limits.some((limit) => limit.includes('The free website goes offline after 12 months unless upgraded.'))).toBe(true)
  expect(card).toBe('No card required per official page; recheck at claim.')
})

test('Hostinger does not claim verified SQLite persistence', () => {
  const { persistence } = offerById('hostinger-free-hono-sqlite')
  expect(persistence).toContain('SQLite persistence across redeploy is NOT proven.')
  expect(persistence).not.toMatch(/guaranteed/i)
  expect(HONO_SQLITE_PRESET.persistenceVerified).toBe(false)
  expect(HONO_SQLITE_PRESET.localPersistenceVerified).toBe(true)
  expect(HONO_SQLITE_PRESET.templatePath).toBe('examples/template-hono-sqlite')
})

test('Hostinger preset and card require operator-only setup before public access', () => {
  const installerLock = 'Restrict initial setup to the operator over HTTPS before opening the app publicly. Otherwise, the first visitor could become admin. Once the operator sets the admin password, setup closes.'
  expect(HONO_SQLITE_PRESET.installerLock).toBe(installerLock)
  expect(offerById('hostinger-free-hono-sqlite').limits).toContain(installerLock)
})

test('Vercel Hobby is explicitly non-commercial', () => {
  expect(offerById('vercel-hobby-external-db').commercial).toBe('Personal or non-commercial use only. Paid client or commercial work needs Pro.')
})

test('Netlify Free exhausting the 300 shared credits pauses all projects sharing the balance', () => {
  const { limits, sleep, sources } = offerById('netlify-free-credits')
  expect(limits).toContain('300 credits/month hard limit shared across the team. No recharge on Free. When the shared balance runs out, all projects sharing it pause.')
  expect(sleep).toBe('All projects sharing the team’s credit balance pause when it is exhausted.')
  expect(sources).toContain('https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/')
})

test('Cloudflare only exempts requests served directly by the static asset handler', () => {
  expect(offerById('cloudflare-workers-d1').limits).toContain('Requests served directly by the static asset handler are free and unlimited. Asset requests routed through a Worker (e.g. run_worker_first) count against the Worker request quota.')
})

test('each app type maps to its intended candidate, never to an excluded offer', () => {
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

test('recommendOffer refuses to return a mapped offer that becomes excluded', () => {
  const offer = offerById('hostinger-free-hono-sqlite')
  const originalStatus = offer.status
  try {
    offer.status = 'excluded'
    expect(() => recommendOffer('crud-internal')).toThrow('No eligible offer for crud-internal')
  } finally {
    offer.status = originalStatus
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

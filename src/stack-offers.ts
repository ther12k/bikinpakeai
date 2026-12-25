// Limits verified 2026-12-24. Vendor terms change; re-verify before deploy.
// This catalog does not deploy, spend money, or handle credentials.
export const STACK_OFFERS_VERIFIED_AT = '2026-12-24'

export type StackOffer = {
  id: string
  name: string
  stack: string
  status: 'recommended' | 'conditional' | 'excluded'
  bestFor: string
  eligibility: string
  limits: string[]
  commercial: string
  sleep: string
  persistence: string
  backup: string
  card: string
  verifiedAt: typeof STACK_OFFERS_VERIFIED_AT
  sources: string[]
}

export const HONO_SQLITE_PRESET = {
  framework: 'Hono',
  runtime: 'Bun',
  entry: 'src/server.js',
  buildCommand: null,
  deploySource: 'GitHub',
  installerLock: 'Restrict initial setup to the operator over HTTPS before opening the app publicly. Otherwise, the first visitor could become admin. Once the operator sets the admin password, setup closes.',
  sqlitePragmas: ['journal_mode = WAL', 'synchronous = FULL', 'foreign_keys = ON', 'busy_timeout = 5000'],
  migrations: 'Apply numbered migrations in order and record applied versions.',
  backup: 'Use VACUUM INTO and export the backup off-host.',
  templatePath: 'examples/template-hono-sqlite',
  localPersistenceVerified: true,
  persistenceVerified: false,
} as const

const verifyCommercial = 'Not stated here — check the plan terms before commercial use.'
const verifyCard = 'Not stated here — verify at claim.'
const externalBackup = 'Use the external database’s backup or export options; verify them separately.'

export const STACK_OFFERS: StackOffer[] = [
  {
    id: 'hostinger-free-hono-sqlite',
    name: 'Hostinger Free',
    stack: 'Hono + Bun + bun:sqlite',
    status: 'recommended',
    bestFor: 'Small fullstack CRUD apps and internal tools, if the account is eligible for Free.',
    eligibility: 'Only some accounts qualify. Accounts that already have any hosting plan are excluded. One free claim per account. Verify eligibility before planning to use this offer.',
    limits: [
      '1 website, 1 CPU, 512 MB RAM, 1 GB storage, and 20 entry processes.',
      'The free website goes offline after 12 months unless upgraded. Do not assume MySQL, cron, or managed backups on Free.',
      `Preset: ${HONO_SQLITE_PRESET.framework}, runtime ${HONO_SQLITE_PRESET.runtime}, entry ${HONO_SQLITE_PRESET.entry}, no build step, deploy from ${HONO_SQLITE_PRESET.deploySource}.`,
      HONO_SQLITE_PRESET.installerLock,
      `SQLite app settings: ${HONO_SQLITE_PRESET.sqlitePragmas.join(', ')}. ${HONO_SQLITE_PRESET.migrations}`,
      'Deploy/runtime and the installer page were proven on PerpusKu on 2026-12-23.',
      `Copyable template: ${HONO_SQLITE_PRESET.templatePath}. Local restart and VACUUM INTO backup-restore are test-proven; Hostinger redeploy persistence is not.`,
    ],
    commercial: verifyCommercial,
    sleep: 'Sleeps after 7 days without visitors. Wake or keep active in the dashboard.',
    persistence: 'SQLite persistence across redeploy is NOT proven. Verify the persistent data directory before trusting real data; export backups off-host and use an external DB or VPS if persistence fails.',
    backup: HONO_SQLITE_PRESET.backup,
    card: 'No card required per official page; recheck at claim.',
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: ['https://www.hostinger.com/support/hostinger-free-plan-limits-and-whats-included/'],
  },
  {
    id: 'cloudflare-workers-d1',
    name: 'Cloudflare Workers + D1',
    stack: 'Hono on Workers + D1 (managed SQLite)',
    status: 'recommended',
    bestFor: 'Small commercial APIs and edge apps.',
    eligibility: 'Available on Workers Free with D1 Free limits.',
    limits: [
      '100,000 requests/day account-wide, resetting at 00:00 UTC.',
      '10 ms CPU per invocation and 128 MB memory.',
      'D1 Free: 5 GB total, 500 MB per database, 5M rows read and 100k rows written per day.',
      'Requests served directly by the static asset handler are free and unlimited. Asset requests routed through a Worker (e.g. run_worker_first) count against the Worker request quota.',
    ],
    commercial: 'Commercial use is allowed on Free.',
    sleep: 'No sleep (edge).',
    persistence: 'Managed D1.',
    backup: 'Verify export and Time Travel options in the D1 docs.',
    card: 'No card required for the free plan.',
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: [
      'https://developers.cloudflare.com/workers/platform/limits/',
      'https://developers.cloudflare.com/workers/platform/pricing',
    ],
  },
  {
    id: 'vercel-hobby-external-db',
    name: 'Vercel Hobby + external DB',
    stack: 'Next.js / React + Turso or Neon',
    status: 'conditional',
    bestFor: 'Personal sites and non-commercial projects only.',
    eligibility: 'Hobby is for personal or non-commercial use only.',
    limits: ['Hobby is free. Approximate limits from the pricing docs: 100 GB fast data transfer and 1M CDN requests per month.'],
    commercial: 'Personal or non-commercial use only. Paid client or commercial work needs Pro.',
    sleep: 'No sleep for the static/functions model.',
    persistence: 'External database only; no local SQLite file.',
    backup: externalBackup,
    card: verifyCard,
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: ['https://vercel.com/pricing'],
  },
  {
    id: 'railway-free-volume',
    name: 'Railway Free + volume',
    stack: 'Container + SQLite on a volume',
    status: 'conditional',
    bestFor: 'Small containerized apps that can stay within the monthly credit.',
    eligibility: 'Railway Free includes monthly usage credit; the new-account trial is separate.',
    limits: [
      '$5 usage credit per month, no rollover. Services stop when credit runs out until the next cycle.',
      '1 project with up to 3 services; 1 vCPU and 0.5 GB RAM per service; 1 volume of 0.5 GB.',
      'New accounts get a 30-day trial with a one-time $5 credit and higher limits.',
    ],
    commercial: verifyCommercial,
    sleep: 'Services sleep when idle.',
    persistence: 'A SQLite file can live on the 0.5 GB volume within the usage credit.',
    backup: 'Export and keep your own backup.',
    card: 'No card required for the free plan.',
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: [
      'https://docs.railway.com/pricing/free-plan',
      'https://docs.railway.com/pricing/plans',
    ],
  },
  {
    id: 'netlify-free-credits',
    name: 'Netlify Free (credits)',
    stack: 'Static site / functions + external DB if needed',
    status: 'conditional',
    bestFor: 'Small static sites or functions with low usage.',
    eligibility: 'Available on the credit-based Free plan; credits are shared across the team.',
    limits: [
      '300 credits/month hard limit shared across the team. No recharge on Free. When the shared balance runs out, all projects sharing it pause.',
      'Production deploy: 15 credits. Bandwidth: 20 credits/GB.',
      'Web requests: 2 credits/10k. Compute: 10 credits/GB-hour.',
    ],
    commercial: 'Commercial use is allowed on Free.',
    sleep: 'All projects sharing the team’s credit balance pause when it is exhausted.',
    persistence: 'Functions are ephemeral; use an external DB, not a local SQLite file.',
    backup: externalBackup,
    card: verifyCard,
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: [
      'https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/',
      'https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/',
    ],
  },
  {
    id: 'render-free',
    name: 'Render Free',
    stack: 'Free web service (external DB only)',
    status: 'excluded',
    bestFor: 'Not offered here for local SQLite. Consider only with an external DB.',
    eligibility: 'Excluded for local SQLite because the free filesystem is ephemeral.',
    limits: [
      '750 free instance hours per workspace per month.',
      'Persistent disks are paid only. Free Postgres expires after 30 days.',
    ],
    commercial: verifyCommercial,
    sleep: 'Spins down after 15 minutes idle; takes about 1 minute to wake.',
    persistence: 'Ephemeral filesystem: files are lost on redeploy, restart, or spin-down.',
    backup: externalBackup,
    card: verifyCard,
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: ['https://render.com/docs/faq'],
  },
  {
    id: 'koyeb',
    name: 'Koyeb',
    stack: 'App hosting (no Starter plan for new signups)',
    status: 'excluded',
    bestFor: 'Not an option for new users looking for free hosting.',
    eligibility: 'Starter is closed to new signups; only existing Starter organizations are grandfathered.',
    limits: [
      'Starter was removed for new signups in the February 2026 Mistral AI transition.',
      'New users start on Pro ($29/month and up). Existing Starter organizations are grandfathered.',
    ],
    commercial: 'Not applicable to a new free signup.',
    sleep: 'Not applicable to a new free signup.',
    persistence: 'Not applicable to a new free signup.',
    backup: 'Not applicable to a new free signup.',
    card: verifyCard,
    verifiedAt: STACK_OFFERS_VERIFIED_AT,
    sources: ['https://www.koyeb.com/blog/koyeb-is-joining-mistral-ai-to-build-the-future-of-ai-infrastructure'],
  },
]

type AppType = 'crud-internal' | 'commercial-api' | 'personal-site' | 'container-sqlite'

const offerByApp: Record<AppType, string> = {
  'crud-internal': 'hostinger-free-hono-sqlite',
  'commercial-api': 'cloudflare-workers-d1',
  'personal-site': 'vercel-hobby-external-db',
  'container-sqlite': 'railway-free-volume',
}

// Looks up a candidate by app type; verify eligibility before relying on it.
export function recommendOffer(appType: AppType): StackOffer {
  const offer = STACK_OFFERS.find(({ id }) => id === offerByApp[appType])
  if (!offer || offer.status === 'excluded') throw new Error(`No eligible offer for ${appType}`)
  return offer
}

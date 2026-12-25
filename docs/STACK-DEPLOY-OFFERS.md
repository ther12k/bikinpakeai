# Free stack & deploy offers

Limits verified **2026-12-24** against the official sources below. Vendor plans and terms can change; re-verify limits, commercial eligibility, and card requirements before claiming a plan or deploying. This catalog is guidance only: it does not deploy, spend money, or collect credentials.

| Offer | Status and fit | Free limits and operational caveats |
| --- | --- | --- |
| [Hostinger Free][hostinger] — Hono + Bun + `bun:sqlite` | **Recommended** for eligible small fullstack CRUD apps and internal tools. Only some accounts qualify; accounts that already have any hosting plan are excluded. One free claim per account. | 1 website, 1 CPU, 512 MB RAM, 1 GB storage, 20 entry processes. The free website goes offline after 12 months unless upgraded. Sleeps after 7 days without visitors; wake or keep active in the dashboard. No MySQL, cron, or managed backups assumed. Check commercial terms. No card required per the official page; recheck at claim. **SQLite persistence across redeploy is NOT proven.** |
| Cloudflare Workers + D1 — Hono on Workers with managed SQLite | **Recommended** for small commercial APIs and edge apps | Commercial use allowed, no card, no edge sleep. [Workers limits][workers-limits]: 100,000 requests/day account-wide (reset 00:00 UTC), 10 ms CPU/invocation, 128 MB memory. [Pricing][workers-pricing]: requests served directly by the static asset handler are free and unlimited; asset requests routed through a Worker (e.g. `run_worker_first`) count against the Worker request quota. D1 Free: 5 GB total, 500 MB per DB, 5M rows read and 100k rows written per day. Verify export/Time Travel in the D1 docs. |
| [Vercel Hobby][vercel] — Next.js / React + Turso or Neon | **Conditional**: personal or non-commercial only; paid client or commercial work requires Pro | Hobby is free. Approximate limits from pricing docs: 100 GB fast data transfer and 1M CDN requests/month. No sleep for the static/functions model. Use an external database, not a local SQLite file. |
| Railway Free — container + SQLite volume | **Conditional**: small container app that fits the credit | [$5/month usage credit][railway-free], no card or rollover; services sleep when idle and stop when credit is exhausted until the next cycle. [Plan limits][railway-plans]: 1 project, up to 3 services, 1 vCPU and 0.5 GB RAM per service, 1 volume (0.5 GB). Keep SQLite on the volume and export your own backup. New accounts have a one-time $5 trial (30 days, higher limits). |
| [Netlify Free][netlify] — static/functions | **Conditional**: small sites/functions; commercial use allowed | Hard cap of 300 credits/month [shared across the team][netlify-shared-credits], with no recharge on Free. When the shared balance runs out, all projects sharing it pause, not just the one that used the credits. Production deploy 15 credits, bandwidth 20 credits/GB, web requests 2 credits/10k, compute 10 credits/GB-hour. Functions are ephemeral; use an external database, not local SQLite. |
| [Render Free][render] — web service | **Excluded** for local SQLite; external DB only, outside this offer | Spins down after 15 min idle (~1 min to wake). 750 free instance hours/workspace/month. Files lost on redeploy, restart or spin-down; persistent disks are paid only. Free Postgres expires after 30 days. |
| [Koyeb][koyeb] — app hosting | **Excluded** for new free users | Starter removed for new signups in the February 2026 Mistral AI transition; new users start on Pro ($29/month and up). Existing Starter orgs are grandfathered. |

### Recommended candidates by app type

`recommendOffer` looks up a candidate by app type. Verify eligibility for the account before planning around the offer; a recommendation does not confirm that the account qualifies.

- `crud-internal` → **Hostinger Free** with Hono + Bun + `bun:sqlite`, if the account qualifies. Verify that the data directory survives the app lifecycle below before storing real data. Plan for the free website to go offline after 12 months unless upgraded.
- `commercial-api` → **Cloudflare Workers + D1**, if Workers and D1 quotas fit.
- `personal-site` → **Vercel Hobby + external DB**, for personal or non-commercial use only.
- `container-sqlite` → **Railway Free + volume**, if the data fits the volume and the workload stays within credit.

## Hostinger Hono + SQLite handoff template

PerpusKu proved the deploy/runtime and installer page on **2026-12-23**. It did **not** prove SQLite persistence across redeploy. A copyable implementation now lives in [`examples/template-hono-sqlite`](../examples/template-hono-sqlite/README.md): local process-restart persistence and `VACUUM INTO` backup-restore are test-proven, while Hostinger redeploy persistence remains unproven. The snippets below explain the generated-app pattern.

| Preset setting | Value |
| --- | --- |
| Framework preset | Hono |
| Runtime | Bun |
| Entry | `src/server.js` |
| Build command | None |
| Deploy source | GitHub |
| First open | Restrict setup to the operator over HTTPS before opening the app publicly so the first visitor cannot claim admin. Setup closes once the operator sets the admin password. |

### `src/server.js` skeleton

Add `hono` to the generated app's dependencies, not to the bikinpakeai UI. SQLite is provided by Bun. `APP_DATA_DIR` is an app-level setting, not a Hostinger-provided path: configure an existing, private, writable absolute directory and verify it below. Do not fall back to the checkout or a temporary directory.

```js
import { Hono } from 'hono'
import { Database } from 'bun:sqlite'
import { isAbsolute, join } from 'node:path'

const dataDir = Bun.env.APP_DATA_DIR
if (!dataDir || !isAbsolute(dataDir)) {
  throw new Error('Set APP_DATA_DIR to a private absolute data directory')
}

const db = new Database(join(dataDir, 'app.sqlite'), { create: true })
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA synchronous = FULL')
db.exec('PRAGMA foreign_keys = ON')
db.exec('PRAGMA busy_timeout = 5000')

// Run migrations before serving requests. Mount the protected installer
// and application routes here; this skeleton only exposes a health route.
const app = new Hono()
app.get('/health', (c) => c.text('ok'))

export default { port: Number(Bun.env.PORT ?? 3000), fetch: app.fetch }
```

### Numbered migrations

Apply in version order and record each version in the same transaction as its schema change. Keep published migrations unchanged. An immediate transaction keeps two app starts from applying the same version concurrently. Insert the following after the pragmas, before serving requests:

```js
db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`)

const migrations = [
  [1, `CREATE TABLE admin_setup (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT NOT NULL
  )`],
]
const hasVersion = db.query('SELECT 1 FROM schema_migrations WHERE version = ?')
const recordVersion = db.query('INSERT INTO schema_migrations (version) VALUES (?)')

const migrate = db.transaction(() => {
  for (const [version, sql] of migrations) {
    if (hasVersion.get(version)) continue
    db.exec(sql)
    recordVersion.run(version)
  }
})
migrate.immediate()
```

### First-open installer lock

1. Restrict initial setup to the operator over HTTPS **before** opening the app publicly. An unrestricted first-visitor form lets the wrong person claim the app. Gate both the form and its submission, and block normal app use until setup completes.
2. Validate the password, then use a password hashing library/runtime API (e.g. Bun's `Bun.password.hash` with Argon2id, or a salted scrypt password hash). Persist only the encoded hash with its parameters and salt. Never store or log plaintext passwords.
3. Use the single `admin_setup` row as the durable lock. Insert `id = 1` and the hash atomically; a competing submission must fail on the existing key, never overwrite the row. The installer stops serving the form and rejects further submissions once the row exists. Don't keep the lock only in memory. If an initialized database disappears, recover it offline; don't reopen setup on a publicly reachable app.

### Backup and export

Run outside a transaction. Use a new absolute filename in a private backup location, chosen by the operator, not supplied by a public request:

```js
// backupPath is a new, unused absolute path in a private backup directory.
db.query('VACUUM INTO ?').run(backupPath)
```

Export the snapshot off-host and verify a restore with a test copy. Do not rely on a file left on the same host as your only backup or copy just the live main database file in WAL mode. No managed backup or cron is assumed on this plan.

### Verify persistence before adding any real data

- [ ] With only disposable data, record the configured absolute data directory. Insert a uniquely identifiable test row and read it back through the app. Complete setup with a test admin and confirm the installer is closed.
- [ ] Redeploy with the same directory configured. Check that the original row (not a seed row) and installer lock survived.
- [ ] Restart and check again. Verify again after a sleep/wake cycle; each check must read the original row from the configured directory and confirm setup is still closed.
- [ ] Export a backup off-host and restore it into a separate test location. Confirm the test row and lock are present.
- [ ] If a lifecycle check is untested or the row or lock is lost, don't trust that directory with real data. Keep an off-host export and use an external DB or VPS instead.

[hostinger]: https://www.hostinger.com/support/hostinger-free-plan-limits-and-whats-included/
[workers-limits]: https://developers.cloudflare.com/workers/platform/limits/
[workers-pricing]: https://developers.cloudflare.com/workers/platform/pricing
[vercel]: https://vercel.com/pricing
[railway-free]: https://docs.railway.com/pricing/free-plan
[railway-plans]: https://docs.railway.com/pricing/plans
[netlify]: https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
[netlify-shared-credits]: https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/
[render]: https://render.com/docs/faq
[koyeb]: https://www.koyeb.com/blog/koyeb-is-joining-mistral-ai-to-build-the-future-of-ai-infrastructure

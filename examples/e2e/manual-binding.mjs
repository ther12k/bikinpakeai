// Manual (no bridge/provider/account) handoff -> result binding proof.
//
// Two distinguishable projects share one browser profile. Project A's
// exported handoff identity is the independent oracle for its result:
// importing that result while project B is active must reject without
// touching B; importing it in A must attach as Agent reported (never
// Repo matched / Locally verified), survive malformed + identity-
// mismatch re-imports unchanged, land in the real IndexedDB store
// (polled until the stored record matches, never a fixed sleep),
// persist across a fresh reload, and be restored from IndexedDB
// alone after the whole localStorage cache is evicted.
//
// Usage: bun run build && bun run e2e:manual
// Overrides: E2E_REPO, E2E_OUTPUT_DIR, E2E_CHROMIUM_PATH, E2E_SKIP_SHOTS=1
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = process.env.E2E_REPO ? path.resolve(process.env.E2E_REPO) : path.resolve(here, '..', '..')
const outputDir = process.env.E2E_OUTPUT_DIR
  ? path.resolve(process.env.E2E_OUTPUT_DIR)
  : path.join(here, 'output')
const skipShots = process.env.E2E_SKIP_SHOTS === '1'
fs.mkdirSync(outputDir, { recursive: true })

const artifact = path.join(repo, 'dist/index.html')
if (!fs.existsSync(artifact)) {
  console.error(`Missing ${artifact} — run "bun run build" first.`)
  process.exit(2)
}

const PROJECT_A = 'Manual Binding Alpha'
const PROJECT_B = 'Manual Binding Beta'
const AGENT = 'manual-binding-fixture'
const SUMMARY = 'Alpha-only result summary 7f3a'
const HEAD = '0123456789abcdef0123456789abcdef01234567'

const checks = []
const record = (name, pass, note) => {
  checks.push({ name, pass: Boolean(pass), note })
  console.log(pass ? 'PASS' : 'FAIL', name, note)
}

function chromiumPath() {
  if (process.env.E2E_CHROMIUM_PATH) return process.env.E2E_CHROMIUM_PATH
  try {
    const p = chromium.executablePath()
    if (p && fs.existsSync(p)) return p
  } catch { /* fall through to cache scan */ }
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  if (fs.existsSync(cache)) {
    for (const entry of fs.readdirSync(cache).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const candidate = path.join(cache, entry, rel)
        if (entry.startsWith('chromium') && fs.existsSync(candidate)) return candidate
      }
    }
  }
  return undefined
}

// Serve only the shipped single-file artifact on loopback. No bridge is
// started: this scenario proves the Manual path needs none.
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url?.startsWith('/?')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(fs.readFileSync(artifact))
  } else {
    res.writeHead(404)
    res.end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

let browser
const pageErrors = []
try {
  browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--no-sandbox'] })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGEERROR', e.message) })

  const storedResult = (project, target = page) => target.evaluate((name) => {
    const key = `studio-v1:p:${name.length}:${name}:imported-result`
    const raw = localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  }, project)

  // Read the real IndexedDB project store (src/project-store.ts:
  // DB `bikinpakeai-v2`, full record in `workspace`, imported result
  // mirrored in `runs`, name -> UUID in `meta`/`registry`). Returns a
  // serializable summary only; a missing DB/store is reported, never
  // silently treated as an empty-but-valid store.
  const indexedDbSnapshot = () => page.evaluate(async () => {
    const summarizeResult = (result) => (result == null ? null : {
      ctxId: result.ctxId ?? null,
      runId: result.run?.runId ?? null,
      summary: result.summary ?? null,
    })
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('bikinpakeai-v2')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      // No onupgradeneeded handler: opening must never create or
      // reshape the app's database from the test.
    })
    try {
      const stores = [...db.objectStoreNames]
      for (const required of ['workspace', 'runs', 'meta']) {
        if (!stores.includes(required)) return { error: `missing object store ${required}`, stores }
      }
      const readAll = (store) => new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly')
        const keysRequest = tx.objectStore(store).getAllKeys()
        const valuesRequest = tx.objectStore(store).getAll()
        tx.oncomplete = () => resolve(keysRequest.result.map((key, i) => [key, valuesRequest.result[i]]))
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error(`IndexedDB ${store} read aborted`))
      })
      const [workspace, runs, meta] = await Promise.all([
        readAll('workspace'), readAll('runs'), readAll('meta'),
      ])
      const registry = meta.find(([key]) => key === 'registry')?.[1] ?? null
      const runsById = new Map(runs)
      return {
        error: null,
        stores,
        registryByName: registry?.byName ?? null,
        projects: workspace.map(([key, record]) => ({
          key,
          projectId: record?.projectId ?? null,
          name: record?.name ?? null,
          importedResult: summarizeResult(record?.state?.['imported-result']),
          runsResult: summarizeResult(runsById.get(key)),
        })),
      }
    } finally {
      db.close()
    }
  }).catch((error) => ({ error: String(error?.message ?? error), stores: [], registryByName: null, projects: [] }))

  // Poll IndexedDB until project A's imported result has actually
  // landed there (workspace record + runs mirror + registry mapping,
  // pending-sync intent settled, project B still result-free). This
  // replaces any fixed sleep: the reload below is gated on the
  // durable write itself, and a write-through regression times out
  // here instead of passing on the localStorage cache alone.
  async function pollIndexedDbResult(timeoutMs = 15000) {
    const started = Date.now()
    let attempts = 0
    let snapshot = null
    for (;;) {
      attempts++
      snapshot = await indexedDbSnapshot()
      const alpha = snapshot.projects?.find((p) => p.name === PROJECT_A)
      const beta = snapshot.projects?.find((p) => p.name === PROJECT_B)
      const pending = await page.evaluate(
        (name) => localStorage.getItem(`studio-v1:store-pending:${name}`),
        PROJECT_A,
      )
      const matches = (result) => result?.ctxId === handoff.ctxId
        && result?.runId === handoff.run.runId
        && result?.summary === SUMMARY
      const landed = !snapshot.error
        && alpha
        && alpha.key === alpha.projectId
        && snapshot.registryByName?.[PROJECT_A] === alpha.projectId
        && matches(alpha.importedResult)
        && matches(alpha.runsResult)
        && beta
        && beta.importedResult === null
        && beta.runsResult === null
        && pending === null
      if (landed) {
        return { ok: true, attempts, elapsedMs: Date.now() - started, snapshot, alpha, beta }
      }
      if (Date.now() - started >= timeoutMs) {
        return { ok: false, attempts, elapsedMs: Date.now() - started, snapshot, alpha, beta, pending }
      }
      await page.waitForTimeout(250)
    }
  }

  async function createProject(name, target = page) {
    const input = target.locator('#new-project-name')
    // Boot hydrates the project store before either surface mounts.
    await target.locator('#new-project-name, button.project-select').first()
      .waitFor({ state: 'visible', timeout: 30000 })
    if (!(await input.isVisible().catch(() => false))) {
      await target.getByRole('button', { name: 'Switch project' }).click()
      await target.getByRole('button', { name: 'Create project', exact: true }).click()
    }
    await input.waitFor({ timeout: 15000 })
    await input.fill(name)
    await target.evaluate(() => document.querySelector('input[value="blank"]').click())
    await target.getByRole('button', { name: /create project/i }).click()
    await target.locator('button.project-select').getByText(name, { exact: true }).waitFor({ timeout: 15000 })
  }

  async function switchProject(name) {
    await page.getByRole('button', { name: 'Switch project' }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.locator('button.project-select').getByText(name, { exact: true }).waitFor({ timeout: 15000 })
    await page.waitForTimeout(500)
  }

  async function advanceToDevelopment(target = page) {
    await target.getByRole('button', { name: /generate tasks & continue|review task board/i }).click()
    await target.getByRole('button', { name: /approve tasks & start design/i }).click({ timeout: 30000 })
    await target.getByRole('button', { name: /approve design & continue|continue without screens/i }).click()
    await target.getByLabel('Import run result JSON file').waitFor({ state: 'attached', timeout: 15000 })
    await target.waitForTimeout(500)
  }

  async function editOverview(target, overview) {
    await target.locator('[data-planning-trigger="map-overview"]').click()
    await target.getByLabel('Product overview', { exact: true }).fill(overview)
    await target.getByRole('button', { name: 'Save changes' }).click()
  }

  async function importResultFile(filePath) {
    await page.getByLabel('Import run result JSON file').setInputFiles(filePath)
    await page.waitForTimeout(1200)
  }

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })

  // Project A: export a real handoff through the Manual UI. The
  // downloaded identity (ctx/run/digests) is the oracle below.
  await createProject(PROJECT_A)
  await editOverview(page, 'A manual execution workspace for the release team.')
  await advanceToDevelopment()
  await page.getByLabel('Your execution model').fill('manual-binding-model')
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(500)
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByRole('button', { name: /download bikinpakeai-handoff/i }).click(),
  ])
  const handoffPath = path.join(outputDir, 'handoff-a.v3.json')
  await download.saveAs(handoffPath)
  const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8'))
  record('Handoff A exported in Manual mode',
    handoff.project?.name === PROJECT_A && handoff.ctxId && handoff.run?.runId,
    `project=${handoff.project?.name} ctx=${handoff.ctxId} run=${handoff.run?.runId?.slice(0, 12)}`)

  const result = {
    kind: 'bikinpakeai-result',
    schemaVersion: 3,
    ctxId: handoff.ctxId,
    run: {
      runId: handoff.run.runId,
      specDigest: handoff.run.specDigest,
      handoffDigest: handoff.run.handoffDigest,
      baseCommit: handoff.run.baseCommit,
      headCommit: HEAD,
    },
    project: { name: PROJECT_A },
    agent: { name: AGENT },
    status: 'completed',
    summary: SUMMARY,
    tasks: [...handoff.tasks, ...handoff.implementation].map(({ id }) => ({ id, status: 'done' })),
    changedFiles: [{ path: 'src/manual-binding.txt', change: 'added' }],
    commit: { sha: HEAD, branch: 'manual-binding' },
    verification: ['bun run build', 'bunx tsc --noEmit', 'bun test tests/', 'bun run e2e']
      .map((command) => ({ command, status: 'passed' })),
    artifacts: [],
    notes: ['Manual binding e2e fixture; not a live-provider run.'],
  }
  const resultPath = path.join(outputDir, 'result-a.v3.json')
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2))

  // Wrong target: the same file while B is active must reject and
  // leave B with no attached result (AC2/AC3).
  await createProject(PROJECT_B)
  await advanceToDevelopment()
  await importResultFile(resultPath)
  const betaText = await page.locator('body').innerText()
  const betaStored = await storedResult(PROJECT_B)
  record('Wrong-target import rejected, B untouched',
    /mismatch/.test(betaText)
      && betaText.includes('No agent-reported result attached yet')
      && (betaStored === null || betaStored === undefined),
    `alert=${(betaText.match(/[^\n]*mismatch[^\n]*/) ?? ['none'])[0].slice(0, 160)} storedB=${JSON.stringify(betaStored)}`)
  if (!skipShots) await page.screenshot({ path: path.join(outputDir, '01-beta-wrong-target.png'), fullPage: true })

  // Right target: attach in A, labeled Agent reported only (AC1/AC6/AC7).
  await switchProject(PROJECT_A)
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.getByLabel('Import run result JSON file').waitFor({ state: 'attached', timeout: 15000 })
  await importResultFile(resultPath)
  let alphaText = await page.locator('body').innerText()
  const alphaStored = await storedResult(PROJECT_A)
  record('Valid import attaches to A as Agent reported',
    alphaText.includes(`Agent-reported result attached: ${AGENT}`)
      && alphaText.includes(handoff.ctxId)
      && alphaText.includes(`Agent reported · ${AGENT}`)
      && !alphaText.includes('Evidence: Repo matched')
      && !alphaText.includes('Selected command locally verified ·')
      && alphaStored?.ctxId === handoff.ctxId
      && alphaStored?.run?.runId === handoff.run.runId
      && alphaStored?.summary === SUMMARY,
    `storedCtx=${alphaStored?.ctxId} storedRun=${alphaStored?.run?.runId?.slice(0, 12)}`)
  if (!skipShots) await page.screenshot({ path: path.join(outputDir, '02-alpha-attached.png'), fullPage: true })

  // Malformed + identity-mismatch re-imports change nothing (AC3/AC5).
  // Freshness oracle for the malformed case: dismiss any toast left
  // from the valid import and prove neither the malformed-error alert
  // nor the rejection toast exists yet, so the ones asserted after
  // can only have been minted by this import — a silently ignored
  // malformed file (state intact, no error surfaced) must FAIL here.
  const malformedPath = path.join(outputDir, 'result-malformed.json')
  fs.writeFileSync(malformedPath, '{not json')
  const malformedAlert = page.locator('p.import-error[role="alert"]', { hasText: /not valid JSON/ })
  const rejectedToast = page.locator('.toast[role="status"]', { hasText: 'Result import rejected — nothing changed' })
  const dismissToast = page.getByRole('button', { name: 'Dismiss notification' })
  if (await dismissToast.isVisible().catch(() => false)) await dismissToast.click()
  await page.locator('.toast').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  const malformedBefore = await malformedAlert.count()
  const rejectedBefore = await rejectedToast.count()
  await page.getByLabel('Import run result JSON file').setInputFiles(malformedPath)
  let malformedAlertText = ''
  let rejectedToastText = ''
  try {
    await malformedAlert.first().waitFor({ state: 'visible', timeout: 10000 })
    malformedAlertText = await malformedAlert.first().innerText()
    await rejectedToast.first().waitFor({ state: 'visible', timeout: 5000 })
    rejectedToastText = await rejectedToast.first().innerText()
  } catch { /* missing fresh error is recorded as FAIL below */ }
  const malformedAfter = await malformedAlert.count()
  const rejectedAfter = await rejectedToast.count()
  const afterMalformed = await storedResult(PROJECT_A)
  record('Malformed import rejected, state intact',
    malformedBefore === 0
      && rejectedBefore === 0
      && malformedAfter === 1
      && rejectedAfter === 1
      && /not valid JSON/.test(malformedAlertText)
      && rejectedToastText.includes('Result import rejected — nothing changed')
      && JSON.stringify(afterMalformed) === JSON.stringify(alphaStored),
    `before=alert:${malformedBefore}/toast:${rejectedBefore} after=alert:${malformedAfter}/toast:${rejectedAfter} alert=${(malformedAlertText || 'none').slice(0, 160)} toast=${(rejectedToastText || 'none').slice(0, 120)} summary=${afterMalformed?.summary}`)

  const mismatch = structuredClone(result)
  mismatch.run.runId = 'run-00000000-0000-4000-8000-000000000099'
  const mismatchPath = path.join(outputDir, 'result-mismatch.v3.json')
  fs.writeFileSync(mismatchPath, JSON.stringify(mismatch, null, 2))
  await importResultFile(mismatchPath)
  alphaText = await page.locator('body').innerText()
  const afterMismatch = await storedResult(PROJECT_A)
  record('Run-identity mismatch rejected, state intact',
    /runId mismatch/.test(alphaText)
      && JSON.stringify(afterMismatch) === JSON.stringify(alphaStored),
    `alert=${(alphaText.match(/[^\n]*runId mismatch[^\n]*/) ?? ['none'])[0].slice(0, 160)}`)

  // Durable write proof: poll the real IndexedDB store until A's
  // imported result is the stored record (not just the localStorage
  // cache). No fixed sleep gates the reload.
  const idbBeforeReload = await pollIndexedDbResult()
  record('IndexedDB write-through landed (polled, not slept)',
    idbBeforeReload.ok,
    `attempts=${idbBeforeReload.attempts} elapsedMs=${idbBeforeReload.elapsedMs} `
      + `projectId=${idbBeforeReload.alpha?.projectId} `
      + `workspaceCtx=${idbBeforeReload.alpha?.importedResult?.ctxId} `
      + `runsCtx=${idbBeforeReload.alpha?.runsResult?.ctxId} `
      + `registryId=${idbBeforeReload.snapshot?.registryByName?.[PROJECT_A]} `
      + `betaResult=${JSON.stringify(idbBeforeReload.beta?.importedResult)} `
      + `error=${idbBeforeReload.snapshot?.error ?? 'none'}`)

  // Fresh reload: same project, same binding, Agent reported badge
  // retained with no stronger label (Repo matched / Locally
  // verified) appearing, and B still has nothing (AC4). IndexedDB is
  // read again after the reload and must hold the same record.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('button.project-select').getByText(PROJECT_A, { exact: true }).waitFor({ timeout: 15000 })
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.waitForTimeout(1000)
  alphaText = await page.locator('body').innerText()
  const reloadedStored = await storedResult(PROJECT_A)
  const betaStoredAfter = await storedResult(PROJECT_B)
  const idbAfterReload = await indexedDbSnapshot()
  const alphaAfterReload = idbAfterReload.projects?.find((p) => p.name === PROJECT_A)
  const betaAfterReload = idbAfterReload.projects?.find((p) => p.name === PROJECT_B)
  record('Binding persists across reload, B still clean',
    alphaText.includes(`Agent-reported result attached: ${AGENT}`)
      && alphaText.includes(handoff.ctxId)
      && alphaText.includes(`Agent reported · ${AGENT}`)
      && !alphaText.includes('Evidence: Repo matched')
      && !alphaText.includes(`Repo matched · ${AGENT}`)
      && !alphaText.includes(`Repo matched · partial binding · ${AGENT}`)
      && !alphaText.includes('Selected command locally verified ·')
      && reloadedStored?.ctxId === handoff.ctxId
      && reloadedStored?.run?.runId === handoff.run.runId
      && reloadedStored?.summary === SUMMARY
      && (betaStoredAfter === null || betaStoredAfter === undefined)
      && !idbAfterReload.error
      && alphaAfterReload?.projectId === idbBeforeReload.alpha?.projectId
      && alphaAfterReload?.importedResult?.ctxId === handoff.ctxId
      && alphaAfterReload?.importedResult?.runId === handoff.run.runId
      && alphaAfterReload?.importedResult?.summary === SUMMARY
      && alphaAfterReload?.runsResult?.ctxId === handoff.ctxId
      && betaAfterReload?.importedResult === null
      && betaAfterReload?.runsResult === null,
    `reloadedCtx=${reloadedStored?.ctxId} storedB=${JSON.stringify(betaStoredAfter)} `
      + `idbProjectId=${alphaAfterReload?.projectId} idbCtx=${alphaAfterReload?.importedResult?.ctxId} `
      + `idbRunsCtx=${alphaAfterReload?.runsResult?.ctxId} idbError=${idbAfterReload.error ?? 'none'}`)
  if (!skipShots) await page.screenshot({ path: path.join(outputDir, '03-alpha-after-reload.png'), fullPage: true })

  // Strongest persistence proof: evict the entire localStorage cache
  // (the only thing the pre-IndexedDB assertions could see) and
  // reload. Boot reconciliation must restore both projects from
  // IndexedDB alone, with A's binding intact and B still clean.
  await page.evaluate(() => localStorage.clear())
  const cacheAfterClear = await storedResult(PROJECT_A)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('button.project-select').first().waitFor({ timeout: 15000 })
  const activeAfterEviction = (await page.locator('button.project-select').first().innerText()).trim()
  if (!activeAfterEviction.includes(PROJECT_A)) await switchProject(PROJECT_A)
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.waitForTimeout(1000)
  alphaText = await page.locator('body').innerText()
  const restoredStored = await storedResult(PROJECT_A)
  const betaRestored = await storedResult(PROJECT_B)
  const idbAfterEviction = await indexedDbSnapshot()
  const alphaAfterEviction = idbAfterEviction.projects?.find((p) => p.name === PROJECT_A)
  const betaAfterEviction = idbAfterEviction.projects?.find((p) => p.name === PROJECT_B)
  record('Binding restored from IndexedDB after localStorage eviction',
    cacheAfterClear === null
      && alphaText.includes(`Agent-reported result attached: ${AGENT}`)
      && alphaText.includes(handoff.ctxId)
      && alphaText.includes(`Agent reported · ${AGENT}`)
      && !alphaText.includes('Evidence: Repo matched')
      && !alphaText.includes('Selected command locally verified ·')
      && restoredStored?.ctxId === handoff.ctxId
      && restoredStored?.run?.runId === handoff.run.runId
      && restoredStored?.summary === SUMMARY
      && (betaRestored === null || betaRestored === undefined)
      && !idbAfterEviction.error
      && alphaAfterEviction?.projectId === idbBeforeReload.alpha?.projectId
      && alphaAfterEviction?.importedResult?.ctxId === handoff.ctxId
      && betaAfterEviction?.importedResult === null
      && betaAfterEviction?.runsResult === null,
    `cacheAfterClear=${JSON.stringify(cacheAfterClear)} activeAfterEviction=${activeAfterEviction.replace(/\s+/g, ' ')} `
      + `restoredCtx=${restoredStored?.ctxId} storedB=${JSON.stringify(betaRestored)} `
      + `idbProjectId=${alphaAfterEviction?.projectId} idbError=${idbAfterEviction.error ?? 'none'}`)
  if (!skipShots) await page.screenshot({ path: path.join(outputDir, '04-alpha-after-cache-eviction.png'), fullPage: true })

  const completion = (target) => target.locator('.step-connector').evaluateAll((connectors) =>
    connectors.slice(3, 5).map((item) => item.classList.contains('complete')))
  const exportRun = async (name, target = page) => {
    await target.getByLabel('Your execution model').fill('manual-binding-model')
    await target.getByRole('button', { name: /confirm design/i }).click()
    const [file] = await Promise.all([
      target.waitForEvent('download'),
      target.getByRole('button', { name: /download bikinpakeai-handoff/i }).click(),
    ])
    const filePath = path.join(outputDir, name)
    await file.saveAs(filePath)
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  }
  const setFrontend = async (frontend) => {
    await page.getByRole('button', { name: 'Manage stack' }).click()
    await page.getByLabel('Frontend', { exact: true }).selectOption(frontend)
    await page.getByRole('button', { name: 'Save stack' }).click()
  }
  const initialStages = await completion(page)
  const successor = await exportRun('handoff-successor.v3.json')
  const runningStages = await completion(page)
  record('Same-spec export B supersedes A', initialStages.length === 2 && initialStages.every(Boolean)
    && runningStages.length === 2 && !runningStages.some(Boolean)
    && successor.run.runId !== handoff.run.runId && successor.run.specDigest === handoff.run.specDigest,
  `stages ${initialStages} -> ${runningStages}; B=${successor.run.runId}`)

  await setFrontend('Next.js')
  const otherStack = await exportRun('handoff-other-stack.v3.json')
  await setFrontend(handoff.repository.stack.Frontend)
  const rejectReplay = async (target) => {
    const stagesBefore = await completion(target)
    const before = await storedResult(PROJECT_A, target)
    const history = await target.getByRole('status').filter({ hasText: 'Expired result (history)' }).isVisible()
    await target.getByLabel('Import run result JSON file').setInputFiles(resultPath)
    const alert = target.locator('p.import-error[role="alert"]', { hasText: /runId mismatch/ })
    await alert.waitFor({ timeout: 10000 })
    const stagesAfter = await completion(target)
    const after = await storedResult(PROJECT_A, target)
    return history && stagesBefore.length === 2 && !stagesBefore.some(Boolean)
      && stagesAfter.length === 2 && !stagesAfter.some(Boolean)
      && (await alert.innerText()).includes(successor.run.runId)
      && before?.run.runId === handoff.run.runId && after?.importedAt === before.importedAt
  }
  record('Stack round-trip still rejects superseded A', await rejectReplay(page)
    && otherStack.run.specDigest !== handoff.run.specDigest,
  `C=${otherStack.run.runId}; replay must still answer B=${successor.run.runId}`)

  await page.getByRole('button', { name: 'Switch project' }).click()
  page.once('dialog', (dialog) => dialog.accept())
  const [backup] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Export private backup (v2)' }).click(),
  ])
  const backupPath = path.join(outputDir, 'supersession-backup.json')
  await backup.saveAs(backupPath)
  const restoreContext = await browser.newContext()
  const restored = await restoreContext.newPage()
  restored.on('dialog', (dialog) => dialog.accept())
  restored.on('pageerror', (error) => pageErrors.push(error.message))
  await restored.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  await createProject('Restore destination', restored)
  await restored.getByLabel('Import project JSON file').setInputFiles(backupPath)
  await restored.locator('button.project-select').getByText(PROJECT_A, { exact: true }).waitFor({ timeout: 15000 })
  record('Private backup restore preserves B and rejects A', await rejectReplay(restored),
    `restored ${PROJECT_A}; replay still requires B=${successor.run.runId}`)

  const successorResult = path.join(outputDir, 'result-successor.v3.json')
  const { runId, specDigest, handoffDigest, baseCommit } = successor.run
  fs.writeFileSync(successorResult, JSON.stringify({
    ...result, run: { ...result.run, runId, specDigest, handoffDigest, baseCommit },
  }))
  await restored.getByLabel('Import run result JSON file').setInputFiles(successorResult)
  await restored.getByRole('status').filter({ hasText: 'Agent-reported result attached:' }).waitFor({ timeout: 10000 })
  const finalStages = await completion(restored)
  record('Unrelated export C does not block result B', (await storedResult(PROJECT_A, restored))?.run.runId === runId
    && finalStages.length === 2 && finalStages.every(Boolean), `restored stages: ${finalStages}`)

  const afterB = await exportRun('handoff-after-b.v3.json', restored)
  await restored.locator('.stage-step').nth(0).click()
  await editOverview(restored, 'A temporary overview that will not be approved.')
  await editOverview(restored, handoff.plan.overview)
  await advanceToDevelopment(restored)
  await restored.getByLabel('Import run result JSON file').setInputFiles(successorResult)
  const afterPlanEdit = restored.locator('p.import-error[role="alert"]', { hasText: /runId mismatch/ })
  await afterPlanEdit.waitFor({ timeout: 10000 })
  const editedStages = await completion(restored)
  record('Reverted plan edits do not revive superseded B', afterB.run.specDigest === specDigest && afterB.run.runId !== runId
    && (await afterPlanEdit.innerText()).includes(afterB.run.runId)
    && editedStages.length === 2 && !editedStages.some(Boolean) && (await storedResult(PROJECT_A, restored)) === null,
  `after reapproval, replay of ${runId} must still answer ${afterB.run.runId}`)
  await restoreContext.close()

  record('No page errors', pageErrors.length === 0, pageErrors.join('; ') || 'none')
  fs.writeFileSync(path.join(outputDir, 'report-manual.json'),
    JSON.stringify({
      projectA: PROJECT_A, projectB: PROJECT_B, ctxId: handoff.ctxId, runId: handoff.run.runId,
      indexedDb: {
        beforeReload: idbBeforeReload.snapshot,
        afterReload: idbAfterReload,
        afterCacheEviction: idbAfterEviction,
        pollAttempts: idbBeforeReload.attempts,
        pollElapsedMs: idbBeforeReload.elapsedMs,
      },
      checks, pageErrors,
    }, null, 2))
} finally {
  await browser?.close().catch(() => {})
  server.close()
}

const EXPECTED = [
  'Handoff A exported in Manual mode',
  'Wrong-target import rejected, B untouched',
  'Valid import attaches to A as Agent reported',
  'Malformed import rejected, state intact',
  'Run-identity mismatch rejected, state intact',
  'IndexedDB write-through landed (polled, not slept)',
  'Binding persists across reload, B still clean',
  'Binding restored from IndexedDB after localStorage eviction',
  'Same-spec export B supersedes A',
  'Stack round-trip still rejects superseded A',
  'Private backup restore preserves B and rejects A',
  'Unrelated export C does not block result B',
  'Reverted plan edits do not revive superseded B',
  'No page errors',
]
const missing = EXPECTED.filter((name) => !checks.some((c) => c.name === name))
const failed = [...checks.filter((c) => !c.pass), ...missing.map((name) => ({ name }))]
if (failed.length) {
  console.error(`MANUAL E2E FAILED: ${failed.map((c) => c.name).join(', ')}`)
  process.exit(1)
}
console.log(`MANUAL E2E PASS: ${checks.length}/${checks.length} checks`)

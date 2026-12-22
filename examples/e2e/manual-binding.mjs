// Manual (no bridge/provider/account) handoff -> result binding proof.
//
// Two distinguishable projects share one browser profile. Project A's
// exported handoff identity is the independent oracle for its result:
// importing that result while project B is active must reject without
// touching B; importing it in A must attach as Agent reported (never
// Repo matched / Locally verified), survive malformed + identity-
// mismatch re-imports unchanged, and persist across a fresh reload.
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

  const storedResult = (project) => page.evaluate((name) => {
    const key = `studio-v1:p:${name.length}:${name}:imported-result`
    const raw = localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  }, project)

  async function createProject(name) {
    const input = page.locator('#new-project-name')
    // Boot hydrates the project store before either surface mounts.
    await page.locator('#new-project-name, button.project-select').first()
      .waitFor({ state: 'visible', timeout: 30000 })
    if (!(await input.isVisible().catch(() => false))) {
      await page.getByRole('button', { name: 'Switch project' }).click()
      await page.getByRole('button', { name: 'Create project', exact: true }).click()
    }
    await input.waitFor({ timeout: 15000 })
    await input.fill(name)
    await page.evaluate(() => document.querySelector('input[value="blank"]').click())
    await page.getByRole('button', { name: /create project/i }).click()
    await page.locator('button.project-select').getByText(name, { exact: true }).waitFor({ timeout: 15000 })
  }

  async function switchProject(name) {
    await page.getByRole('button', { name: 'Switch project' }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.locator('button.project-select').getByText(name, { exact: true }).waitFor({ timeout: 15000 })
    await page.waitForTimeout(500)
  }

  async function advanceToDevelopment() {
    await page.getByRole('button', { name: /generate tasks & continue/i }).click()
    await page.getByRole('button', { name: /approve tasks & start design/i }).waitFor({ timeout: 30000 })
    await page.getByRole('button', { name: /approve tasks & start design/i }).click()
    await page.getByRole('button', { name: /approve design & continue|continue without screens/i }).click()
    await page.getByLabel('Import run result JSON file').waitFor({ state: 'attached', timeout: 15000 })
    await page.waitForTimeout(500)
  }

  async function importResultFile(filePath) {
    await page.getByLabel('Import run result JSON file').setInputFiles(filePath)
    await page.waitForTimeout(1200)
  }

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })

  // Project A: export a real handoff through the Manual UI. The
  // downloaded identity (ctx/run/digests) is the oracle below.
  await createProject(PROJECT_A)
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
    tasks: [{ id: 'impl-01', status: 'done' }],
    changedFiles: [{ path: 'src/manual-binding.txt', change: 'added' }],
    commit: { sha: HEAD, branch: 'manual-binding' },
    verification: [{ command: 'manual-binding-check', status: 'passed' }],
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
      && !alphaText.includes('Locally verified ·')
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

  // Fresh reload: same project, same binding, Agent reported badge
  // retained with no stronger label (Repo matched / Locally
  // verified) appearing, and B still has nothing (AC4). Wait past
  // the store debounce so the IndexedDB write-through has landed
  // before reloading.
  await page.waitForTimeout(1200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('button.project-select').getByText(PROJECT_A, { exact: true }).waitFor({ timeout: 15000 })
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.waitForTimeout(1000)
  alphaText = await page.locator('body').innerText()
  const reloadedStored = await storedResult(PROJECT_A)
  const betaStoredAfter = await storedResult(PROJECT_B)
  record('Binding persists across reload, B still clean',
    alphaText.includes(`Agent-reported result attached: ${AGENT}`)
      && alphaText.includes(handoff.ctxId)
      && alphaText.includes(`Agent reported · ${AGENT}`)
      && !alphaText.includes('Evidence: Repo matched')
      && !alphaText.includes(`Repo matched · ${AGENT}`)
      && !alphaText.includes(`Repo matched · partial binding · ${AGENT}`)
      && !alphaText.includes('Locally verified ·')
      && reloadedStored?.ctxId === handoff.ctxId
      && reloadedStored?.run?.runId === handoff.run.runId
      && reloadedStored?.summary === SUMMARY
      && (betaStoredAfter === null || betaStoredAfter === undefined),
    `reloadedCtx=${reloadedStored?.ctxId} storedB=${JSON.stringify(betaStoredAfter)}`)
  if (!skipShots) await page.screenshot({ path: path.join(outputDir, '03-alpha-after-reload.png'), fullPage: true })

  record('No page errors', pageErrors.length === 0, pageErrors.join('; ') || 'none')
  fs.writeFileSync(path.join(outputDir, 'report-manual.json'),
    JSON.stringify({ projectA: PROJECT_A, projectB: PROJECT_B, ctxId: handoff.ctxId, runId: handoff.run.runId, checks, pageErrors }, null, 2))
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
  'Binding persists across reload, B still clean',
  'No page errors',
]
const missing = EXPECTED.filter((name) => !checks.some((c) => c.name === name))
const failed = [...checks.filter((c) => !c.pass), ...missing.map((name) => ({ name }))]
if (failed.length) {
  console.error(`MANUAL E2E FAILED: ${failed.map((c) => c.name).join(', ')}`)
  process.exit(1)
}
console.log(`MANUAL E2E PASS: ${checks.length}/${checks.length} checks`)

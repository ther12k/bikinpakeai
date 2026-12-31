// End-to-end scenario: Planning -> Tasks -> Design -> Development ->
// Testing -> Deploy, against the shipped single-file artifact served by the
// local bridge bound to a throwaway git repo. Fully offline: the worker
// fixture below is inline (originally written by gpt-6-luna via CCS from a
// gpt-6.2-sol design, 2026-12-15); no API key, no network beyond loopback.
//
// Usage: bun run build && bun run e2e
// Overrides (env):
//   E2E_REPO          repo root (default: two levels up from this file)
//   E2E_OUTPUT_DIR    screenshots + report (default: examples/e2e/output)
//   E2E_PORT          bridge port (default: an OS-assigned free port)
//   E2E_CHROMIUM_PATH Chromium executable (default: playwright-core lookup,
//                     then ~/.cache/ms-playwright chromium builds)
//   E2E_SKIP_SHOTS=1  skip screenshots (assertions still run)
// Exit code is nonzero if any stage assertion fails.
import { chromium } from 'playwright-core'
import { exerciseDesignStarters, exercisePartialStarterImport } from './design-starters.mjs'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = process.env.E2E_REPO ? path.resolve(process.env.E2E_REPO) : path.resolve(here, '..', '..')
const outputDir = process.env.E2E_OUTPUT_DIR ? path.resolve(process.env.E2E_OUTPUT_DIR) : path.join(here, 'output')
const skipShots = process.env.E2E_SKIP_SHOTS === '1'
fs.mkdirSync(outputDir, { recursive: true })

const artifact = path.join(repo, 'dist/index.html')
if (!fs.existsSync(artifact)) {
  console.error(`Missing ${artifact} — run "bun run build" first.`)
  process.exit(2)
}

const stages = []
const record = (stage, pass, note) => {
  stages.push({ stage, pass, note })
  console.log(pass ? 'PASS' : 'FAIL', stage, note)
}

async function freePort(configured = process.env.E2E_PORT) {
  if (configured) return Number(configured)
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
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
  return undefined // let playwright-core raise its own clear error
}

// Inline worker fixture (offline, no API key).
const FIXTURE = {
  'src/greet.mjs': `export function greet(name = '') {
  const trimmedName = name.trim();
  return trimmedName ? \`Hello, \${trimmedName}!\` : 'Hello, world!';
}
`,
  'test/greet.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../src/greet.mjs';

test('greets a name', () => {
  assert.equal(greet('Ada'), 'Hello, Ada!');
});

test('trims whitespace around a name', () => {
  assert.equal(greet('  Ada  '), 'Hello, Ada!');
});

test('uses the default greeting for omitted or blank names', () => {
  assert.equal(greet(), 'Hello, world!');
  assert.equal(greet(''), 'Hello, world!');
  assert.equal(greet('   '), 'Hello, world!');
});
`,
}

const bound = fs.mkdtempSync(path.join(os.tmpdir(), 'bikinpakeai-e2e-'))
const git = (...a) => {
  const r = spawnSync('git', ['-C', bound, ...a], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
git('init', '-b', 'main')
git('config', 'user.email', 'e2e@example.com')
git('config', 'user.name', 'E2E')
fs.writeFileSync(path.join(bound, 'README.md'), '# Greet sample\n')
git('add', '.')
git('commit', '-m', 'base')
const baseHead = git('rev-parse', 'HEAD')
const port = await freePort()
console.log('bound', bound, 'base', baseHead, 'port', port)

let bridge
let code = ''
let secondBridge
// Restartable: pairing codes are one-time, so reconnect after a
// disconnect means a fresh bridge process (same repo/port) — exactly
// what an operator does.
async function startBridgeProcess(bridgePort) {
  const child = spawn('bun', ['bridge/bridge.ts', '--repo', bound, '--port', String(bridgePort),
    '--workspace', artifact,
    '--allow-handoff-write', '--allow-verify-trusted-repo',
    '--verify-command', '["node","--test","test/greet.test.mjs"]'], { cwd: repo })
  const pairingCode = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error('no pairing code: ' + out)), 20000)
    child.stdout.on('data', (d) => {
      out += d
      const m = out.match(/Pairing code: (\d{6})/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    child.stderr.on('data', (d) => process.stderr.write(d))
    child.once('exit', (c) => { clearTimeout(timer); reject(new Error(`bridge exited ${c}: ${out}`)) })
  })
  return { child, pairingCode }
}
async function startBridge() {
  const started = await startBridgeProcess(port)
  bridge = started.child
  code = started.pairingCode
  return code
}
let browser
const pageErrors = []
const consoleErrors = []
const mobileOverflows = []
let reportWritten = false
let runError = null
try {
  await startBridge()

  browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--no-sandbox'] })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await ctx.newPage()
  let expectedWriteError = null
  page.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGEERROR', e.message) })
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const url = m.location()?.url ?? ''
    if (url.endsWith('/api/handoff/write') && expectedWriteError?.test(m.text())) return
    // Single-file artifact: public/ assets are not inlined, so these exact
    // paths 404 when the bridge serves only dist/index.html. The UI has
    // designed fallbacks (avatar initials, SafeImage). Allowlisted by
    // exact path only; every other console error fails the run.
    const allowlisted = ['/favicon.svg', '/images/avatar.jpg', '/images/clinic-studio.jpg']
    if (allowlisted.some((path) => url.endsWith(path))) { console.log('CONSOLE ERROR (allowlisted static asset)', m.text(), url); return }
    consoleErrors.push(url ? m.text() + ' @ ' + url : m.text())
    console.log('CONSOLE ERROR', m.text(), url)
  })
  const bodyText = () => page.locator('body').innerText()

  async function shot(name) {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForTimeout(500)
    if (!skipShots) await page.screenshot({ path: path.join(outputDir, `${name}-desktop.png`), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (!skipShots) await page.screenshot({ path: path.join(outputDir, `${name}-mobile.png`), fullPage: true })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForTimeout(500)
    console.log('shot', name, 'mobile overflow', overflow)
    mobileOverflows.push({ name, overflow })
    return overflow
  }

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1000)
  await page.fill('#new-project-name', 'Greet Feature E2E')
  await page.evaluate(() => document.querySelector('input[value="blank"]').click())
  await page.getByRole('button', { name: /create project/i }).click()
  await page.waitForTimeout(1000)
  const activeStage = async () => (await page.locator('.stage-step.active').innerText()).replace(/\s+/g, ' ').trim()
  record('Planning', (await activeStage()).includes('Planning'), 'active stage: ' + await activeStage())
  await shot('01-planning')

  await page.getByRole('button', { name: /generate tasks & continue/i }).click()
  // Task generation is simulated with a delay; wait for the approve CTA.
  await page.getByRole('button', { name: /approve tasks & start design/i }).waitFor({ timeout: 30000 })
  record('Tasks', (await activeStage()).includes('Tasks'), 'active stage: ' + await activeStage())
  await shot('02-tasks')
  await page.getByRole('button', { name: /approve tasks & start design/i }).click()
  await page.waitForTimeout(1000)
  record('Design', (await activeStage()).includes('Design'), 'active stage: ' + await activeStage())
  await shot('03-design')
  await page.getByRole('button', { name: /approve design & continue|continue without screens/i }).click()
  await page.waitForTimeout(1000)

  // Development: connect bridge, handoff write
  await page.getByLabel('Bridge URL').fill(`http://127.0.0.1:${port}`)
  await page.getByLabel('Pairing code').fill(code)
  await page.getByRole('button', { name: /connect bridge/i }).click()
  await page.waitForTimeout(1800)
  let panel = await page.locator('.bridge-panel').innerText()
  record('Development bridge', /clean tree|changed file/i.test(panel), panel.replace(/\n+/g, ' | ').slice(0, 220))

  // Confirmation gate: dispatch is disabled until the user confirms
  // Design -> Testing with their harness/model (zero dispatch before).
  const writeBtn = page.getByRole('button', { name: /write handoff to repository/i })
  const gateDisabled = {
    write: await writeBtn.isDisabled(),
    copy: await page.getByRole('button', { name: /copy agent prompt/i }).isDisabled(),
    downloadMd: await page.getByRole('button', { name: /download handoff\.md/i }).isDisabled(),
    downloadJson: await page.getByRole('button', { name: /download bikinpakeai-handoff/i }).isDisabled(),
  }
  record('Confirmation gate', Object.values(gateDisabled).every(Boolean), `each dispatch control disabled before confirmation ${JSON.stringify(gateDisabled)}`)
  await page.getByLabel('Your execution model').fill('e2e-fixture-model')
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(500)
  record('Confirmation accepted', await writeBtn.isEnabled(), 'dispatch enabled after explicit confirmation')
  // Checklist flip invalidates consent; flipping back must not
  // restore it (Dot PR #28 P3 regression).
  const implCheckbox = page.locator('.phase-tasks input[type="checkbox"]').first()
  const allDispatchDisabled = async () => (await writeBtn.isDisabled())
    && await page.getByRole('button', { name: /copy agent prompt/i }).isDisabled()
    && await page.getByRole('button', { name: /download handoff\.md/i }).isDisabled()
    && await page.getByRole('button', { name: /download bikinpakeai-handoff/i }).isDisabled()
  await implCheckbox.click()
  await page.waitForTimeout(300)
  const afterFlipDisabled = await allDispatchDisabled()
  await implCheckbox.click()
  await page.waitForTimeout(300)
  record('Checklist flip invalidates consent', afterFlipDisabled && await allDispatchDisabled(), 'flip disables all four dispatch controls; flip-back restores none (Dot PR #31 P3)')
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: /cancel confirmation/i }).click()
  await page.waitForTimeout(300)
  record('Cancel zero dispatch', await writeBtn.isDisabled(), 'dispatch disabled after cancel')
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(300)
  await page.getByLabel('Your execution model').fill('other-model')
  await page.waitForTimeout(300)
  await page.getByLabel('Your execution model').fill('e2e-fixture-model')
  await page.waitForTimeout(300)
  record('A-B-A re-confirm', await writeBtn.isDisabled(), 'reverting model does not restore confirmation')
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(300)
  await shot('04a-confirmation-gate')
  // Stale preview: prepare, invalidate confirmation, assert zero bridge write
  await writeBtn.click()
  await page.getByRole('button', { name: /confirm (write|overwrite)/i }).waitFor({ timeout: 10000 })
  await page.getByLabel('Your execution model').fill('stale-model')
  await page.waitForTimeout(500)
  const staleGone = await page.getByRole('button', { name: /confirm (write|overwrite)/i }).count() === 0
  const noFileYet = !fs.existsSync(path.join(bound, 'bikinpakeai-handoff.v3.json')) && !fs.existsSync(path.join(bound, 'bikinpakeai-handoff.md'))
  record('Stale preview zero write', staleGone && noFileYet, `preview gone=${staleGone} no handoff file=${noFileYet}`)
  await page.getByLabel('Your execution model').fill('e2e-fixture-model')
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: /confirm design/i }).click()
  await page.waitForTimeout(300)
  await writeBtn.click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /confirm (write|overwrite)/i }).click()
  await page.waitForTimeout(1800)
  const handoffPath = path.join(bound, 'bikinpakeai-handoff.v3.json')
  const handoffExists = fs.existsSync(handoffPath)
  record('Handoff write', handoffExists, handoffExists ? 'bikinpakeai-handoff.v3.json in bound repo root' : 'missing')
  const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8'))
  fs.copyFileSync(handoffPath, path.join(outputDir, 'handoff.v3.json'))
  console.log('ctx', handoff.ctxId, 'run', handoff.run?.runId, 'base', handoff.run?.baseCommit)
  const bindingOk = handoff.run?.baseCommit === baseHead
    && /^run-[0-9a-f-]{8,}$/.test(handoff.run?.runId ?? '')
    && typeof handoff.run?.specDigest === 'string' && handoff.run.specDigest.length >= 16
    && typeof handoff.run?.handoffDigest === 'string' && handoff.run.handoffDigest.length >= 16
    && handoff.project?.name === 'Greet Feature E2E'
  record('Handoff binding', bindingOk, `base=${handoff.run?.baseCommit?.slice(0, 7)} expected=${baseHead.slice(0, 7)} project=${handoff.project?.name}`)
  await shot('04-development-handoff')

  // Worker fixture applied, committed, result v3 written
  for (const [rel, content] of Object.entries(FIXTURE)) {
    fs.mkdirSync(path.join(bound, path.dirname(rel)), { recursive: true })
    fs.writeFileSync(path.join(bound, rel), content)
  }
  const testRun = spawnSync('node', ['--test', 'test/greet.test.mjs'], { cwd: bound, encoding: 'utf8' })
  console.log('local test exit', testRun.status)
  fs.writeFileSync(path.join(outputDir, 'local-test-output.txt'), (testRun.stdout || '') + (testRun.stderr || ''))
  record('Worker fixture tests', testRun.status === 0, `node --test exit ${testRun.status}`)
  git('add', 'src/greet.mjs', 'test/greet.test.mjs')
  git('commit', '-m', 'feat: greet module (e2e fixture)')
  const head = git('rev-parse', 'HEAD')
  const result = {
    kind: 'bikinpakeai-result', schemaVersion: 3, ctxId: handoff.ctxId,
    run: { runId: handoff.run.runId, specDigest: handoff.run.specDigest, handoffDigest: handoff.run.handoffDigest, baseCommit: handoff.run.baseCommit, headCommit: head },
    project: { name: handoff.project.name }, agent: { name: 'e2e-fixture (offline)' },
    status: 'completed', summary: 'greet(name) module + node:test tests per design fixture',
    tasks: [], changedFiles: [{ path: 'src/greet.mjs', change: 'added' }, { path: 'test/greet.test.mjs', change: 'added' }],
    commit: { sha: head, branch: 'main' },
    verification: [{ command: 'node --test test/greet.test.mjs', status: testRun.status === 0 ? 'passed' : 'failed' }],
    artifacts: [], notes: ['examples/e2e offline scenario; fixture originally gpt-6-luna (CCS), design gpt-6.2-sol'],
  }
  fs.writeFileSync(path.join(bound, 'bikinpakeai-result.v3.json'), JSON.stringify(result, null, 2))
  fs.writeFileSync(path.join(outputDir, 'result.v3.json'), JSON.stringify(result, null, 2))

  await page.getByRole('button', { name: /refresh repo state/i }).click()
  await page.waitForTimeout(2000)
  // Each dispatch control individually disabled (Dot PR #30 R1 P2:
  // negating an AND passes when only one control wrongly stays enabled).
  const driftDisabled = {
    write: await writeBtn.isDisabled(),
    copy: await page.getByRole('button', { name: /copy agent prompt/i }).isDisabled(),
    downloadMd: await page.getByRole('button', { name: /download handoff\.md/i }).isDisabled(),
    downloadJson: await page.getByRole('button', { name: /download bikinpakeai-handoff/i }).isDisabled(),
  }
  record('Head drift invalidates consent', Object.values(driftDisabled).every(Boolean), `worker commit moved HEAD, each dispatch disabled: ${JSON.stringify(driftDisabled)}`)
  await page.getByRole('button', { name: /accept result/i }).click()
  await page.waitForTimeout(2200)
  panel = await page.locator('.bridge-panel').innerText()
  record('Result v3 accept + Repo matched', await page.getByText(/Evidence: Repo matched/).isVisible() && panel.includes(head.slice(0, 7)), panel.replace(/\n+/g, ' | ').slice(0, 300))
  await shot('05-development-result')
  const allDisabled = await writeBtn.isDisabled()
    && await page.getByRole('button', { name: /copy agent prompt/i }).isDisabled()
    && await page.getByRole('button', { name: /download handoff\.md/i }).isDisabled()
    && await page.getByRole('button', { name: /download bikinpakeai-handoff/i }).isDisabled()
  record('Consent ends at acceptance', allDisabled, 'copy/download/write disabled after result accepted until new confirmation')

  // Locally verified runner
  const verifyBtn = page.getByRole('button', { name: /run verification/i })
  if (await verifyBtn.count()) {
    await verifyBtn.first().click()
    await page.getByText(/Selected command locally verified · node --test test\/greet\.test\.mjs · exit 0/).waitFor({ timeout: 20000 }).catch(() => {})
    panel = await page.locator('.bridge-panel').innerText()
    record('Selected command locally verified', await page.getByText(/Selected command locally verified · node --test test\/greet\.test\.mjs · exit 0/).isVisible(), panel.replace(/\n+/g, ' | ').slice(0, 300))
  } else record('Selected command locally verified', false, 'no run verification button')

  // Testing stage (index 4): stage-scoped, visible assertions — the exact
  // verification row passed and locally verified at the accepted head.
  // Readiness truth (P1.1): the fixture reported ONE node unit-test
  // command, so only Unit is established; Build/Typecheck/UI must read
  // missing — not established, and no "all test cases passed" claim.
  await page.evaluate(() => document.querySelectorAll('.stage-step')[4].click())
  await page.getByRole('heading', { name: 'Testing' }).waitFor({ timeout: 10000 })
  const testingChecks = {
    heading: await page.getByRole('heading', { name: 'Testing' }).isVisible(),
    noAllPassedClaim: (await page.getByText('All test cases passed').count()) === 0,
    matrixMissing: await page.getByText(/Required checks not established: Build, Typecheck, UI tests/).first().isVisible(),
    unitEstablished: await page.locator('.required-check-row', { hasText: 'Unit tests' })
      .filter({ has: page.locator('.small-tag.green', { hasText: /agent-reported passed/ }) }).first().isVisible(),
    uiMissing: await page.locator('.required-check-row', { hasText: 'UI tests' })
      .filter({ has: page.locator('.small-tag.amber', { hasText: /missing — not established/ }) }).first().isVisible(),
    // Same rendered row must carry command AND passed (Dot PR #30 R1 P2).
    rowPassed: await page.locator('.test-list button', { hasText: 'node --test test/greet.test.mjs' })
      .filter({ has: page.locator('.small-tag.green', { hasText: /^passed$/ }) }).first().isVisible(),
    locallyVerified: await page.getByText(new RegExp(`Selected command locally verified.*exit 0 at ${head.slice(0, 7)}`)).isVisible(),
    repoMatched: await page.getByText(/Evidence: Repo matched/).isVisible(),
  }
  record('Testing', Object.values(testingChecks).every(Boolean), JSON.stringify(testingChecks))
  await shot('06-testing')

  // Execution lifecycle (Astra slice 2 P1.3): disconnect, re-import
  // the IDENTICAL result JSON offline — strict evidence must not
  // relax (importedAt changes, execution identity does not) — then
  // reconnect (fresh bridge/pairing) and Repo matched is restored.
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: /disconnect bridge/i }).click()
  await page.waitForTimeout(1000)
  const gatedAfterDisconnect = await page.getByRole('button', { name: /return to manual mode/i }).isVisible()
  await page.getByLabel('Import run result JSON file').setInputFiles(path.join(bound, 'bikinpakeai-result.v3.json'))
  await page.waitForTimeout(1500)
  panel = await page.locator('.bridge-panel').innerText()
  const strictAfterReimport = {
    gatedAfterDisconnect,
    stillGated: await page.getByRole('button', { name: /return to manual mode/i }).isVisible(),
    agentReported: /Agent reported/.test(panel),
    gatedText: /Release stays gated on Repo matched/.test(panel),
  }
  record('Disconnect reimport stays strict', Object.values(strictAfterReimport).every(Boolean), JSON.stringify(strictAfterReimport))
  await shot('06b-disconnect-reimport-strict')
  bridge.kill()
  await new Promise((resolve) => bridge.once('exit', resolve))
  await startBridge()
  await page.getByLabel('Bridge URL').fill(`http://127.0.0.1:${port}`)
  await page.getByLabel('Pairing code').fill(code)
  await page.getByRole('button', { name: /connect bridge/i }).click()
  await page.getByText(/Evidence: Repo matched/).waitFor({ timeout: 20000 }).catch(() => {})
  panel = await page.locator('.bridge-panel').innerText()
  record('Reconnect restores Repo matched', /Evidence: Repo matched/.test(panel), panel.replace(/\n+/g, ' | ').slice(0, 300))

  // Deploy stage (index 5), preflight only, no publish. Expected state is
  // exact: implementation and required checks are both unestablished
  // (single unit command, no impl items reported), so both derived
  // preflight boxes stay unchecked, the footer must say Not ready,
  // deployment must be Not observed, and no enabled publish/deploy
  // action may exist.
  await page.evaluate(() => document.querySelectorAll('.stage-step')[5].click())
  await page.getByRole('heading', { name: 'Deploy', exact: true }).waitFor({ timeout: 10000 })
  // Environment-scoped preflight (Astra slice 2 P2): attest in
  // Staging, Production must stay unattested, switching back
  // restores Staging's own attestations only.
  const manualLabels = ['Environment configured', 'Local storage initialized', 'Release settings reviewed']
  const setPreflightCheck = async (target, label, checked) => {
    const box = target.getByLabel(label)
    if (await box.isChecked() !== checked) await box.click()
    await box.and(target.locator(checked ? ':checked' : ':not(:checked)')).waitFor()
  }
  await page.getByLabel('Deployment environment').selectOption('Staging')
  await page.waitForTimeout(500)
  for (const label of manualLabels) await setPreflightCheck(page, label, true)
  await page.waitForTimeout(500)
  const stagingChecked = []
  for (const label of manualLabels) stagingChecked.push(await page.getByLabel(label).isChecked())
  await page.getByLabel('Deployment environment').selectOption('Production')
  await page.waitForTimeout(500)
  const productionLeaked = []
  for (const label of manualLabels) productionLeaked.push(await page.getByLabel(label).isChecked())
  await page.getByLabel('Deployment environment').selectOption('Staging')
  await page.waitForTimeout(500)
  const stagingRestored = []
  for (const label of manualLabels) stagingRestored.push(await page.getByLabel(label).isChecked())
  await page.getByLabel('Deployment environment').selectOption('Production')
  await page.waitForTimeout(500)
  const envScope = {
    stagingChecked: stagingChecked.every(Boolean),
    productionClean: productionLeaked.every((v) => !v),
    stagingRestored: stagingRestored.every(Boolean),
  }
  record('Preflight env scoped', Object.values(envScope).every(Boolean), JSON.stringify(envScope))
  for (const label of manualLabels) await setPreflightCheck(page, label, true)
  await page.waitForTimeout(800)
  const publishButtons = page.getByRole('button', { name: /publish|deploy now|release now/i })
  let enabledPublish = 0
  for (let i = 0; i < await publishButtons.count(); i++) {
    if (await publishButtons.nth(i).isEnabled()) enabledPublish++
  }
  const deployChecks = {
    heading: await page.getByRole('heading', { name: 'Deploy', exact: true }).isVisible(),
    notReady: await page.getByText('Not ready to deploy').isVisible(),
    readyToReleaseNo: await page.getByText(/No — preflight gate/).isVisible(),
    deploymentNotObserved: await page.getByText('Not observed', { exact: true }).isVisible(),
    correlationUnknown: await page.getByText(/Accepted .* vs deployed unknown/).isVisible(),
    implUnchecked: !(await page.getByLabel(/Implementation established/).isChecked()),
    requiredChecksUnchecked: !(await page.getByLabel(/Required checks established/).isChecked()),
    noUiPassedClaim: (await page.getByText('UI test cases passed').count()) === 0,
    missingNamed: await page.getByText(/Required checks not established: Build, Typecheck, UI tests/).first().isVisible(),
    envChecked: await page.getByLabel('Environment configured').isChecked(),
    noEnabledPublish: enabledPublish === 0,
  }
  record('Deploy (no publish)', Object.values(deployChecks).every(Boolean), JSON.stringify(deployChecks))
  await shot('07-deploy')
  // Positive run-A baseline (Astra PR #55 regression gap): establish
  // Development + Testing for run A (manual impl attestation + manual
  // required-check attestation, both labeled manual), approve both
  // stages so approvals persist, and verify both checkmarks show —
  // before export B must clear them.
  await page.evaluate(() => document.querySelectorAll('.stage-step')[3].click())
  await page.waitForTimeout(800)
  const implBoxes = page.locator('.phase-tasks input[type="checkbox"]')
  for (let i = 0; i < await implBoxes.count(); i++) {
    // Attestation toggles are locked async RMW: click + wait state.
    if (!(await implBoxes.nth(i).isChecked())) {
      await implBoxes.nth(i).click()
      await implBoxes.nth(i).and(page.locator(':checked')).waitFor()
    }
  }
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /continue to testing/i }).click()
  await page.waitForTimeout(800)
  for (const label of ['Manually attest Build', 'Manually attest Typecheck', 'Manually attest UI tests']) {
    const box = page.getByLabel(label)
    if (await box.count() && !(await box.isChecked())) {
      await box.click()
      await box.and(page.locator(':checked')).waitFor()
    }
  }
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /approve tests & continue/i }).click()
  await page.waitForTimeout(800)
  const baselineComplete = await page.evaluate(() =>
    [...document.querySelectorAll('.stage-step')].map((el) => el.classList.contains('complete')))
  const baselineApproved = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.includes('approved-v2')) return JSON.parse(localStorage.getItem(key))
    }
    return null
  })
  const baseline = {
    developmentComplete: baselineComplete[3] === true,
    testingComplete: baselineComplete[4] === true,
    approvedPersisted: Array.isArray(baselineApproved) && baselineApproved.includes(3) && baselineApproved.includes(4),
  }
  record('Run A checkmarks established', Object.values(baseline).every(Boolean), JSON.stringify({ ...baseline, baselineComplete, baselineApproved }))
  await shot('07a-run-a-established')
  const secondBridgePort = await freePort(null)
  const secondConnection = await startBridgeProcess(secondBridgePort)
  secondBridge = secondConnection.child
  const secondTab = await ctx.newPage()
  secondTab.on('pageerror', (error) => pageErrors.push(error.message))
  await secondTab.addInitScript(() => window.addEventListener('storage', (event) => {
    if (window.delayEvidenceEvents) event.stopImmediatePropagation()
  }))
  const delayEvidenceEvents = (delay) => secondTab.evaluate((delay) => {
    window.delayEvidenceEvents = delay
    if (!delay) window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage }))
  }, delay)
  await secondTab.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  await secondTab.locator('.stage-step').nth(3).click()
  await secondTab.getByLabel('Bridge URL').fill(`http://127.0.0.1:${secondBridgePort}`)
  await secondTab.getByLabel('Pairing code').fill(secondConnection.pairingCode)
  await secondTab.getByRole('button', { name: /connect bridge/i }).click()
  await secondTab.getByText(/Evidence: Repo matched/).waitFor()
  await secondTab.locator('.stage-step').nth(5).click()
  await secondTab.getByText(/Yes — preflight gate/).waitFor()
  const releaseCount = () => secondTab.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.endsWith(':releases')).flatMap((key) => JSON.parse(localStorage.getItem(key))).length)
  const withdrawnCheck = 'Environment configured'
  const confirmRelease = secondTab.getByRole('button', { name: 'Publish release', exact: true })
  await secondTab.getByRole('button', { name: 'Publish to production' }).click()
  await delayEvidenceEvents(true)
  await setPreflightCheck(page, withdrawnCheck, false)
  await page.getByText(/No — preflight gate/).waitFor()
  if (!await confirmRelease.isEnabled()) throw new Error('Expected stale preflight confirmation in tab 2')
  await confirmRelease.click()
  const stalePreflightNotice = secondTab.getByText(/Release not recorded: preflight is no longer ready/)
  await stalePreflightNotice.waitFor()
  record('Second tab rechecks withdrawn preflight at release confirmation', await releaseCount() === 0,
    'Tab 2 still showed ready, but tab 1 had durably withdrawn its environment attestation.')
  await secondTab.getByRole('button', { name: 'Cancel', exact: true }).click()
  await delayEvidenceEvents(false)
  await secondTab.getByText(/No — preflight gate/).waitFor()
  await setPreflightCheck(page, withdrawnCheck, true)
  await secondTab.getByText(/Yes — preflight gate/).waitFor()
  await stalePreflightNotice.waitFor({ state: 'hidden' })

  let signalPreflightRead, releasePreflightRead
  const preflightReadStarted = new Promise((resolve) => { signalPreflightRead = resolve })
  const preflightReadGate = new Promise((resolve) => { releasePreflightRead = resolve })
  const holdPreflightRead = async (route) => { signalPreflightRead(); await preflightReadGate; await route.continue() }
  await secondTab.route('**/api/repo/state', holdPreflightRead)
  try {
    await secondTab.getByRole('button', { name: 'Publish to production' }).click()
    await confirmRelease.click()
    await secondTab.getByText('Publishing release...').waitFor()
    await preflightReadStarted
    await delayEvidenceEvents(true)
    await setPreflightCheck(page, withdrawnCheck, false)
    await page.getByText(/No — preflight gate/).waitFor()
    releasePreflightRead()
    await secondTab.getByText(/Release not recorded:/).waitFor()
    record('Second tab rechecks withdrawn preflight at release completion', await releaseCount() === 0,
      'Tab 2 confirmed while ready; a stored attestation was withdrawn before its final evidence check completed.')
  } finally {
    releasePreflightRead()
    await secondTab.unroute('**/api/repo/state', holdPreflightRead)
    await delayEvidenceEvents(false)
  }
  await secondTab.getByText(/No — preflight gate/).waitFor()
  await setPreflightCheck(page, withdrawnCheck, true)
  await secondTab.getByText(/Yes — preflight gate/).waitFor()
  await secondTab.getByText(/Release not recorded:/).waitFor({ state: 'hidden' })

  const delayedWrite = async (whileResponseHeld, mode = 'written') => {
    const writeUrl = '**/api/handoff/write'
    let signalWritten, releaseResponse
    const written = new Promise((resolve) => { signalWritten = resolve })
    const responseGate = new Promise((resolve) => { releaseResponse = resolve })
    const holdResponse = async (route) => {
      try {
        const response = await route.fetch(mode === 'rejected' ? {
          postData: { ...route.request().postDataJSON(), expectedHead: '0'.repeat(40) },
        } : {})
        signalWritten(mode === 'rejected' ? (await response.json()).outcome === 'not-written' : response.ok())
        await responseGate
        if (mode === 'lost-response') await route.abort()
        else await route.fulfill({ response })
      } catch {
        signalWritten(false)
        await route.abort().catch(() => {})
      }
    }
    await page.route(writeUrl, holdResponse)
    try {
      await page.getByLabel('Your execution model').fill('e2e-fixture-model')
      await page.getByRole('button', { name: /confirm design/i }).click()
      await writeBtn.click()
      await page.getByRole('button', { name: /confirm (write|overwrite)/i }).click()
      if (!(await written)) throw new Error(`Unexpected bridge write outcome (${mode})`)
      const onDisk = JSON.parse(fs.readFileSync(handoffPath, 'utf8'))
      await whileResponseHeld(onDisk)
      const acknowledged = mode === 'lost-response'
        ? page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/handoff/write'))
        : page.waitForResponse((res) => res.url().endsWith('/api/handoff/write')).then((res) => res.finished())
      releaseResponse()
      await acknowledged
      return onDisk
    } finally {
      releaseResponse()
      await page.unroute(writeUrl, holdResponse)
    }
  }
  const waitForRecordedRun = (exported, target = page) => target.waitForFunction(({ runId }) =>
    Object.keys(localStorage).some((key) => key.includes('handoff-run')
      && JSON.parse(localStorage.getItem(key))?.runId === runId), exported.run, { timeout: 5000 })
  await page.getByText(/Yes — preflight gate/).waitFor()
  await page.locator('.stage-step').nth(3).click()
  const expectReleaseHeld = async (target) => {
    await target.getByRole('alert').filter({ hasText: /Repository handoff write not confirmed/ }).waitFor()
    await target.getByText(/No — preflight gate/).waitFor()
    if (!await target.locator('.approval-button').isDisabled()) throw new Error('Release action was enabled during an unconfirmed write')
  }
  expectedWriteError = /409/
  const rejected = await delayedWrite(async () => {
    await page.locator('.stage-step').nth(5).click()
    await expectReleaseHeld(page)
    await expectReleaseHeld(secondTab)
  }, 'rejected')
  await page.getByText(/Yes — preflight gate/).waitFor()
  await secondTab.getByText(/Yes — preflight gate/).waitFor()
  expectedWriteError = null
  record('Confirmed write rejection restores prior readiness', rejected.run.runId === handoff.run.runId,
    'The bridge rejected the write before changing files; readiness returned only after the rejection arrived')

  let resumeReleaseCheck
  const releaseCheckGate = new Promise((resolve) => { resumeReleaseCheck = resolve })
  const holdReleaseCheck = async (route) => { await releaseCheckGate; await route.continue() }
  await page.route('**/api/repo/state', holdReleaseCheck)
  let signalSecondCheck
  const secondCheckStarted = new Promise((resolve) => { signalSecondCheck = resolve })
  const holdSecondCheck = (route) => { signalSecondCheck(); return holdReleaseCheck(route) }
  await secondTab.route('**/api/repo/state', holdSecondCheck)
  await page.getByRole('button', { name: 'Publish to production' }).click()
  await page.getByRole('button', { name: 'Publish release', exact: true }).click()
  await delayEvidenceEvents(true)
  await secondTab.getByRole('button', { name: 'Publish to production' }).click()
  await secondTab.getByRole('button', { name: 'Publish release', exact: true }).click()
  await secondCheckStarted
  await page.locator('.stage-step').nth(3).click()
  const handoffB = await delayedWrite(async () => {
    await page.locator('.stage-step').nth(5).click()
    await expectReleaseHeld(page)
    resumeReleaseCheck()
    await page.getByText(/Release not recorded:/).waitFor()
    await secondTab.getByText(/Release not recorded:/).waitFor()
    const releases = await page.evaluate(() => Object.keys(localStorage)
      .filter((key) => key.endsWith(':releases')).flatMap((key) => JSON.parse(localStorage.getItem(key))))
    record('Unacknowledged write blocks in-flight release recording', releases.length === 0,
      'A was Repo matched at click; B was on disk before A’s release check completed. No local release was saved.')
    record('Second tab rechecks pending writes at release completion', await releaseCount() === 0,
      'Tab 2 began publishing A; tab 1 wrote B, and tab 2 rejected A before B was acknowledged even with storage events delayed.')
  })
  await page.unroute('**/api/repo/state', holdReleaseCheck)
  await secondTab.unroute('**/api/repo/state', holdSecondCheck)
  await delayEvidenceEvents(false)
  await waitForRecordedRun(handoffB)
  await page.getByText(/No — preflight gate/).waitFor()
  record('Delayed write supersedes ready evidence after leaving Development',
    handoffB.run.specDigest === handoff.run.specDigest
      && !(await page.getByLabel(/Implementation established/).isChecked())
      && !(await page.getByLabel(/Required checks established/).isChecked()), 'Readiness stayed blocked from write dispatch through supersession')
  record('New confirmation fresh run B', handoffB.run.runId !== handoff.run.runId && handoffB.run.baseCommit === head, 'A=' + handoff.run.runId.slice(0,12) + ' B=' + handoffB.run.runId.slice(0,12) + ' Bbase=' + handoffB.run.baseCommit?.slice(0,7) + ' head=' + head.slice(0,7))
  // Stale checkmarks (Astra slice 2 P2): with run B exported and no
  // result answering it, Development/Testing must not display
  // complete and Deploy stays not ready.
  await page.evaluate(() => document.querySelectorAll('.stage-step')[5].click())
  await page.waitForTimeout(800)
  const stepComplete = await page.evaluate(() =>
    [...document.querySelectorAll('.stage-step')].map((el) => el.classList.contains('complete')))
  const approvedAfterB = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.includes('approved-v2')) return JSON.parse(localStorage.getItem(key))
    }
    return null
  })
  const staleChecks = {
    developmentNotComplete: stepComplete[3] === false,
    testingNotComplete: stepComplete[4] === false,
    deployNotReady: await page.getByText('Not ready to deploy').isVisible(),
    persistedApprovalsRemoved: Array.isArray(approvedAfterB) && !approvedAfterB.includes(3) && !approvedAfterB.includes(4),
  }
  record('Run B clears stale checkmarks', Object.values(staleChecks).every(Boolean), JSON.stringify({ ...staleChecks, stepComplete }))
  await shot('07b-run-b-stale-checkmarks')
  const writeCompletedResult = (exported, filename, agent) => {
    const resultPath = path.join(outputDir, filename)
    const { runId, specDigest, handoffDigest, baseCommit } = exported.run
    fs.writeFileSync(resultPath, JSON.stringify({
      ...result,
      ctxId: exported.ctxId,
      project: { name: exported.project.name },
      run: { runId, specDigest, handoffDigest, baseCommit, headCommit: head },
      changedFiles: baseCommit === head ? [] : result.changedFiles,
      agent: { name: agent },
      tasks: [...exported.tasks, ...exported.implementation].map(({ id }) => ({ id, status: 'done' })),
      verification: ['bun run build', 'bunx tsc --noEmit', 'bun test tests/', 'bun run e2e']
        .map((command) => ({ command, status: 'passed' })),
    }))
    return resultPath
  }
  const setFrontend = async (target, frontend) => {
    await target.getByRole('button', { name: 'Manage stack' }).click()
    await target.getByLabel('Frontend', { exact: true }).selectOption(frontend)
    await target.getByRole('button', { name: 'Save stack' }).click()
  }
  const downloadHandoff = async (target, filename) => {
    await target.getByLabel('Your execution model').fill('e2e-fixture-model')
    await target.getByRole('button', { name: /confirm design/i }).click()
    const [download] = await Promise.all([
      target.waitForEvent('download'),
      target.getByRole('button', { name: /download bikinpakeai-handoff/i }).click(),
    ])
    const file = path.join(outputDir, filename)
    await download.saveAs(file)
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  await page.locator('.stage-step').nth(3).click()
  const resultBPath = writeCompletedResult(handoffB, 'result-b.v3.json', 'Strict provenance fixture B')
  const importResultInput = page.getByLabel('Import run result JSON file')
  const replayRejected = page.locator('.import-error').filter({ hasText: /runId mismatch/ })
  await importResultInput.setInputFiles(path.join(outputDir, 'result.v3.json'))
  await replayRejected.waitFor()
  await importResultInput.setInputFiles(resultBPath)
  const attachedB = page.getByRole('status').filter({ hasText: /Agent-reported result attached: Strict provenance fixture B/ })
  await attachedB.waitFor()
  const originalFrontend = handoffB.repository.stack.Frontend
  await setFrontend(page, originalFrontend === 'Next.js' ? 'Vue' : 'Next.js')
  const otherHandoff = await downloadHandoff(page, 'handoff-other-stack.v3.json')
  await page.getByRole('button', { name: /disconnect bridge/i }).click()
  await setFrontend(page, originalFrontend)
  await attachedB.waitFor()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await attachedB.waitFor()
  await importResultInput.setInputFiles(resultBPath)
  await page.getByText(/Imported agent-reported result from Strict provenance fixture B/).waitFor()
  await page.locator('.stage-step').nth(5).click()
  for (const label of manualLabels) await setPreflightCheck(page, label, true)
  const strictRestored = {
    otherSpecConnected: otherHandoff.ctxId !== handoffB.ctxId && otherHandoff.run.repositoryId !== null,
    implementationEstablished: await page.getByLabel(/Implementation established/).isChecked(),
    checksEstablished: await page.getByLabel(/Required checks established/).isChecked(),
    evidenceHeld: await page.getByText(/Release gate blocked: bridge evidence is Agent reported/).isVisible(),
    releaseHeld: await page.getByText(/No — preflight gate/).isVisible(),
  }
  await page.locator('.stage-step').nth(3).click()
  await secondTab.locator('.stage-step').nth(3).click()
  const manualMode = page.getByRole('button', { name: /return to manual mode/i })
  const canExplicitlyReturn = await manualMode.isVisible()
  if (canExplicitlyReturn) await manualMode.click()
  const pollMarker = 'Second tab observation after manual reset'
  const markSecondPoll = async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const headers = response.headers()
    delete headers['content-length']
    await route.fulfill({ status: response.status(), headers, json: { ...body, repo: { ...body.repo, repoName: pollMarker } } })
  }
  await secondTab.route('**/api/repo/state', markSecondPoll)
  await secondTab.getByRole('button', { name: /refresh repo state/i }).click()
  await secondTab.getByText(pollMarker, { exact: false }).waitFor()
  await secondTab.unroute('**/api/repo/state', markSecondPoll)
  await page.locator('.stage-step').nth(5).click()
  record('Connected run stays strict across spec round-trip', Object.values(strictRestored).every(Boolean)
    && canExplicitlyReturn, JSON.stringify({ ...strictRestored, canExplicitlyReturn }))
  record('Second tab refresh respects explicit manual reset',
    await page.getByText(/Yes — preflight gate/).isVisible()
      && await secondTab.getByRole('button', { name: /disconnect bridge/i }).isVisible(),
    'The connected tab refreshed after the explicit manual return without relatching the disconnected tab')
  await page.locator('.stage-step').nth(3).click()
  fs.copyFileSync(resultBPath, path.join(bound, 'bikinpakeai-result.v3.json'))
  bridge.kill()
  await new Promise((resolve) => bridge.once('exit', resolve))
  await startBridge()
  await page.getByLabel('Bridge URL').fill(`http://127.0.0.1:${port}`)
  await page.getByLabel('Pairing code').fill(code)
  await page.getByRole('button', { name: /connect bridge/i }).click()
  await page.getByText(/Evidence: Repo matched/).waitFor()
  await page.locator('.stage-step').nth(5).click()
  await page.getByText(/Yes — preflight gate/).waitFor()
  await secondTab.locator('.stage-step').nth(3).click()
  await secondTab.getByLabel('Import run result JSON file').setInputFiles(resultBPath)
  await secondTab.getByText(/Imported agent-reported result from Strict provenance fixture B/).waitFor()
  await secondTab.getByRole('button', { name: /refresh repo state/i }).click()
  await secondTab.getByText(/Evidence: Repo matched/).waitFor()
  await secondTab.locator('.stage-step').nth(5).click()
  await secondTab.getByText(/Yes — preflight gate/).waitFor()
  await secondTab.route('**/api/repo/state', () => {})
  await secondTab.getByRole('button', { name: 'Publish to production' }).click()
  await delayEvidenceEvents(true)
  await page.locator('.stage-step').nth(3).click()
  const delayedStack = await delayedWrite(async () => {
    await setFrontend(page, originalFrontend === 'Next.js' ? 'Vue' : 'Next.js')
  })
  await waitForRecordedRun(delayedStack)
  await secondTab.waitForFunction(() => Object.keys(localStorage)
    .filter((key) => key.endsWith(':handoff-write-holds')).every((key) => JSON.parse(localStorage.getItem(key)).length === 0))
  const staleConfirmation = secondTab.getByRole('button', { name: 'Publish release', exact: true })
  if (!await staleConfirmation.isEnabled()) throw new Error('Expected tab 2 to still show its stale ready confirmation')
  await staleConfirmation.click()
  await secondTab.getByText(/Release not recorded: preflight is no longer ready/).waitFor()
  record('Second tab rechecks acknowledged export at release confirmation', await releaseCount() === 0,
    'Tab 2 held an open confirmation for B; tab 1 acknowledged a replacement and removed the hold before tab 2 confirmed.')
  await delayEvidenceEvents(false)
  await secondTab.getByRole('button', { name: 'Cancel', exact: true }).click()
  await secondTab.getByText(/No — preflight gate/).waitFor()
  await secondTab.close()
  await setFrontend(page, originalFrontend)
  await page.getByText(/superseded history/).first().waitFor()
  await importResultInput.setInputFiles(resultBPath)
  await replayRejected.waitFor()
  await page.locator('.stage-step').nth(5).click()
  await page.getByText(/No — preflight gate/).waitFor()
  record('Delayed write supersedes ready evidence after stack round-trip',
    delayedStack.run.specDigest === handoffB.run.specDigest && delayedStack.run.runId !== handoffB.run.runId
      && !(await page.getByLabel(/Implementation established/).isChecked())
      && !(await page.getByLabel(/Required checks established/).isChecked()), 'Confirmed write survived spec drift; old result replay rejected')
  await page.locator('.stage-step').nth(3).click()
  let newerDownload
  const olderWrite = await delayedWrite(async () => {
    await page.getByRole('button', { name: /cancel confirmation/i }).click()
    newerDownload = await downloadHandoff(page, 'handoff-newer-download.v3.json')
  })
  await page.getByText(new RegExp(`Wrote .*${olderWrite.run.runId.slice(0, 12)}`)).waitFor()
  await waitForRecordedRun(newerDownload)
  await importResultInput.setInputFiles(writeCompletedResult(olderWrite, 'result-older-write.v3.json', 'Older write fixture'))
  await replayRejected.waitFor()
  record('Delayed write cannot replace a newer successful export',
    olderWrite.run.specDigest === newerDownload.run.specDigest && olderWrite.run.runId !== newerDownload.run.runId,
    'The newer download stayed active after the older same-spec write response')
  const readyBeforeLostResponse = writeCompletedResult(newerDownload, 'result-before-lost-response.v3.json', 'Ready before lost response')
  fs.copyFileSync(readyBeforeLostResponse, path.join(bound, 'bikinpakeai-result.v3.json'))
  await importResultInput.setInputFiles(readyBeforeLostResponse)
  await page.getByText(/Imported agent-reported result from Ready before lost response/).waitFor()
  await page.getByRole('button', { name: /refresh repo state/i }).click()
  await page.getByText(/Evidence: Repo matched/).waitFor()
  await page.locator('.stage-step').nth(5).click()
  await page.getByText(/Yes — preflight gate/).waitFor()
  await page.locator('.stage-step').nth(3).click()
  expectedWriteError = /ERR_FAILED/
  const unacknowledged = await delayedWrite(async () => {}, 'lost-response')
  await page.getByText(/Write outcome unknown/).first().waitFor()
  expectedWriteError = null
  await page.locator('.stage-step').nth(5).click()
  await expectReleaseHeld(page)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expectReleaseHeld(page)
  await page.locator('.stage-step').nth(3).click()
  await manualMode.click()
  await page.locator('.stage-step').nth(5).click()
  await expectReleaseHeld(page)
  record('Lost write response keeps release blocked across reload and manual mode',
    unacknowledged.run.specDigest === newerDownload.run.specDigest && unacknowledged.run.runId !== newerDownload.run.runId,
    'Real bridge write landed; client lost its HTTP response and could not release from old evidence')
  await page.locator('.stage-step').nth(2).click()
  await exerciseDesignStarters(page)
  record('Design starter interactions', true, 'Design and Deploy copy isolation, shared canvases, booking, CRUD creation and picker reset, notes, replacement')
  await exercisePartialStarterImport(page)
  record('Partial starter snapshot isolation', true, 'Orphan remains isolated while original and newly appended copies navigate normally')
  await ctx.close()

  bridge.kill()
  await new Promise((resolve) => bridge.once('exit', resolve))
  await startBridge()
  const pendingContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const pendingPage = await pendingContext.newPage()
  const openStage = (target, index) => target.locator('.stage-step').nth(index).press('Enter')
  pendingPage.on('pageerror', (error) => pageErrors.push(error.message))
  let heldPolls = 0
  await pendingPage.route('**/api/repo/state', () => { heldPolls++ })
  const openBlankDevelopment = async (target, name) => {
    await target.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
    await target.fill('#new-project-name', name)
    await target.evaluate(() => document.querySelector('input[value="blank"]').click())
    await target.getByRole('button', { name: /create project/i }).click()
    await target.getByRole('button', { name: /generate tasks & continue/i }).click()
    await target.getByRole('button', { name: /approve tasks & start design/i }).click()
    await target.getByRole('button', { name: /approve design & continue|continue without screens/i }).click()
  }
  await openBlankDevelopment(pendingPage, 'Pending Spec Switch E2E')
  const pendingX = await downloadHandoff(pendingPage, 'handoff-pending-x.v3.json')
  const frontendX = pendingX.repository.stack.Frontend
  await setFrontend(pendingPage, frontendX === 'Next.js' ? 'Vue' : 'Next.js')
  const pendingY = await downloadHandoff(pendingPage, 'handoff-pending-y.v3.json')
  const waitForPendingRun = (exported) => pendingPage.getByRole('alert')
    .filter({ hasText: `Run ${exported.run.runId.slice(0, 12)} is exported but no result answers it yet` }).waitFor()
  await waitForPendingRun(pendingY)
  await pendingPage.getByLabel('Bridge URL').fill(`http://127.0.0.1:${port}`)
  await pendingPage.getByLabel('Pairing code').fill(code)
  await pendingPage.getByRole('button', { name: /connect bridge/i }).click()
  const disconnectPending = pendingPage.getByRole('button', { name: /disconnect bridge/i })
  await disconnectPending.waitFor()
  await setFrontend(pendingPage, frontendX)
  await waitForPendingRun(pendingX)
  await disconnectPending.click()
  const importCompleted = async (exported, filename, agent) => {
    await pendingPage.getByLabel('Import run result JSON file').setInputFiles(writeCompletedResult(exported, filename, agent))
    await pendingPage.getByText(`Imported agent-reported result from ${agent}`, { exact: false }).waitFor()
    await openStage(pendingPage, 5)
    for (const label of manualLabels) await setPreflightCheck(pendingPage, label, true)
  }
  await importCompleted(pendingX, 'result-pending-x.v3.json', 'Pending spec X fixture')
  const pendingGate = {
    offlineExportsForDifferentSpecs: pendingX.run.repositoryId === null && pendingY.run.repositoryId === null
      && pendingX.run.specDigest !== pendingY.run.specDigest,
    implementationEstablished: await pendingPage.getByLabel(/Implementation established/).isChecked(),
    checksEstablished: await pendingPage.getByLabel(/Required checks established/).isChecked(),
    evidenceHeld: await pendingPage.getByText(/Release gate blocked: bridge evidence is Agent reported/).isVisible(),
    releaseHeld: await pendingPage.getByText(/No — preflight gate/).isVisible(),
  }
  record('Pending spec switch stays strict without refresh', Object.values(pendingGate).every(Boolean),
    JSON.stringify({ ...pendingGate, heldPolls }))
  await openStage(pendingPage, 3)
  await pendingPage.evaluate(() => {
    const originalClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download === 'bikinpakeai-handoff.v3.json') {
        window.bindingAtDownload = Object.keys(localStorage)
          .filter((key) => key.endsWith(':handoff-run'))
          .map((key) => JSON.parse(localStorage.getItem(key)))
        HTMLAnchorElement.prototype.click = originalClick
      }
      return originalClick.call(this)
    }
  })
  const offlineZ = await downloadHandoff(pendingPage, 'handoff-offline-z.v3.json')
  const bindingAtDownload = await pendingPage.evaluate(({ runId, handoffDigest }) =>
    window.bindingAtDownload?.some((binding) => binding?.runId === runId && binding.handoffDigest === handoffDigest), offlineZ.run)
  record('Download exposes only a recorded handoff', bindingAtDownload === true,
    'The exact fresh binding was persisted when the browser download was dispatched')
  if (!bindingAtDownload) throw new Error('Fresh handoff download raced ahead of its persisted binding')
  await importCompleted(offlineZ, 'result-offline-z.v3.json', 'New offline Z fixture')
  record('New offline run may qualify without repo match', offlineZ.run.repositoryId === null
    && offlineZ.run.specDigest === pendingX.run.specDigest && offlineZ.run.runId !== pendingX.run.runId
    && await pendingPage.getByText(/Evidence mode: manual — Agent reported is accepted/).isVisible()
    && await pendingPage.getByText(/Yes — preflight gate/).isVisible(), 'Fresh offline export and exact result, no manual reset')

  const beginDelayedClipboard = async () => {
    await openStage(pendingPage, 3)
    await pendingPage.evaluate(() => {
      window.heldClipboard = null
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (text) => new Promise((resolve) => { window.heldClipboard = { text, resolve } }) },
      })
    })
    await pendingPage.getByLabel('Your execution model').fill('e2e-fixture-model')
    await pendingPage.getByRole('button', { name: /confirm design/i }).click()
    await pendingPage.getByRole('button', { name: /copy agent prompt/i }).click()
    await pendingPage.waitForFunction(() => window.heldClipboard !== null)
    return pendingPage.evaluate(() => ({
      runId: window.heldClipboard.text.match(/runId: `(run-[^`]+)`/)[1],
      handoffDigest: window.heldClipboard.text.match(/handoffDigest: `([^`]+)`/)[1],
    }))
  }
  const delayedClipboard = async (whileCopyHeld) => {
    const { runId } = await beginDelayedClipboard()
    await whileCopyHeld()
    await pendingPage.evaluate(() => window.heldClipboard.resolve())
    await waitForRecordedRun({ run: { runId } }, pendingPage)
    return pendingPage.evaluate(({ runId }) => Object.keys(localStorage)
      .filter((key) => key.endsWith(':handoff-run')).map((key) => JSON.parse(localStorage.getItem(key)))
      .find((binding) => binding?.runId === runId), { runId })
  }
  await pendingPage.getByText(/Yes — preflight gate/).waitFor()
  const navigatedCopy = await delayedClipboard(async () => {
    await openStage(pendingPage, 5)
    await pendingPage.getByText(/Clipboard export not confirmed/).waitFor()
    await pendingPage.getByText(/No — preflight gate/).waitFor()
  })
  await pendingPage.getByText(/No — preflight gate/).waitFor()
  record('Delayed copy supersedes ready evidence after leaving Development',
    navigatedCopy.specDigest === offlineZ.run.specDigest && navigatedCopy.runId !== offlineZ.run.runId,
    'The Clipboard promise completed after navigating to Deploy; the old gate closed')

  await openStage(pendingPage, 3)
  const navigatedHandoff = { ...offlineZ, run: navigatedCopy }
  await importCompleted(navigatedHandoff, 'result-after-navigated-copy.v3.json', 'Delayed copy fixture')
  await pendingPage.getByText(/Yes — preflight gate/).waitFor()
  const stackCopy = await delayedClipboard(() => setFrontend(pendingPage, frontendX === 'Next.js' ? 'Vue' : 'Next.js'))
  await setFrontend(pendingPage, frontendX)
  await pendingPage.getByLabel('Import run result JSON file').setInputFiles(path.join(outputDir, 'result-after-navigated-copy.v3.json'))
  await pendingPage.locator('.import-error').filter({ hasText: /runId mismatch/ }).waitFor()
  await openStage(pendingPage, 5)
  await pendingPage.getByText(/No — preflight gate/).waitFor()
  record('Delayed copy supersedes ready evidence after stack round-trip',
    stackCopy.specDigest === navigatedCopy.specDigest && stackCopy.runId !== navigatedCopy.runId,
    'Clipboard success was recorded for the originating spec while another stack was active; stale replay rejected')

  await openStage(pendingPage, 3)
  await importCompleted({ ...offlineZ, run: stackCopy }, 'result-before-cross-tab-copy.v3.json', 'Before cross-tab copy')
  await pendingPage.getByText(/Yes — preflight gate/).waitFor()
  const copyTab = await pendingContext.newPage()
  copyTab.on('pageerror', (error) => pageErrors.push(error.message))
  await copyTab.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  await openStage(copyTab, 3)
  const olderCopy = await beginDelayedClipboard()
  const winningCopy = await downloadHandoff(copyTab, 'handoff-cross-tab-winner.v3.json')
  await pendingPage.evaluate(() => window.heldClipboard.resolve())
  await pendingPage.getByText(/Copy finished after the export context changed/).waitFor()
  const olderHandoff = { ...offlineZ, run: { ...offlineZ.run, ...olderCopy } }
  await pendingPage.getByLabel('Import run result JSON file').setInputFiles(writeCompletedResult(olderHandoff, 'result-old-cross-tab-copy.v3.json', 'Stale cross-tab copy'))
  await pendingPage.locator('.import-error').filter({ hasText: /runId mismatch/ }).waitFor()
  await waitForRecordedRun(winningCopy, pendingPage)
  await importCompleted(winningCopy, 'result-cross-tab-winner.v3.json', 'Cross-tab winner')
  await pendingPage.getByText(/Yes — preflight gate/).waitFor()
  record('Delayed clipboard cannot supersede a newer export in another tab',
    winningCopy.run.runId !== olderCopy.runId && winningCopy.run.specDigest === stackCopy.specDigest,
    'Tab 1 copied last, but tab 2 reserved later; tab 1’s result was rejected and tab 2’s result establishes readiness.')
  await copyTab.close()

  await openStage(pendingPage, 3)
  await pendingPage.evaluate(() => {
    const setItem = Storage.prototype.setItem
    window.failExportKey = ':handoff-write-holds'
    Storage.prototype.setItem = function (key, value) {
      if (window.failExportKey && key.endsWith(window.failExportKey)) throw new DOMException('Injected quota failure', 'QuotaExceededError')
      return setItem.call(this, key, value)
    }
    window.clipboardCalls = 0
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { window.clipboardCalls++ } },
    })
  })
  await pendingPage.getByLabel('Your execution model').fill('e2e-fixture-model')
  await pendingPage.getByRole('button', { name: /confirm design/i }).click()
  const copyButton = pendingPage.getByRole('button', { name: /copy agent prompt/i })
  await copyButton.click()
  await pendingPage.getByText(/Handoff not copied: its export reservation could not be saved/).waitFor()
  record('Clipboard reservation quota failure prevents dispatch',
    await pendingPage.evaluate(() => window.clipboardCalls === 0), 'Clipboard was never called without a durable reservation.')
  await pendingPage.getByRole('button', { name: 'Dismiss notification' }).press('Enter')

  await pendingPage.evaluate(() => { window.failExportKey = ':handoff-run' })
  await copyButton.click()
  await pendingPage.getByText(/Clipboard export could not be confirmed/).waitFor()
  await waitForRecordedRun(winningCopy, pendingPage)
  await openStage(pendingPage, 5)
  await pendingPage.getByText(/No — preflight gate/).waitFor()
  const dispatchedBeforeFailure = await pendingPage.evaluate(() => window.clipboardCalls === 1)
  await pendingPage.reload({ waitUntil: 'domcontentloaded' })
  await openStage(pendingPage, 5)
  await pendingPage.getByText(/Clipboard export not confirmed/).waitFor()
  await pendingPage.getByText(/No — preflight gate/).waitFor()
  record('Clipboard binding quota failure keeps earlier result blocked after reload',
    dispatchedBeforeFailure && await pendingPage.locator('.approval-button').isDisabled(),
    'The copy succeeded but its binding could not be saved. The earlier run remains blocked by the durable reservation.')
  await pendingContext.close()

  // Queue both exports of A behind the evidence lock, then persist B
  // with A in its same-spec ancestry before either callback can run.
  const exportContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const queuedPage = await exportContext.newPage()
  queuedPage.on('pageerror', (error) => pageErrors.push(error.message))
  await openBlankDevelopment(queuedPage, 'Queued Export E2E')
  const queuedA = await downloadHandoff(queuedPage, 'handoff-queued-a.v3.json')
  const supersedingTab = await exportContext.newPage()
  await supersedingTab.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  const keys = await supersedingTab.evaluate((runId) => {
    const history = Object.keys(localStorage).find((key) => key.endsWith(':handoff-run') && JSON.parse(localStorage.getItem(key))?.runId === runId)
    if (!history) throw new Error('Queued run is missing from persisted history')
    const prefix = history.slice(0, -'handoff-run'.length)
    return { history, holds: `${prefix}handoff-write-holds`, lock: `${prefix.slice('studio-v1:'.length)}handoff-evidence-lock` }
  }, queuedA.run.runId)
  await supersedingTab.evaluate((lock) => {
    void navigator.locks.request(lock, () => new Promise((resolve) => { window.releaseExportLock = resolve }))
  }, keys.lock)
  await supersedingTab.waitForFunction(() => typeof window.releaseExportLock === 'function')
  await queuedPage.evaluate(({ holds }) => {
    window.queuedDispatch = { clipboard: 0, downloads: 0, reservations: 0 }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { window.queuedDispatch.clipboard++ } },
    })
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === holds) window.queuedDispatch.reservations++
      return set.call(this, key, value)
    }
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download === 'bikinpakeai-handoff.v3.json') window.queuedDispatch.downloads++
      return click.call(this)
    }
  }, keys)
  await queuedPage.getByRole('button', { name: /copy agent prompt/i }).click()
  await queuedPage.getByRole('button', { name: /download bikinpakeai-handoff/i }).click()
  await supersedingTab.waitForFunction(async (lock) => (await navigator.locks.query()).pending.filter(({ name }) => name === lock).length === 2, keys.lock)
  await supersedingTab.evaluate(async ({ history, lock }) => {
    const prior = JSON.parse(localStorage.getItem(history))
    localStorage.setItem(history, JSON.stringify({ ...prior, runId: `run-${crypto.randomUUID()}`,
      exportGeneration: prior.exportGeneration + 1, supersededRunIds: [...(prior.supersededRunIds ?? []), prior.runId] }))
    window.releaseExportLock()
    // Wait behind both dispatch callbacks, without relying on toast order.
    await navigator.locks.request(lock, () => {})
  }, keys)
  const queuedDispatch = await queuedPage.evaluate(() => window.queuedDispatch)
  record('Astra F4: superseded queued export dispatches nothing',
    Object.values(queuedDispatch).every((count) => count === 0), JSON.stringify(queuedDispatch))
  await exportContext.close()

  record('Mobile overflow zero', mobileOverflows.length > 0 && mobileOverflows.every((o) => o.overflow <= 0), JSON.stringify(mobileOverflows))
  record('No page errors', pageErrors.length === 0, pageErrors.join('; ') || 'none')
  record('No console errors', consoleErrors.length === 0, consoleErrors.join('; ') || 'none')


  fs.writeFileSync(path.join(outputDir, 'report.json'),
    JSON.stringify({ bound, baseHead, head, ctxId: handoff.ctxId, stages, mobileOverflows, pageErrors, consoleErrors }, null, 2))
  reportWritten = true
  console.log('STAGES', JSON.stringify(stages, null, 2))
} catch (e) {
  runError = e
  throw e
} finally {
  if (!reportWritten) {
    try {
      fs.writeFileSync(path.join(outputDir, 'report.json'),
        JSON.stringify({ stages, mobileOverflows, pageErrors, consoleErrors, error: runError ? String(runError.stack || runError) : 'run did not complete' }, null, 2))
    } catch { /* diagnostics best-effort; exit code still fails */ }
  }
  await browser?.close().catch(() => {})
  bridge?.kill()
  secondBridge?.kill()
  fs.rmSync(bound, { recursive: true, force: true })
}

const EXPECTED_STAGES = ['Planning','Tasks','Design','Development bridge','Confirmation gate','Confirmation accepted','Checklist flip invalidates consent','Cancel zero dispatch','A-B-A re-confirm','Stale preview zero write','Handoff write','Handoff binding','Worker fixture tests','Head drift invalidates consent','Result v3 accept + Repo matched','Consent ends at acceptance','Selected command locally verified','Testing','Disconnect reimport stays strict','Reconnect restores Repo matched','Preflight env scoped','Deploy (no publish)','Run A checkmarks established','New confirmation fresh run B','Run B clears stale checkmarks','Connected run stays strict across spec round-trip','Design starter interactions','Partial starter snapshot isolation','Pending spec switch stays strict without refresh','New offline run may qualify without repo match','Mobile overflow zero','No page errors','No console errors']
const EXPECTED_EXPORT_RACES = [
  'Confirmed write rejection restores prior readiness',
  'Unacknowledged write blocks in-flight release recording',
  'Second tab rechecks pending writes at release completion',
  'Second tab rechecks acknowledged export at release confirmation',
  'Second tab rechecks withdrawn preflight at release confirmation',
  'Second tab rechecks withdrawn preflight at release completion',
  'Second tab refresh respects explicit manual reset',
  'Download exposes only a recorded handoff',
  'Delayed write supersedes ready evidence after leaving Development',
  'Delayed write supersedes ready evidence after stack round-trip',
  'Delayed write cannot replace a newer successful export',
  'Lost write response keeps release blocked across reload and manual mode',
  'Delayed copy supersedes ready evidence after leaving Development',
  'Delayed copy supersedes ready evidence after stack round-trip',
  'Delayed clipboard cannot supersede a newer export in another tab',
  'Clipboard reservation quota failure prevents dispatch',
  'Clipboard binding quota failure keeps earlier result blocked after reload',
  'Astra F4: superseded queued export dispatches nothing',
]
const missing = [...EXPECTED_STAGES, ...EXPECTED_EXPORT_RACES].filter((name) => !stages.some((s) => s.stage === name))
if (missing.length) console.error('E2E MISSING STAGES: ' + missing.join(', '))
const failed = [...stages.filter((s) => !s.pass), ...missing.map((stage) => ({ stage }))]
if (failed.length) {
  console.error(`E2E FAILED: ${failed.map((s) => s.stage).join(', ')}`)
  process.exit(1)
}
console.log(`E2E PASS: ${stages.length}/${stages.length} stages`)

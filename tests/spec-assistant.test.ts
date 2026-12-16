import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_CONTEXT_BYTES,
  SpecAssistantSession,
  appendCriterion,
  buildSpecContext,
  buildSpecPreview,
  validateProposalObject,
  validateProposals,
  validateSpecContext,
  type SpecTransport,
} from '../src/spec-assistant'
import {
  SPEC_PROVIDER_ENDPOINT,
  buildProviderBody,
  fetchSpecProposals,
} from '../bridge/spec-assistant'
import { createBridge } from '../bridge/bridge'
import { planFingerprint, type ProjectPlan } from '../src/planning'
import {
  composeProjectSnapshot,
  exportableSessionState,
  type StorageLike,
} from '../src/project-snapshot'
import { getStoredSessionState } from '../src/model'
import { projectKey } from '../src/storage-keys'

const KEY = 'sk-synthetic-bridge-custody-canary-1234567890'
const plan: ProjectPlan = {
  overview: 'Inventory for a small shop "quoted"\nsecond line — ünïcode',
  requirements: [
    { id: 'req-secret-id', text: 'Search items', priority: 'High', branch: 'features', note: 'NOTE-CANARY' },
    { id: 'req-2', text: 'Export items', priority: 'Low', branch: 'data', note: '' },
  ],
  flows: [{ id: 'flow-1', name: 'Restock', steps: 'Count > Order > Receive', branch: 'operations' }],
  scope: [true, false],
  criteria: ['Search returns matching items.'],
}
const validProposals = {
  gaps: [
    { finding: 'No rule for negative stock counts.', criterion: 'Stock count never goes below zero.' },
    { finding: 'Export format is unspecified.', criterion: null },
  ],
  criteria: [{ criterion: 'Export produces a CSV with one row per item.' }],
}
const validContent = JSON.stringify(validProposals)
const providerBody = (content: string) =>
  JSON.stringify({
    id: 'chatcmpl-test',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { total_tokens: 10 },
  })
type RecordedCall = { url: string; init: RequestInit }
function mockFetch(handler: (call: RecordedCall) => Promise<Response> | Response) {
  const calls: RecordedCall[] = []
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { calls, fetchFn }
}
const okTransport = (): { calls: unknown[]; transport: SpecTransport } => {
  const calls: unknown[] = []
  return {
    calls,
    transport: async (input) => {
      calls.push(input)
      return { ok: true, proposals: validProposals }
    },
  }
}

test('consent: nothing sent on review; one explicit send is one transport call', async () => {
  const { calls, transport } = okTransport()
  const session = new SpecAssistantSession()
  expect(session.review(plan, 'req-consent-1').phase).toBe('preview')
  expect(calls.length).toBe(0)
  const [first] = await Promise.all([
    session.send(plan, transport, '123456'),
    session.send(plan, transport, '123456'),
  ])
  expect(first.phase).toBe('results')
  expect(calls.length).toBe(1)
  await session.send(plan, transport, '123456')
  expect(calls.length).toBe(1)
})

test('preview exact and minimal: allowlisted context, no canaries, no key', () => {
  const result = buildSpecPreview(plan, 'req-preview-1')
  if (!result.ok) throw new Error('expected preview')
  for (const canary of ['req-secret-id', 'NOTE-CANARY', 'High', 'features', 'scope', KEY])
    expect(result.preview.contextJson).not.toContain(canary)
  expect(buildSpecContext(plan)).toEqual({
    overview: plan.overview,
    requirements: [{ text: 'Search items' }, { text: 'Export items' }],
    flows: [{ name: 'Restock', steps: 'Count > Order > Receive' }],
    criteria: ['Search returns matching items.'],
  })
  expect(validateSpecContext(result.preview.contextJson)).toEqual(buildSpecContext(plan))
  const body = JSON.parse(buildProviderBody(result.preview.contextJson))
  expect(body.messages[1].content).toBe(result.preview.contextJson)
  expect(body.store).toBe(false)
})

test('oversized blocks preview; strict context validation fails closed', () => {
  const big: ProjectPlan = { ...plan, overview: 'x'.repeat(MAX_CONTEXT_BYTES) }
  expect(buildSpecPreview(big, 'req-big-0001')).toEqual({ ok: false, error: 'too-large' })
  for (const bad of [
    'not json',
    '{"overview":"x"}',
    JSON.stringify({ overview: 'x', requirements: [], flows: [], criteria: [], extra: 1 }),
    JSON.stringify({ overview: 'x', requirements: [{ text: 'a', id: '1' }], flows: [], criteria: [] }),
    JSON.stringify({ overview: 'x', requirements: [], flows: [{ name: 'f' }], criteria: [] }),
    JSON.stringify({ overview: 'x', requirements: [], flows: [], criteria: [1] }),
    JSON.stringify({ overview: 'x', requirements: Array(201).fill({ text: 'a' }), flows: [], criteria: [] }),
  ])
    expect(validateSpecContext(bad)).toBeNull()
  // Duplicate keys / ill-formed Unicode / non-canonical form:
  // validated bytes must equal approved+forwarded bytes.
  const canonical = JSON.stringify({ overview: 'x', requirements: [], flows: [], criteria: [] }, null, 2)
  expect(validateSpecContext(canonical)).not.toBeNull()
  expect(validateSpecContext(canonical.replace('"overview": "x"', '"overview": {},\n  "overview": "x"'))).toBeNull()
  expect(validateSpecContext(canonical.replace('"x"', '"\\ud800"'))).toBeNull()
  expect(validateSpecContext(JSON.stringify({ overview: 'x', requirements: [], flows: [], criteria: [] }))).toBeNull()
})

test('validation accepts empty/both gap forms; rejects malformed/duplicate/key-echo', () => {
  expect(validateProposals('{"gaps":[],"criteria":[]}', plan.criteria, KEY)).toEqual({ gaps: [], criteria: [] })
  expect(validateProposals(validContent, plan.criteria, KEY)?.gaps.length).toBe(2)
  for (const content of [
    'not json',
    '{"gaps":[]}',
    '{"gaps":[],"criteria":[],"extra":1}',
    JSON.stringify({ gaps: Array(5).fill({ finding: 'x', criterion: null }), criteria: [] }),
    JSON.stringify({ gaps: [{ finding: 'x'.repeat(481), criterion: null }], criteria: [] }),
    JSON.stringify({ gaps: [], criteria: [{ criterion: ' search  returns matching items. ' }] }),
    JSON.stringify({ gaps: [{ finding: 'f', criterion: 'Same.' }], criteria: [{ criterion: 'same.' }] }),
    JSON.stringify({ gaps: [{ finding: `leak ${KEY}`, criterion: null }], criteria: [] }),
  ])
    expect(validateProposals(content, plan.criteria, KEY)).toBeNull()
  expect(validateProposalObject({ ...validProposals, extra: 1 }, plan.criteria)).toBeNull()
  expect(validateProposalObject('nope', plan.criteria)).toBeNull()
})

test('provider transport: fixed endpoint, auth-header-only key, envelope validation', async () => {
  const { calls, fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  const preview = buildSpecPreview(plan, 'req-provider-1')
  if (!preview.ok) throw new Error('expected preview')
  const result = await fetchSpecProposals({
    contextJson: preview.preview.contextJson, apiKey: KEY, existingCriteria: plan.criteria, fetchFn,
  })
  expect(result.ok).toBe(true)
  expect(calls[0].url).toBe(SPEC_PROVIDER_ENDPOINT)
  expect(calls[0].init.redirect).toBe('error')
  expect(calls[0].init.credentials).toBe('omit')
  expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
  expect(String(calls[0].init.body)).not.toContain(KEY)
  const cases: [string, number, string][] = [
    [JSON.stringify({ choices: [{ finish_reason: 'stop', message: { refusal: 'no', content: validContent } }] }), 200, 'invalid-response'],
    [JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: validContent } }] }), 200, 'invalid-response'],
    ['x'.repeat(64 * 1024 + 1), 200, 'invalid-response'],
    [`{"error":"${KEY}"}`, 401, 'unauthorized'],
    ['slow down', 429, 'rate-limited'],
    ['bad', 400, 'rejected'],
    ['down', 503, 'unavailable'],
  ]
  for (const [body, status, error] of cases) {
    const mock = mockFetch(() => new Response(body, { status }))
    const r = await fetchSpecProposals({ contextJson: '{}', apiKey: KEY, existingCriteria: plan.criteria, fetchFn: mock.fetchFn })
    expect(r).toEqual({ ok: false, error })
    expect(JSON.stringify(r)).not.toContain(KEY)
  }
  const hanging = mockFetch((call) => new Promise<Response>((_resolve, reject) => {
    call.init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  expect(await fetchSpecProposals({ contextJson: '{}', apiKey: KEY, existingCriteria: [], fetchFn: hanging.fetchFn, timeoutMs: 10 }))
    .toEqual({ ok: false, error: 'timeout' })
})

test('proposals never mutate plan; reject/acknowledge no-ops; accept appends one', async () => {
  const before = JSON.stringify(plan)
  const session = new SpecAssistantSession()
  session.review(plan, 'req-accept-1')
  expect((await session.send(plan, okTransport().transport, '123456')).phase).toBe('results')
  expect(JSON.stringify(plan)).toBe(before)
  const next = session.accept('gap-0', plan)
  if (!next) throw new Error('expected appended plan')
  expect({ ...next, criteria: plan.criteria }).toEqual(plan)
  expect(planFingerprint(next)).not.toBe(planFingerprint(plan))
  const next2 = session.accept('criterion-0', next)
  expect(next2?.criteria.length).toBe(3)
  expect(session.accept('gap-0', next2!)).toBeNull()
  expect(appendCriterion(next2!, 'Stock count never goes below zero.')).toBeNull()
  const session2 = new SpecAssistantSession()
  session2.review(plan, 'req-accept-2')
  await session2.send(plan, okTransport().transport)
  session2.reject('criterion-0')
  session2.reject('gap-0')
  expect(session2.accept('gap-1', plan)).toBeNull()
  expect(JSON.stringify(plan)).toBe(before)
})

test('accept fingerprint boundary; cancel/reset/edit discard late responses', async () => {
  const session = new SpecAssistantSession()
  session.review(plan, 'req-stale-01')
  await session.send(plan, okTransport().transport, '123456')
  expect(session.accept('gap-0', { ...plan, overview: 'edited elsewhere' })).toBeNull()
  expect(session.state).toEqual({ phase: 'error', error: 'stale' })
  const lateTransport = () => {
    let resolve!: (v: { ok: true; proposals: unknown }) => void
    const transport: SpecTransport = () => new Promise((res) => { resolve = res })
    return { transport, resolve: () => resolve({ ok: true, proposals: validProposals }) }
  }
  {
    const late = lateTransport(); const s = new SpecAssistantSession()
    s.review(plan, 'req-cancel-1'); const sending = s.send(plan, late.transport, '123456')
    s.cancel(); late.resolve()
    expect(await sending).toEqual({ phase: 'error', error: 'cancelled' })
  }
  {
    const late = lateTransport(); const s = new SpecAssistantSession()
    s.review(plan, 'req-reset-01'); const sending = s.send(plan, late.transport, '123456')
    s.reset(); late.resolve(); await sending
    expect(s.state).toEqual({ phase: 'idle' })
  }
  {
    const late = lateTransport(); const s = new SpecAssistantSession()
    s.review(plan, 'req-edit-001'); const sending = s.send(plan, late.transport, '123456')
    s.planChanged({ ...plan, overview: 'edited' }); late.resolve(); await sending
    expect(s.state).toEqual({ phase: 'error', error: 'stale' })
  }
})

test('no add-key UI, no browser-direct transport in workspace sources', () => {
  const panel = readFileSync('src/components/planning/SpecAssistant.tsx', 'utf8')
  expect(panel).not.toContain('type="password"')
  expect(panel).toContain('no add-key option in this app')
  expect(panel).toContain('Send this context via bridge')
  const client = readFileSync('src/spec-assistant.ts', 'utf8')
  expect(client).not.toContain('api.openai.com')
  expect(client).not.toContain('Authorization')
  expect(client).not.toContain('setKey')
  expect(readFileSync('src/components/PlanningWorkspace.tsx', 'utf8')).toContain('<SpecAssistant')
  const app = readFileSync('src/App.tsx', 'utf8')
  expect(app).toContain('onChange={updatePlan}')
  expect(app).toContain('bridge={bridge}')
})

test('key never reaches snapshot/export/session surfaces; client touches no storage/log', async () => {
  const session = new SpecAssistantSession()
  session.review(plan, 'req-snapshot1')
  await session.send(plan, okTransport().transport, '123456')
  const next = session.accept('gap-0', plan)
  if (!next) throw new Error('expected appended plan')
  expect(JSON.stringify(session)).not.toContain(KEY)
  const map = new Map<string, string>()
  const storage: StorageLike = {
    get length() { return map.size },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
    clear: () => map.clear(),
  }
  const set = (key: string, value: unknown) => storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
  set('projects', ['Inventory']); set('active-project', 'Inventory')
  set('project-templates', { Inventory: 'blank' }); set('product-plan-Inventory', next)
  const snapshot = composeProjectSnapshot(storage, 'Inventory', 'blank', {
    [projectKey('product-plan', 'Inventory')]: next,
  })
  expect(JSON.stringify(snapshot)).not.toContain(KEY)
  expect(JSON.stringify(exportableSessionState(getStoredSessionState(), 'Inventory'))).not.toContain(KEY)
  for (const file of ['src/spec-assistant.ts', 'src/components/planning/SpecAssistant.tsx']) {
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const banned of ['localStorage', 'sessionStorage', 'indexedDB', 'useStored', 'console.'])
      expect(source).not.toContain(banned)
  }
})

// ---- Bridge endpoint (fake provider, sentinel key) ----
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-spec-'))
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main'); git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test'); writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.'); git('commit', '-m', 'init')
  return dir
}
async function pairedBridge(options: Parameters<typeof createBridge>[0]) {
  const logs: string[] = []
  const bridge = createBridge({
    port: 0, pairingCode: '123456', ...options,
    log: (line: string) => { logs.push(line); options.log?.(line) },
  })
  const base = `http://127.0.0.1:${bridge.server.port}`
  const pair = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' },
    body: JSON.stringify({ code: '123456' }),
  })
  const body = await pair.json()
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: {
        origin: 'http://127.0.0.1:5173', 'content-type': 'application/json',
        authorization: `Bearer ${body.token}`, ...(init.headers ?? {}),
      },
    })
  return { bridge, token: body.token as string, pairBody: body, call, logs }
}
const previewBody = (requestId: string, extra: Record<string, unknown> = {}) => {
  const preview = buildSpecPreview(plan, requestId)
  if (!preview.ok) throw new Error('preview')
  return JSON.stringify({ confirmed: true, requestId, contextJson: preview.preview.contextJson, ...extra })
}
async function approvedBody(
  ctx: Awaited<ReturnType<typeof pairedBridge>>,
  requestId: string,
  extra: Record<string, unknown> = {},
) {
  const preview = buildSpecPreview(plan, requestId)
  if (!preview.ok) throw new Error('preview')
  const reg = await ctx.call('/api/spec-assistant/preview', {
    method: 'POST',
    body: JSON.stringify({ requestId, contextJson: preview.preview.contextJson }),
  })
  if (reg.status !== 200) throw new Error(`preview register ${reg.status}`)
  const regBody = await reg.json()
  expect(regBody.contextDigest).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(regBody)).not.toMatch(/approval code/i)
  const line = [...ctx.logs].reverse().find((l) => l.includes('Spec review approval:'))
  const code = line?.match(/approval code (\d{6})/)?.[1]
  const pageUrl = line?.match(/(http:\/\/127\.0\.0\.1:\d+\/spec-approval\/[0-9a-f]{32})/)?.[1]
  if (!code || !pageUrl) throw new Error('no approval link/code in bridge log')
  // Trusted surface: bridge page shows exact context; approve there.
  const page = await fetch(pageUrl)
  expect(page.status).toBe(200)
  expect(page.headers.get('x-frame-options')).toBe('DENY')
  expect(page.headers.get('referrer-policy')).toBe('no-referrer')
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  const html = await page.text()
  expect(html).toContain('Approve exactly this context')
  expect(html).toContain('Inventory for a small shop')
  const approve = await fetch(`${pageUrl}/approve`, { method: 'POST' })
  expect(approve.status).toBe(200)
  // Approval surface is a separate origin from the bridge/workspace.
  expect(new URL(pageUrl).port).not.toBe(String(ctx.bridge.server.port))
  expect(ctx.bridge.approvalPort).toBe(Number(new URL(pageUrl).port))
  return JSON.stringify({
    confirmed: true, requestId,
    contextJson: preview.preview.contextJson, approvalCode: code, ...extra,
  })
}
const enabledOptions = (dir: string, fetchFn: typeof fetch, extra = {}) => ({
  repo: dir, specAssistantAccount: 'operator-acct', specAssistantKey: KEY,
  specAssistantFetch: fetchFn, specAssistantMinIntervalMs: 0, log: () => {}, ...extra,
})

test('bridge: disabled without operator account+key; config validation', async () => {
  const dir = makeRepo()
  try {
    expect(() => createBridge({ repo: dir, port: 0, specAssistantAccount: 'acct-1', log: () => {} }))
      .toThrow('BIKINPAKEAI_OPENAI_API_KEY')
    expect(() => createBridge({ repo: dir, port: 0, specAssistantKey: KEY, log: () => {} }))
      .toThrow('--spec-assistant-account')
    expect(() => createBridge({ repo: dir, port: 0, specAssistantAccount: 'bad label!', specAssistantKey: KEY, log: () => {} }))
      .toThrow('--spec-assistant-account')
    const { bridge, call, pairBody } = await pairedBridge({ repo: dir, log: () => {} })
    try {
      expect(pairBody.repo.capabilities.specAssistant).toBe(false)
      const res = await call('/api/spec-assistant/propose', { method: 'POST', body: previewBody('req-disabled1') })
      expect(res.status).toBe(403)
      expect((await res.json()).code).toBe('not-enabled')
    } finally { bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: exact preview forwarded, key only in provider auth, replay refused', async () => {
  const dir = makeRepo(); const logs: string[] = []
  const { calls, fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  try {
    const ctx = await pairedBridge(
      enabledOptions(dir, fetchFn, { log: (line: string) => logs.push(line) }),
    )
    const { bridge, call, pairBody } = ctx
    try {
      expect(pairBody.repo.capabilities.specAssistant).toBe(true)
      expect(pairBody.repo.capabilities.specAssistantAccount).toBe('operator-acct')
      expect(JSON.stringify(pairBody)).not.toContain(KEY)
      const approved = await approvedBody(ctx, 'req-bridge-01')
      const res = await call('/api/spec-assistant/propose', { method: 'POST', body: approved })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.account).toBe('operator-acct')
      expect(body.proposals).toEqual(validProposals)
      expect(JSON.stringify(body)).not.toContain(KEY)
      expect(calls.length).toBe(1)
      expect(calls[0].url).toBe(SPEC_PROVIDER_ENDPOINT)
      const preview = buildSpecPreview(plan, 'req-bridge-01')
      if (!preview.ok) throw new Error('preview')
      expect(JSON.parse(String(calls[0].init.body)).messages[1].content).toBe(preview.preview.contextJson)
      expect(String(calls[0].init.body)).not.toContain(KEY)
      expect(logs.join('\n')).not.toContain(KEY)
      expect(logs.join('\n')).not.toContain('Inventory for a small shop')
      const replay = await call('/api/spec-assistant/propose', { method: 'POST', body: approved })
      expect(replay.status).toBe(403)
      expect(calls.length).toBe(1)
      // Unapproved payload (no bridge registration) is refused.
      const unapproved = await call('/api/spec-assistant/propose', {
        method: 'POST',
        body: JSON.stringify({
          confirmed: true, requestId: 'req-unapproved1',
          contextJson: preview.preview.contextJson, approvalCode: '000000',
        }),
      })
      expect(unapproved.status).toBe(403)
      expect(calls.length).toBe(1)
    } finally { bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: strict fields, invalid context, key-in-context refused pre-dispatch', async () => {
  const dir = makeRepo()
  const { calls, fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  try {
    const { bridge, call } = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      for (const body of [
        previewBody('req-strict-01', { apiKey: 'x', approvalCode: '123456' }),
        previewBody('req-strict-02', { model: 'other', approvalCode: '123456' }),
        previewBody('req-strict-03', { endpoint: 'https://evil.example', approvalCode: '123456' }),
        JSON.stringify({ confirmed: false, requestId: 'req-strict-04', contextJson: '{}', approvalCode: '123456' }),
        JSON.stringify({ confirmed: true, requestId: 'bad id', contextJson: '{}', approvalCode: '123456' }),
        JSON.stringify({ confirmed: true, requestId: 'req-strict-05', contextJson: JSON.stringify({ overview: KEY, requirements: [], flows: [], criteria: [] }), approvalCode: '123456' }),
        JSON.stringify({ confirmed: true, requestId: 'req-strict-06', contextJson: JSON.stringify({ overview: 'x', requirements: [], flows: [], criteria: [], repo: 'secret' }), approvalCode: '123456' }),
      ]) {
        const res = await call('/api/spec-assistant/propose', { method: 'POST', body })
        expect(res.status).toBe(400)
        expect(JSON.stringify(await res.json())).not.toContain(KEY)
      }
      expect(calls.length).toBe(0)
    } finally { bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: concurrent duplicate = one dispatch; budget bounds spend', async () => {
  const dir = makeRepo()
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const { calls, fetchFn } = mockFetch(async () => {
    await gate
    return new Response(providerBody(validContent), { status: 200 })
  })
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn, { specAssistantMaxRequests: 1 }))
    const { bridge, call } = ctx
    try {
      const approved = await approvedBody(ctx, 'req-concurrent1')
      const first = call('/api/spec-assistant/propose', { method: 'POST', body: approved })
      // Wait until the first request actually dispatched upstream,
      // so ordering does not depend on scheduler timing under load.
      for (let i = 0; i < 100 && calls.length === 0; i++)
        await new Promise((res) => setTimeout(res, 20))
      expect(calls.length).toBe(1)
      const second = await call('/api/spec-assistant/propose', { method: 'POST', body: approved })
      expect(second.status).toBe(409)
      expect((await second.json()).code).toBe('busy')
      release()
      expect((await first).status).toBe(200)
      expect(calls.length).toBe(1)
      const over = await call('/api/spec-assistant/propose', { method: 'POST', body: await approvedBody(ctx, 'req-budget-01') })
      expect(over.status).toBe(429)
      expect((await over.json()).code).toBe('budget')
      expect(calls.length).toBe(1)
    } finally { bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: provider error never echoed; disconnect mid-flight issues nothing', async () => {
  const dir = makeRepo()
  try {
    const failing = mockFetch(() => new Response(`{"error":"echo ${KEY} Inventory"}`, { status: 401 }))
    const a = await pairedBridge(enabledOptions(dir, failing.fetchFn))
    try {
      const res = await a.call('/api/spec-assistant/propose', { method: 'POST', body: await approvedBody(a, 'req-error-001') })
      expect(res.status).toBe(502)
      const text = JSON.stringify(await res.json())
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('Inventory')
    } finally { a.bridge.stop() }
    let release!: () => void
    const gate = new Promise<void>((res) => { release = res })
    const hanging = mockFetch(async (call) => {
      await Promise.race([
        gate,
        new Promise((_res, reject) => call.init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')))),
      ])
      return new Response(providerBody(validContent), { status: 200 })
    })
    const b = await pairedBridge(enabledOptions(dir, hanging.fetchFn))
    try {
      const pending = b.call('/api/spec-assistant/propose', { method: 'POST', body: await approvedBody(b, 'req-disconnect1') })
      await new Promise((res) => setTimeout(res, 50))
      await b.call('/api/disconnect', { method: 'POST', body: '{}' })
      release()
      const res = await pending
      expect(res.status).toBe(401)
      expect(JSON.stringify(await res.json())).not.toContain('Stock count')
    } finally { b.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: cancel propagates without unpairing, slot releases, no late result', async () => {
  const dir = makeRepo()
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  let mode: 'hang' | 'ok' = 'hang'
  const { calls, fetchFn } = mockFetch(async (call) => {
    if (mode === 'hang') {
      await Promise.race([
        gate,
        new Promise((_res, reject) => call.init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')))),
      ])
    }
    return new Response(providerBody(validContent), { status: 200 })
  })
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      const pending = ctx.call('/api/spec-assistant/propose', {
        method: 'POST', body: await approvedBody(ctx, 'req-cancel-bridge1'),
      })
      for (let i = 0; i < 100 && calls.length === 0; i++)
        await new Promise((res) => setTimeout(res, 20))
      expect(calls.length).toBe(1)
      const cancel = await ctx.call('/api/spec-assistant/cancel', {
        method: 'POST', body: JSON.stringify({ requestId: 'req-cancel-bridge1' }),
      })
      expect(cancel.status).toBe(200)
      release()
      const res = await pending
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('cancelled')
      // Still paired; slot released for a fresh approved review.
      mode = 'ok'
      const next = await ctx.call('/api/spec-assistant/propose', {
        method: 'POST', body: await approvedBody(ctx, 'req-after-cancel1'),
      })
      expect(next.status).toBe(200)
      expect(calls.length).toBe(2)
    } finally { ctx.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: approval bound to exact bytes — wrong code and swapped context refused', async () => {
  const dir = makeRepo()
  const { calls, fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      const approved = JSON.parse(await approvedBody(ctx, 'req-bound-0001'))
      const wrong = await ctx.call('/api/spec-assistant/propose', {
        method: 'POST',
        body: JSON.stringify({ ...approved, approvalCode: approved.approvalCode === '000000' ? '111111' : '000000' }),
      })
      expect(wrong.status).toBe(403)
      const swapped = await ctx.call('/api/spec-assistant/propose', {
        method: 'POST',
        body: JSON.stringify({
          ...approved,
          contextJson: JSON.stringify({ overview: 'different', requirements: [], flows: [], criteria: [] }, null, 2),
        }),
      })
      expect(swapped.status).toBe(403)
      expect(calls.length).toBe(0)
      // Correct code + exact bytes still works after failed attempts.
      const ok = await ctx.call('/api/spec-assistant/propose', {
        method: 'POST', body: JSON.stringify(approved),
      })
      expect(ok.status).toBe(200)
      expect(calls.length).toBe(1)
    } finally { ctx.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: propose before bridge-page approval refused; cancel pre-dispatch = zero dispatch', async () => {
  const dir = makeRepo()
  const { calls, fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      // Register but do NOT approve on bridge page.
      const preview = buildSpecPreview(plan, 'req-unapproved-page1')
      if (!preview.ok) throw new Error('preview')
      const reg = await ctx.call('/api/spec-assistant/preview', {
        method: 'POST',
        body: JSON.stringify({ requestId: 'req-unapproved-page1', contextJson: preview.preview.contextJson }),
      })
      expect(reg.status).toBe(200)
      const line = [...ctx.logs].reverse().find((l) => l.includes('Spec review approval:'))
      const code = line?.match(/approval code (\d{6})/)?.[1] ?? ''
      const refused = await ctx.call('/api/spec-assistant/propose', {
        method: 'POST',
        body: JSON.stringify({
          confirmed: true, requestId: 'req-unapproved-page1',
          contextJson: preview.preview.contextJson, approvalCode: code,
        }),
      })
      expect(refused.status).toBe(403)
      expect(calls.length).toBe(0)
      // Cancel before dispatch, then propose with full approval:
      // recorded cancellation wins, zero provider dispatch.
      const body = await approvedBody(ctx, 'req-cancel-predispatch1')
      const cancel = await ctx.call('/api/spec-assistant/cancel', {
        method: 'POST', body: JSON.stringify({ requestId: 'req-cancel-predispatch1' }),
      })
      expect(cancel.status).toBe(200)
      const after = await ctx.call('/api/spec-assistant/propose', { method: 'POST', body })
      expect(after.status).toBe(409)
      expect((await after.json()).code).toBe('cancelled')
      expect(calls.length).toBe(0)
      // Abandoned approvals retire via cancel, freeing slots.
      for (let i = 0; i < 6; i++) {
        const id = `req-abandoned-${i}000`
        const p = buildSpecPreview(plan, id)
        if (!p.ok) throw new Error('preview')
        const r = await ctx.call('/api/spec-assistant/preview', {
          method: 'POST',
          body: JSON.stringify({ requestId: id, contextJson: p.preview.contextJson }),
        })
        expect(r.status).toBe(200)
        await ctx.call('/api/spec-assistant/cancel', {
          method: 'POST', body: JSON.stringify({ requestId: id }),
        })
      }
    } finally { ctx.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: late provider success after cancel discarded; cancel flood cannot resurrect it', async () => {
  const dir = makeRepo()
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  // Provider ignores the abort signal entirely and succeeds late.
  const { calls, fetchFn } = mockFetch(async () => {
    await gate
    return new Response(providerBody(validContent), { status: 200 })
  })
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      const pending = ctx.call('/api/spec-assistant/propose', {
        method: 'POST', body: await approvedBody(ctx, 'req-late-success1'),
      })
      for (let i = 0; i < 100 && calls.length === 0; i++)
        await new Promise((res) => setTimeout(res, 20))
      expect(calls.length).toBe(1)
      await ctx.call('/api/spec-assistant/cancel', {
        method: 'POST', body: JSON.stringify({ requestId: 'req-late-success1' }),
      })
      // Flood cancellations past the old 100-entry clear cap.
      for (let i = 0; i < 120; i++)
        await ctx.call('/api/spec-assistant/cancel', {
          method: 'POST', body: JSON.stringify({ requestId: `req-flood-${i}000` }),
        })
      release()
      const res = await pending
      expect(res.status).toBe(409)
      const body = await res.json()
      expect(body.code).toBe('cancelled')
      expect(JSON.stringify(body)).not.toContain('Stock count')
    } finally { ctx.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: cancel flood of unknown ids allocates nothing; startup failure leaks no listener', async () => {
  const dir = makeRepo()
  const { fetchFn } = mockFetch(() => new Response(providerBody(validContent), { status: 200 }))
  try {
    const ctx = await pairedBridge(enabledOptions(dir, fetchFn))
    try {
      for (let i = 0; i < 150; i++) {
        const res = await ctx.call('/api/spec-assistant/cancel', {
          method: 'POST', body: JSON.stringify({ requestId: `req-unknown-${i}000` }),
        })
        expect(res.status).toBe(409)
      }
      // Preview admission unaffected by the flood.
      const body = await approvedBody(ctx, 'req-after-flood1')
      const res = await ctx.call('/api/spec-assistant/propose', { method: 'POST', body })
      expect(res.status).toBe(200)
      // Occupied main port: createBridge throws, first bridge intact.
      expect(() =>
        createBridge({
          repo: dir, port: ctx.bridge.server.port,
          specAssistantAccount: 'operator-acct', specAssistantKey: KEY, log: () => {},
        }),
      ).toThrow()
      const state = await ctx.call('/api/repo/state')
      expect(state.status).toBe(200)
    } finally { ctx.bridge.stop() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

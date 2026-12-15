import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  MAX_CONTEXT_BYTES,
  SPEC_ASSISTANT_ENDPOINT,
  SPEC_ASSISTANT_MODEL,
  SPEC_ASSISTANT_REAL_KEYS_ENABLED,
  SpecAssistantSession,
  appendCriterion,
  buildSpecContext,
  buildSpecRequest,
  fetchSpecProposals,
  isPlausibleKey,
  validateProposals,
  type FetchFn,
} from '../src/spec-assistant'
import { planFingerprint, type ProjectPlan } from '../src/planning'
import {
  composeProjectSnapshot,
  exportableSessionState,
  type StorageLike,
} from '../src/project-snapshot'
import { getStoredSessionState } from '../src/model'
import { projectKey } from '../src/storage-keys'

const KEY = 'sk-test-canary-0000000000000001'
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

const validContent = JSON.stringify({
  gaps: [
    { finding: 'No rule for negative stock counts.', criterion: 'Stock count never goes below zero.' },
    { finding: 'Export format is unspecified.', criterion: null },
  ],
  criteria: [{ criterion: 'Export produces a CSV with one row per item.' }],
})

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
  }) as FetchFn
  return { calls, fetchFn }
}
const okFetch = () => mockFetch(() => new Response(providerBody(validContent), { status: 200 }))

function readySession() {
  const session = new SpecAssistantSession()
  expect(session.setKey(KEY)).toBe(true)
  return session
}

test('consent: nothing is sent on key entry or review; one explicit send is one POST', async () => {
  const { calls, fetchFn } = okFetch()
  const session = readySession()
  expect(calls.length).toBe(0)
  const preview = session.review(plan)
  expect(preview.phase).toBe('preview')
  expect(calls.length).toBe(0)
  // Double send: consent is consumed before fetch.
  const [first] = await Promise.all([session.send(plan, fetchFn), session.send(plan, fetchFn)])
  expect(first.phase).toBe('results')
  expect(calls.length).toBe(1)
  // Consent cannot be reused after results.
  await session.send(plan, fetchFn)
  expect(calls.length).toBe(1)
})

test('preview is exact and minimal: frozen body, allowlisted context, auth-header-only key', async () => {
  const { calls, fetchFn } = okFetch()
  const session = readySession()
  const preview = session.review(plan)
  if (preview.phase !== 'preview') throw new Error('expected preview')
  await session.send(plan, fetchFn)
  expect(calls.length).toBe(1)
  const { url, init } = calls[0]
  expect(url).toBe(SPEC_ASSISTANT_ENDPOINT)
  expect(init.method).toBe('POST')
  expect(init.credentials).toBe('omit')
  expect(init.cache).toBe('no-store')
  expect(init.redirect).toBe('error')
  expect(init.referrerPolicy).toBe('no-referrer')
  // Byte-for-byte the frozen previewed body.
  expect(init.body).toBe(preview.request.bodyJson)
  const body = JSON.parse(preview.request.bodyJson)
  expect(body.model).toBe(SPEC_ASSISTANT_MODEL)
  expect(body.store).toBe(false)
  expect(body.messages[1].content).toBe(preview.request.contextJson)
  // Omitted fields and unrelated canaries never appear.
  for (const canary of ['req-secret-id', 'NOTE-CANARY', 'High', 'features', 'scope', KEY])
    expect(preview.request.bodyJson).not.toContain(canary)
  // Key only in the Authorization header.
  expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
  expect(url).not.toContain(KEY)
  // Context projection shape.
  expect(buildSpecContext(plan)).toEqual({
    overview: plan.overview,
    requirements: [{ text: 'Search items' }, { text: 'Export items' }],
    flows: [{ name: 'Restock', steps: 'Count > Order > Receive' }],
    criteria: ['Search returns matching items.'],
  })
})

test('oversized context and key-in-context block preview without sending', async () => {
  const big: ProjectPlan = { ...plan, overview: 'x'.repeat(MAX_CONTEXT_BYTES) }
  expect(buildSpecRequest(big, KEY)).toEqual({ ok: false, error: 'too-large' })
  const poisoned: ProjectPlan = { ...plan, overview: `oops ${KEY}` }
  expect(buildSpecRequest(poisoned, KEY)).toEqual({ ok: false, error: 'key-in-context' })
  const session = readySession()
  expect(session.review(big)).toEqual({ phase: 'error', error: 'too-large' })
  const { calls, fetchFn } = okFetch()
  await session.send(big, fetchFn)
  expect(calls.length).toBe(0)
})

test('key shape is checked locally; no key means no review', () => {
  expect(isPlausibleKey('')).toBe(false)
  expect(isPlausibleKey('  ')).toBe(false)
  expect(isPlausibleKey('has space')).toBe(false)
  expect(isPlausibleKey('x'.repeat(513))).toBe(false)
  expect(isPlausibleKey(KEY)).toBe(true)
  const session = new SpecAssistantSession()
  expect(session.review(plan)).toEqual({ phase: 'error', error: 'no-key' })
  expect(session.setKey('bad key')).toBe(false)
  expect(session.hasKey).toBe(false)
})

test('validation accepts empty lists and both gap forms', () => {
  expect(validateProposals('{"gaps":[],"criteria":[]}', plan.criteria, KEY)).toEqual({
    gaps: [],
    criteria: [],
  })
  const parsed = validateProposals(validContent, plan.criteria, KEY)
  expect(parsed?.gaps.length).toBe(2)
  expect(parsed?.gaps[1].criterion).toBeNull()
  expect(parsed?.criteria).toEqual(['Export produces a CSV with one row per item.'])
})

test('validation rejects malformed, unknown-field, oversized, duplicate and key-echo output', () => {
  const bad: string[] = [
    'not json',
    '```json\n{"gaps":[],"criteria":[]}\n```',
    '{"gaps":[]}',
    '{"gaps":[],"criteria":[],"extra":1}',
    '{"gaps":[{"finding":"x"}],"criteria":[]}',
    '{"gaps":[{"finding":"x","criterion":null,"extra":1}],"criteria":[]}',
    '{"gaps":[{"finding":1,"criterion":null}],"criteria":[]}',
    '{"gaps":[{"finding":"  ","criterion":null}],"criteria":[]}',
    '{"gaps":[{"finding":"line\\nbreak","criterion":null}],"criteria":[]}',
    JSON.stringify({ gaps: Array(5).fill({ finding: 'x', criterion: null }), criteria: [] }),
    JSON.stringify({ gaps: [], criteria: Array(5).fill({ criterion: 'x.' }) }),
    JSON.stringify({ gaps: [{ finding: 'x'.repeat(481), criterion: null }], criteria: [] }),
    JSON.stringify({ gaps: [], criteria: [{ criterion: 'x'.repeat(321) }] }),
    // Duplicate of an existing criterion (normalized comparison).
    JSON.stringify({ gaps: [], criteria: [{ criterion: ' search  returns matching items. ' }] }),
    // Duplicate across gap + standalone lists.
    JSON.stringify({
      gaps: [{ finding: 'f', criterion: 'Same.' }],
      criteria: [{ criterion: 'same.' }],
    }),
    // Active key echoed back.
    JSON.stringify({ gaps: [{ finding: `leak ${KEY}`, criterion: null }], criteria: [] }),
    JSON.stringify({ gaps: [], criteria: [{ criterion: KEY }] }),
  ]
  for (const content of bad)
    expect(validateProposals(content, plan.criteria, KEY)).toBeNull()
})

test('envelope validation: refusal, non-stop, multiple choices, oversized body', async () => {
  const cases: [string, number][] = [
    [JSON.stringify({ choices: [{ finish_reason: 'stop', message: { refusal: 'no', content: validContent } }] }), 200],
    [JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: validContent } }] }), 200],
    [JSON.stringify({ choices: [] }), 200],
    ['not json', 200],
    ['x'.repeat(64 * 1024 + 1), 200],
  ]
  for (const [body, status] of cases) {
    const { fetchFn } = mockFetch(() => new Response(body, { status }))
    const result = await fetchSpecProposals({
      bodyJson: '{}', apiKey: KEY, existingCriteria: plan.criteria, fetchFn,
    })
    expect(result).toEqual({ ok: false, error: 'invalid-response' })
  }
})

test('proposals never mutate the plan; reject and acknowledge are no-ops', async () => {
  const before = JSON.stringify(plan)
  const { fetchFn } = okFetch()
  const session = readySession()
  session.review(plan)
  const state = await session.send(plan, fetchFn)
  expect(state.phase).toBe('results')
  expect(JSON.stringify(plan)).toBe(before)
  // Reject a criterion proposal: no plan change.
  expect(session.accept('criterion-0', plan)).not.toBeNull() // sanity: accept path exists
  const session2 = readySession()
  session2.review(plan)
  await session2.send(plan, okFetch().fetchFn)
  session2.reject('criterion-0')
  session2.reject('gap-0')
  // Advisory gap (criterion null): acknowledge returns null, no plan edit.
  expect(session2.accept('gap-1', plan)).toBeNull()
  expect(JSON.stringify(plan)).toBe(before)
  if (session2.state.phase === 'results') {
    expect(session2.state.items.map((i) => i.status)).toEqual([
      'rejected', 'acknowledged', 'rejected',
    ])
  } else throw new Error('expected results')
})

test('accept appends exactly one criterion, siblings stay actionable, double-accept is a no-op', async () => {
  const session = readySession()
  session.review(plan)
  await session.send(plan, okFetch().fetchFn)
  const next = session.accept('gap-0', plan)
  if (!next) throw new Error('expected appended plan')
  // Only criteria changed; fingerprint moves so normal invalidation
  // (boardStale / updatePlan) engages.
  expect({ ...next, criteria: plan.criteria }).toEqual(plan)
  expect(next.criteria).toEqual([...plan.criteria, 'Stock count never goes below zero.'])
  expect(planFingerprint(next)).not.toBe(planFingerprint(plan))
  // Sibling accept against the appended draft does not overwrite.
  const next2 = session.accept('criterion-0', next)
  expect(next2?.criteria).toEqual([
    ...plan.criteria,
    'Stock count never goes below zero.',
    'Export produces a CSV with one row per item.',
  ])
  // Double accept cannot append again.
  expect(session.accept('gap-0', next2!)).toBeNull()
  expect(appendCriterion(next2!, 'Stock count never goes below zero.')).toBeNull()
})

test('real keys are disabled/deferred in the UI; manual path remains (Dot P2)', () => {
  expect(SPEC_ASSISTANT_REAL_KEYS_ENABLED).toBe(false)
  const panel = readFileSync('src/components/planning/SpecAssistant.tsx', 'utf8')
  // No key field, no send path, no session wiring in the shipped UI.
  expect(panel).not.toContain('type="password"')
  expect(panel).not.toContain('Send this context')
  expect(panel).not.toContain('SpecAssistantSession')
  expect(panel).toContain('not available for real API keys yet')
  expect(panel).toContain('no add-key option in this app')
  expect(panel).toContain('bridge/server-side custody')
  expect(panel).toContain('5112595-best-practices-for-api-key-safety')
  const planning = readFileSync('src/components/PlanningWorkspace.tsx', 'utf8')
  expect(planning).toContain('<SpecAssistant />')
  // The normal invalidation path accepted criteria will use once an
  // approved non-browser custody exists remains App updatePlan.
  const app = readFileSync('src/App.tsx', 'utf8')
  expect(app).toContain('onChange={updatePlan}')
})

test('accept checks plan fingerprint at the mutation boundary (Dot non-blocking)', async () => {
  const session = readySession()
  session.review(plan)
  await session.send(plan, okFetch().fetchFn)
  expect(session.state.phase).toBe('results')
  // Draft changed WITHOUT planChanged()/React effect running first:
  // acceptance must refuse and discard the stale batch.
  const changed: ProjectPlan = { ...plan, overview: 'edited elsewhere' }
  const before = JSON.stringify(changed)
  expect(session.accept('gap-0', changed)).toBeNull()
  expect(session.state).toEqual({ phase: 'error', error: 'stale' })
  expect(JSON.stringify(changed)).toBe(before)
  // Advisory acknowledgment against a changed draft is refused too.
  const session2 = readySession()
  session2.review(plan)
  await session2.send(plan, okFetch().fetchFn)
  expect(session2.accept('gap-1', changed)).toBeNull()
  expect(session2.state).toEqual({ phase: 'error', error: 'stale' })
})

test('failure preserves state: HTTP errors, network, invalid output, cancel, timeout', async () => {
  const before = JSON.stringify(plan)
  const scenarios: [FetchFn, string][] = [
    [mockFetch(() => new Response(`{"error":"${KEY}"}`, { status: 401 })).fetchFn, 'unauthorized'],
    [mockFetch(() => new Response('slow down', { status: 429 })).fetchFn, 'rate-limited'],
    [mockFetch(() => new Response('bad', { status: 400 })).fetchFn, 'rejected'],
    [mockFetch(() => new Response('down', { status: 503 })).fetchFn, 'unavailable'],
    [mockFetch(() => { throw new Error(`boom ${KEY}`) }).fetchFn, 'network'],
    [mockFetch(() => new Response('garbage', { status: 200 })).fetchFn, 'invalid-response'],
  ]
  for (const [fetchFn, error] of scenarios) {
    const session = readySession()
    session.review(plan)
    const state = await session.send(plan, fetchFn)
    expect(state).toEqual({ phase: 'error', error })
    expect(JSON.stringify(plan)).toBe(before)
    // Error copy never echoes the key.
    expect(JSON.stringify(state)).not.toContain(KEY)
  }
  // Timeout during a hanging request.
  const hanging = mockFetch(
    (call) =>
      new Promise<Response>((_resolve, reject) => {
        call.init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      }),
  )
  const timed = await fetchSpecProposals({
    bodyJson: '{}', apiKey: KEY, existingCriteria: [], fetchFn: hanging.fetchFn, timeoutMs: 10,
  })
  expect(timed).toEqual({ ok: false, error: 'timeout' })
})

test('cancel, clear key, and plan edit discard in-flight and late responses', async () => {
  const before = JSON.stringify(plan)
  const lateFetch = () => {
    let resolve!: (r: Response) => void
    const { calls, fetchFn } = mockFetch(
      () => new Promise<Response>((res) => { resolve = res }),
    )
    return { calls, fetchFn, resolve: () => resolve(new Response(providerBody(validContent), { status: 200 })) }
  }
  // Cancel, then late resolve: no results appear.
  {
    const late = lateFetch()
    const session = readySession()
    session.review(plan)
    const sending = session.send(plan, late.fetchFn)
    session.cancel()
    late.resolve()
    const state = await sending
    expect(state).toEqual({ phase: 'error', error: 'cancelled' })
  }
  // Clear key mid-flight.
  {
    const late = lateFetch()
    const session = readySession()
    session.review(plan)
    const sending = session.send(plan, late.fetchFn)
    session.clearKey()
    late.resolve()
    await sending
    expect(session.state).toEqual({ phase: 'idle' })
    expect(session.hasKey).toBe(false)
  }
  // Plan edit mid-flight -> stale; late response ignored.
  {
    const late = lateFetch()
    const session = readySession()
    session.review(plan)
    const sending = session.send(plan, late.fetchFn)
    session.planChanged({ ...plan, overview: 'edited' })
    late.resolve()
    await sending
    expect(session.state).toEqual({ phase: 'error', error: 'stale' })
  }
  // Plan edit discards a pending preview and shown results.
  {
    const session = readySession()
    session.review(plan)
    session.planChanged({ ...plan, overview: 'edited' })
    expect(session.state).toEqual({ phase: 'idle' })
    session.review(plan)
    await session.send(plan, okFetch().fetchFn)
    expect(session.state.phase).toBe('results')
    session.planChanged({ ...plan, criteria: [...plan.criteria, 'Manual.'] })
    expect(session.state).toEqual({ phase: 'idle' })
  }
  expect(JSON.stringify(plan)).toBe(before)
})

test('key never reaches snapshot/export/session-state surfaces or serialization', async () => {
  const session = readySession()
  session.review(plan)
  await session.send(plan, okFetch().fetchFn)
  const next = session.accept('gap-0', plan)
  if (!next) throw new Error('expected appended plan')
  // Session object itself does not serialize the key.
  expect(JSON.stringify(session)).not.toContain(KEY)
  expect(Object.values(session)).not.toContain(KEY)
  // Snapshot composed from storage holding the accepted plan.
  const map = new Map<string, string>()
  const storage: StorageLike = {
    get length() { return map.size },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
    clear: () => map.clear(),
  }
  const set = (key: string, value: unknown) =>
    storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
  set('projects', ['Inventory'])
  set('active-project', 'Inventory')
  set('project-templates', { Inventory: 'blank' })
  set('product-plan-Inventory', next)
  const snapshot = composeProjectSnapshot(storage, 'Inventory', 'blank', {
    [projectKey('product-plan', 'Inventory')]: next,
  })
  const serialized = JSON.stringify(snapshot)
  expect(serialized).not.toContain(KEY)
  expect(serialized).toContain('Stock count never goes below zero.')
  // Exportable session state (useStored store) has no key either:
  // the assistant never registers a stored value.
  expect(JSON.stringify(exportableSessionState(getStoredSessionState(), 'Inventory')))
    .not.toContain(KEY)
})

test('assistant modules touch no storage, logging, or diagnostics surfaces', () => {
  for (const file of ['src/spec-assistant.ts', 'src/components/planning/SpecAssistant.tsx']) {
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const banned of ['localStorage', 'sessionStorage', 'indexedDB', 'useStored', 'console.'])
      expect(source).not.toContain(banned)
  }
})

test('no-key manual flow: plan editing helpers are unaffected', () => {
  const session = new SpecAssistantSession()
  expect(session.hasKey).toBe(false)
  expect(session.state).toEqual({ phase: 'idle' })
  // Manual criterion append (the same helper accept uses) works keyless.
  const next = appendCriterion(plan, 'Manual criterion.')
  expect(next?.criteria).toContain('Manual criterion.')
  expect(planFingerprint(next!)).not.toBe(planFingerprint(plan))
})

// Vercel read-only deployment observation (M4 PR #23): mapping,
// bridge endpoint, credential isolation, correlation, stale.
// No real Vercel project/credentials exist in this environment —
// these are mock/fixture tests; the real-project gate (Astra PR #23
// acceptance 1–6 against a user-controlled project) is explicitly
// unproven until an operator runs it with their own token.
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge, observeVercel } from '../bridge/bridge'
import {
  canonicalEnvironment,
  reconcileDeployment,
} from '../src/deployment-evidence'
import {
  mapVercelObservation,
  markVercelStale,
  parseVercelBinding,
  safeVercelUrl,
  validateVercelBundle,
  vercelExpiryDelayMs,
  vercelGitLink,
  vercelSourceRevision,
  type VercelBinding,
} from '../src/vercel-observation'

const ACCEPTED = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const BINDING: VercelBinding = { project: 'my-app', team: 'team_123' }
const SESSION = {
  sessionId: 'session-1',
  connectedAt: '2026-12-15T11:45:00.000Z',
}
const OBSERVED = '2026-12-15T11:58:00.000Z'
const NOW = new Date('2026-12-15T12:00:00.000Z')

const deployment = (over: Record<string, unknown> = {}) => ({
  uid: 'dpl_prod1',
  name: 'my-app',
  projectId: 'prj_123',
  url: 'my-app-abc123.vercel.app',
  inspectorUrl: 'https://vercel.com/team/my-app/dpl_prod1',
  readyState: 'READY',
  target: 'production',
  createdAt: Date.parse('2026-12-15T11:50:00.000Z'),
  meta: { githubCommitSha: ACCEPTED, githubCommitRef: 'main' },
  gitSource: { type: 'github', repoId: 12345, ref: 'main', sha: ACCEPTED },
  ...over,
})
const project = (over: Record<string, unknown> = {}) => ({
  id: 'prj_123',
  name: 'my-app',
  accountId: 'team_123',
  link: {
    type: 'github', org: 'ther12k', repo: 'my-app', repoId: 12345,
    productionBranch: 'main',
  },
  targets: { production: deployment() },
  ...over,
})
/** Deployment whose verified git source (and meta) carry `sha`. */
const deploymentAt = (sha: string, over: Record<string, unknown> = {}) =>
  deployment({
    meta: { githubCommitSha: sha, githubCommitRef: 'main' },
    gitSource: { type: 'github', repoId: 12345, ref: 'main', sha },
    ...over,
  })
const payload = (deployments: unknown[], over: Record<string, unknown> = {}) => ({
  deployments,
  pagination: { count: deployments.length, next: null, prev: null },
  ...over,
})
const map = (over: Partial<Parameters<typeof mapVercelObservation>[0]> = {}) =>
  mapVercelObservation({
    binding: BINDING,
    project: project(),
    deploymentsPayload: payload([deployment()]),
    sessionId: SESSION.sessionId,
    connectedAt: SESSION.connectedAt,
    observedAt: OBSERVED,
    ...over,
  })
const reconcile = (
  bundle: ReturnType<typeof map>,
  over: Record<string, unknown> = {},
) =>
  reconcileDeployment({
    readyToRelease: true,
    releaseRecord: { kind: 'none', version: null, environment: null, revisionSha: null },
    acceptedRevisionSha: ACCEPTED,
    intendedEnvironment: canonicalEnvironment('production'),
    intendedScope: bundle.scope,
    observations: bundle.observations,
    connection: bundle.connection,
    now: NOW,
    ...over,
  })

describe('binding validation', () => {
  test('explicit id/name/team only; URLs/paths/traversal refused', () => {
    expect(parseVercelBinding('prj_abc123')).toBe('prj_abc123')
    expect(parseVercelBinding('my-app')).toBe('my-app')
    expect(parseVercelBinding('team_abc')).toBe('team_abc')
    for (const bad of [
      'https://vercel.com/x', '../etc', 'a/b', 'a b', '', 'a..b', 42, null,
    ])
      expect(parseVercelBinding(bad)).toBeNull()
  })
})

describe('mapping: pointer, correlation, environments', () => {
  test('exact accepted revision serving production via pointer', () => {
    const bundle = map()
    expect(bundle.productionPointer).toBe('provider-established')
    expect(bundle.currentProductionDeploymentId).toBe('dpl_prod1')
    expect(bundle.observations[0].serving).toBe('current')
    expect(bundle.observations[0].servingReason).toBe('unknown')
    expect(validateVercelBundle(bundle)).not.toBeNull()
    const r = reconcile(bundle)
    expect(r.verdict).toBe('delivered-exact')
    expect(r.acceptedRevisionDelivered).toBe(true)
    expect(r.applicationHealth).toBe('unknown')
  })

  test('different revision serving production is a discrepancy, not delivery', () => {
    const other = deploymentAt(OTHER)
    const bundle = map({
      project: project({ targets: { production: other } }),
      deploymentsPayload: payload([other]),
    })
    const r = reconcile(bundle)
    expect(r.correlation).toBe('different')
    expect(r.verdict).toBe('different-revision-serving')
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.releaseObserved).toBe(true)
  })

  test('preview exact + production different: preview never counts as production', () => {
    const prod = deploymentAt(OTHER, { uid: 'dpl_prod_other' })
    const preview = deployment({
      uid: 'dpl_preview_exact',
      target: null,
      url: 'my-app-git-feat.vercel.app',
      createdAt: Date.parse('2026-12-15T11:55:00.000Z'),
    })
    const bundle = map({
      project: project({ targets: { production: prod } }),
      deploymentsPayload: payload([preview, prod]),
    })
    const previewObs = bundle.observations.find(
      (o) => o.deploymentId === 'dpl_preview_exact',
    )!
    expect(previewObs.environment.kind).toBe('preview')
    expect(previewObs.serving).toBe('unknown')
    const r = reconcile(bundle)
    expect(r.verdict).toBe('different-revision-serving')
    expect(r.acceptedRevisionDelivered).toBe(false)
  })

  test('no pointer: latest ready is never inferred serving', () => {
    const bundle = map({
      project: project({ targets: { production: null } }),
    })
    expect(bundle.productionPointer).toBe('unknown')
    expect(bundle.currentProductionDeploymentId).toBeNull()
    expect(bundle.incomplete).toBe(true)
    expect(bundle.observations[0].state).toBe('ready')
    expect(bundle.observations[0].serving).toBe('unknown')
    const r = reconcile(bundle)
    expect(r.releaseObserved).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.verdict).toBe('not-serving')
  })

  test('pointer outside fetched page is included from project object', () => {
    const bundle = map({ deploymentsPayload: payload([]) })
    expect(bundle.observations).toHaveLength(1)
    expect(bundle.observations[0].serving).toBe('current')
    expect(reconcile(bundle).verdict).toBe('delivered-exact')
  })

  test('non-pointer production is not-serving only when pointer established', () => {
    const newer = deployment({
      uid: 'dpl_prod_newer_building',
      readyState: 'BUILDING',
      createdAt: Date.parse('2026-12-15T11:57:00.000Z'),
    })
    const bundle = map({
      deploymentsPayload: payload([newer, deployment()]),
    })
    expect(
      bundle.observations.find((o) => o.deploymentId === newer.uid)?.serving,
    ).toBe('not-serving')
    // The established pointer still describes what serves now.
    expect(reconcile(bundle).verdict).toBe('delivered-exact')
  })

  test('missing/short/conflicting revision metadata = unknown correlation', () => {
    for (const meta of [
      {},
      { githubCommitSha: ACCEPTED.slice(0, 7) },
      { githubCommitSha: ACCEPTED, gitlabCommitSha: OTHER },
      { githubCommitRef: 'main' },
    ]) {
      const d = deployment({ meta, gitSource: undefined })
      const bundle = map({
        project: project({ targets: { production: d } }),
        deploymentsPayload: payload([d]),
      })
      expect(bundle.observations[0].sourceRevision.sha).toBeNull()
      const r = reconcile(bundle)
      expect(r.correlation).toBe('unknown')
      expect(r.verdict).toBe('missing-revision-metadata')
      expect(r.acceptedRevisionDelivered).toBe(false)
    }
    expect(
      vercelSourceRevision(deployment(), vercelGitLink(project())).sha,
    ).toBe(ACCEPTED)
  })

  test('states and targets map honestly; unknown never ready/production', () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ readyState: 'QUEUED' }, 'queued', 'production'],
      [{ readyState: 'INITIALIZING' }, 'building', 'production'],
      [{ readyState: 'ERROR' }, 'failed', 'production'],
      [{ readyState: 'CANCELED' }, 'cancelled', 'production'],
      [{ readyState: 'BLOCKED' }, 'unknown', 'production'],
      [{ readyState: 'SOMETHING_NEW' }, 'unknown', 'production'],
      [{ target: 'staging' }, 'ready', 'staging'],
      [{ target: 'eu-west' }, 'ready', 'custom'],
    ]
    for (const [over, state, kind] of cases) {
      const d = deployment(over)
      const bundle = map({
        project: project({ targets: { production: null } }),
        deploymentsPayload: payload([d]),
      })
      expect(bundle.observations[0].state).toBe(state)
      expect(bundle.observations[0].environment.kind).toBe(kind)
      expect(bundle.observations[0].serving).toBe('unknown')
    }
    const noTarget = deployment()
    delete (noTarget as Record<string, unknown>).target
    const bundle = map({
      project: project({ targets: { production: null } }),
      deploymentsPayload: payload([noTarget]),
    })
    expect(bundle.observations[0].environment).toEqual({
      kind: 'custom',
      name: 'unknown-target',
    })
  })

  test('incomplete: pagination, malformed list/entries, other project excluded', () => {
    const paged = map({
      deploymentsPayload: payload([deployment()], {
        pagination: { count: 1, next: 12345, prev: null },
      }),
    })
    expect(paged.incomplete).toBe(true)
    const malformed = map({ deploymentsPayload: { nope: true } })
    expect(malformed.incomplete).toBe(true)
    // Pointer still provider-established from the project object.
    expect(malformed.observations).toHaveLength(1)
    const mixed = map({
      deploymentsPayload: payload([
        deployment(),
        'junk',
        deployment({ uid: 'dpl_other_project', projectId: 'prj_other' }),
        { readyState: 'READY' },
      ]),
    })
    expect(mixed.incomplete).toBe(true)
    expect(mixed.observations.map((o) => o.deploymentId)).toEqual(['dpl_prod1'])
  })

  test('project/team identity mismatch refuses to mint evidence', () => {
    expect(() =>
      map({ project: project({ id: 'prj_other', name: 'other-app' }) }),
    ).toThrow('did not match the operator binding')
    expect(() =>
      map({ project: project({ accountId: 'team_other' }) }),
    ).toThrow('did not match the bound team')
    expect(() => map({ project: null })).toThrow('malformed project')
    // Binding by resolved id also works.
    expect(
      map({ binding: { project: 'prj_123', team: null } }).projectId,
    ).toBe('prj_123')
  })

  test('safe external link: inspector on vercel.com or deployment host only', () => {
    expect(safeVercelUrl(deployment())).toBe(
      'https://vercel.com/team/my-app/dpl_prod1',
    )
    expect(
      safeVercelUrl({
        inspectorUrl: 'https://evil.example.com/x?token=1',
        url: 'my-app.vercel.app',
      }),
    ).toBe('https://my-app.vercel.app')
    expect(
      safeVercelUrl({ inspectorUrl: 'http://vercel.com/x', url: 'not a host' }),
    ).toBeNull()
    expect(safeVercelUrl({ url: 'user:pass@evil.example.com' })).toBeNull()
  })

  test('bundle validation rejects forged current claims and scope drift', () => {
    const bundle = map()
    const forged = structuredClone(bundle)
    forged.currentProductionDeploymentId = null
    forged.productionPointer = 'unknown'
    expect(validateVercelBundle(forged)).toBeNull()
    const drifted = structuredClone(bundle)
    drifted.scope = { ...drifted.scope, project: 'prj_other' }
    expect(validateVercelBundle(drifted)).toBeNull()
    const wrongSession = structuredClone(bundle)
    wrongSession.observations[0].sessionId = 'session-other'
    expect(validateVercelBundle(wrongSession)).toBeNull()
  })

  test('P1: caller-settable meta SHA without verified Git source never exact', () => {
    // Meta-only deployment (e.g. CLI deploy --meta): pointer +
    // ready + accepted SHA in meta still cannot deliver.
    const metaOnly = deployment({ gitSource: undefined })
    const bundle = map({
      project: project({ targets: { production: metaOnly } }),
      deploymentsPayload: payload([metaOnly]),
    })
    expect(bundle.observations[0].sourceRevision.sha).toBeNull()
    expect(bundle.currentEvidenceIncomplete).toBe(true)
    expect(bundle.notes.join(' ')).toContain('caller-settable')
    const r = reconcile(bundle)
    expect(r.correlation).toBe('unknown')
    expect(r.acceptedRevisionDelivered).toBe(false)
    // Git source for a DIFFERENT repository is not provenance.
    const wrongRepo = deployment({
      gitSource: { type: 'github', repoId: 99999, ref: 'main', sha: ACCEPTED },
    })
    const wrong = map({
      project: project({ targets: { production: wrongRepo } }),
      deploymentsPayload: payload([wrongRepo]),
    })
    expect(wrong.observations[0].sourceRevision.sha).toBeNull()
    expect(reconcile(wrong).acceptedRevisionDelivered).toBe(false)
    // No linked repository identity at all: also unverified.
    const unlinked = map({
      project: project({ link: undefined }),
    })
    expect(unlinked.observations[0].sourceRevision.sha).toBeNull()
    expect(reconcile(unlinked).acceptedRevisionDelivered).toBe(false)
    // Name-only link (org/repo, no repoId) + unrelated gitSource
    // repoId: identity unproven, never exact (Dot round 2 P2).
    const nameOnly = map({
      project: project({
        link: { type: 'github', org: 'ther12k', repo: 'my-app' },
        targets: {
          production: deployment({
            gitSource: { type: 'github', repoId: 99999, ref: 'main', sha: ACCEPTED },
          }),
        },
      }),
      deploymentsPayload: payload([
        deployment({
          gitSource: { type: 'github', repoId: 99999, ref: 'main', sha: ACCEPTED },
        }),
      ]),
    })
    expect(nameOnly.observations[0].sourceRevision.sha).toBeNull()
    expect(reconcile(nameOnly).correlation).toBe('unknown')
    expect(reconcile(nameOnly).acceptedRevisionDelivered).toBe(false)
    expect(
      vercelGitLink(project({ link: { type: 'github', org: 'o', repo: 'r' } })),
    ).toBeNull()
    // gitSource/meta disagreement is a conflict, never exact.
    const conflict = deploymentAt(OTHER)
    conflict.meta = { githubCommitSha: ACCEPTED, githubCommitRef: 'main' }
    const conflicted = map({
      project: project({ targets: { production: conflict } }),
      deploymentsPayload: payload([conflict]),
    })
    expect(conflicted.observations[0].sourceRevision.sha).toBeNull()
    expect(reconcile(conflicted).acceptedRevisionDelivered).toBe(false)
  })

  test('incomplete kinds: truncated history vs incomplete current evidence', () => {
    const paged = map({
      deploymentsPayload: payload([deployment()], {
        pagination: { count: 1, next: 12345, prev: null },
      }),
    })
    expect(paged.historyTruncated).toBe(true)
    expect(paged.currentEvidenceIncomplete).toBe(false)
    expect(paged.incomplete).toBe(true)
    // Pointer still established despite truncated history.
    expect(reconcile(paged).verdict).toBe('delivered-exact')
    const noPointer = map({ project: project({ targets: { production: null } }) })
    expect(noPointer.currentEvidenceIncomplete).toBe(true)
    expect(noPointer.historyTruncated).toBe(false)
  })

  test('P2 helpers: failed refresh stale-marking and idle expiry delay', () => {
    const bundle = map()
    // Refresh failure after a verified bundle: connected -> stale,
    // and the transition is idempotent (error preserved by caller).
    const stale = markVercelStale(bundle.connection)
    expect(stale.state).toBe('disconnected')
    expect(markVercelStale(stale)).toBe(stale)
    expect(
      reconcile(bundle, { connection: stale }).acceptedRevisionDelivered,
    ).toBe(false)
    // Idle expiry: timer delay reaches exactly the TTL boundary.
    const observed = Date.parse(bundle.observedAt)
    expect(
      vercelExpiryDelayMs(bundle, bundle.connection, observed, 15 * 60_000),
    ).toBe(15 * 60_000 + 1)
    expect(
      vercelExpiryDelayMs(
        bundle, bundle.connection, observed + 15 * 60_000, 15 * 60_000,
      ),
    ).toBe(0)
    expect(vercelExpiryDelayMs(bundle, stale, observed, 15 * 60_000)).toBeNull()
    expect(
      vercelExpiryDelayMs(null, bundle.connection, observed, 15 * 60_000),
    ).toBeNull()
  })

  test('stale: disconnect and prior session invalidate current evidence', () => {
    const bundle = map()
    const disconnected = reconcile(bundle, {
      connection: { ...bundle.connection, state: 'disconnected' },
    })
    expect(disconnected.freshness).toBe('stale')
    expect(disconnected.acceptedRevisionDelivered).toBe(false)
    const priorSession = reconcile(bundle, {
      connection: {
        state: 'connected',
        sessionId: 'session-2',
        connectedAt: '2026-12-15T11:59:00.000Z',
      },
    })
    expect(priorSession.freshness).toBe('stale')
    expect(priorSession.acceptedRevisionDelivered).toBe(false)
    const aged = reconcile(bundle, {
      now: new Date('2026-12-15T12:30:00.000Z'),
    })
    expect(aged.freshness).toBe('stale')
  })
})

// --- Bridge endpoint with a mock api.vercel.com -------------------

const makeRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-vercel-'))
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.')
  git('commit', '-m', 'init')
  return dir
}

const ORIGIN = 'http://127.0.0.1:5173'
async function pairedBridge(
  options: Parameters<typeof createBridge>[0],
) {
  const bridge = createBridge({
    port: 0,
    pairingCode: '123456',
    log: () => {},
    ...options,
  })
  const base = `http://127.0.0.1:${bridge.server.port}`
  const pair = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ code: '123456' }),
  })
  const body = await pair.json()
  return { bridge, base, token: body.token as string, repo: body.repo }
}
const observeCall = (base: string, token: string, body: unknown) =>
  fetch(`${base}/api/vercel/observe`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })

describe('bridge capability: off by default, GET-only, credential-isolated', () => {
  test('option validation: binding and token must come together', () => {
    const dir = makeRepo()
    try {
      expect(() =>
        createBridge({ repo: dir, port: 0, vercelProject: 'my-app' }),
      ).toThrow('BIKINPAKEAI_VERCEL_TOKEN')
      expect(() =>
        createBridge({ repo: dir, port: 0, vercelToken: 'synthetic' }),
      ).toThrow('without --vercel-project')
      expect(() =>
        createBridge({
          repo: dir, port: 0, vercelTeam: 'team_1',
          vercelToken: 'synthetic',
        }),
      ).toThrow('without --vercel-project')
      expect(() =>
        createBridge({
          repo: dir, port: 0, vercelProject: 'https://evil.example.com',
          vercelToken: 'synthetic',
        }),
      ).toThrow('explicit project')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('disabled bridge refuses observe; enabled is fixed-host GET-only', async () => {
    const dir = makeRepo()
    const calls: { url: string; method: string; auth: string | null; redirect: string }[] = []
    const mockFetch = (async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        method: init.method ?? 'GET',
        auth: new Headers(init.headers).get('authorization'),
        redirect: String(init.redirect),
      })
      const body = String(url).includes('/v9/projects/')
        ? project()
        : payload([deployment()])
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const off = await pairedBridge({ repo: dir })
      expect(off.repo.capabilities.vercelReadonly).toBe(false)
      const refused = await observeCall(off.base, off.token, { confirmed: true })
      expect(refused.status).toBe(403)
      off.bridge.stop()

      const logs: string[] = []
      const on = await pairedBridge({
        repo: dir,
        vercelProject: 'my-app',
        vercelTeam: 'team_123',
        vercelToken: 'synthetic-vercel-token-pr23',
        vercelFetch: mockFetch,
        log: (line) => logs.push(line),
      })
      expect(on.repo.capabilities).toMatchObject({
        vercelReadonly: true,
        vercelProject: 'my-app',
        vercelTeam: 'team_123',
      })
      // Workspace-supplied project/token fields are refused outright.
      for (const bad of [
        { confirmed: true, project: 'other' },
        { confirmed: true, token: 'x' },
        { confirmed: false },
        {},
      ]) {
        const res = await observeCall(on.base, on.token, bad)
        expect(res.status).toBe(400)
      }
      expect(calls).toHaveLength(0)
      const res = await observeCall(on.base, on.token, { confirmed: true })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(validateVercelBundle(body.observation)).not.toBeNull()
      expect(body.observation.currentProductionDeploymentId).toBe('dpl_prod1')
      // Fixed host, GET only, team-scoped, token only in the header.
      expect(calls).toHaveLength(2)
      for (const call of calls) {
        expect(call.url.startsWith('https://api.vercel.com/')).toBe(true)
        expect(call.method).toBe('GET')
        expect(call.redirect).toBe('error')
        expect(call.auth).toBe('Bearer synthetic-vercel-token-pr23')
        expect(call.url).not.toContain('synthetic-vercel-token-pr23')
        expect(call.url).toContain('teamId=team_123')
      }
      expect(calls[0].url).toContain('/v9/projects/my-app')
      expect(calls[1].url).toContain('/v7/deployments?projectId=prj_123')
      // Token never reaches the workspace or the logs.
      expect(JSON.stringify(body)).not.toContain('synthetic-vercel-token-pr23')
      expect(logs.join('\n')).not.toContain('synthetic-vercel-token-pr23')
      on.bridge.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rate limit, revocation, malformed: sanitized errors, unknown state', async () => {
    const cases: [number, Record<string, string>, string][] = [
      [429, { 'retry-after': '42' }, 'rate limited'],
      [401, {}, 'refused the token'],
      [403, {}, 'refused the token'],
      [404, {}, 'not found'],
      [500, {}, 'failed (500)'],
    ]
    for (const [status, headers, needle] of cases) {
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ error: { message: 'secret-body' } }), {
          status,
          headers,
        })) as typeof fetch
      await expect(
        observeVercel(BINDING, 'synthetic-vercel-token-pr23', SESSION, fetchImpl),
      ).rejects.toThrow(needle)
      await observeVercel(
        BINDING, 'synthetic-vercel-token-pr23', SESSION, fetchImpl,
      ).catch((e: Error) => {
        expect(e.message).not.toContain('secret-body')
        expect(e.message).not.toContain('synthetic-vercel-token-pr23')
        expect(e.message).toContain('unknown')
      })
    }
    const malformed = (async () =>
      new Response('not json', { status: 200 })) as typeof fetch
    await expect(
      observeVercel(BINDING, 'synthetic', SESSION, malformed),
    ).rejects.toThrow('malformed JSON')
  })

  test('token env-only capture-then-delete; absent from snapshot/export/IndexedDB keys', () => {
    const bridgeSrc = readFileSync(
      join(import.meta.dir, '../bridge/bridge.ts'),
      'utf8',
    )
    expect(bridgeSrc).toContain('delete process.env.BIKINPAKEAI_VERCEL_TOKEN')
    expect(bridgeSrc).not.toContain("flag('--vercel-token')")
    // Session-only: no storage key, snapshot section, or export field
    // exists for Vercel observations or the token.
    for (const file of [
      '../src/storage-keys.ts',
      '../src/project-snapshot.ts',
      '../src/project-store.ts',
      '../src/release-metadata.ts',
    ]) {
      const src = readFileSync(join(import.meta.dir, file), 'utf8')
      expect(src.toLowerCase()).not.toContain('vercel')
    }
  })

  test('combined verify + Vercel: synthetic token reaches no child process', async () => {
    const dir = makeRepo()
    const secrets = {
      BIKINPAKEAI_VERCEL_TOKEN: 'synthetic-vercel-token-pr23',
      BIKINPAKEAI_GITHUB_TOKEN: 'synthetic-github-token-pr23',
    }
    const saved = { ...process.env }
    Object.assign(process.env, secrets)
    try {
      const { bridge, base, token } = await pairedBridge({
        repo: dir,
        allowVerifyTrustedRepo: true,
        verifyCommands: [[
          'bun', '-e',
          'console.log(JSON.stringify(Object.keys(process.env).sort()))',
        ]],
        vercelProject: 'my-app',
        vercelToken: secrets.BIKINPAKEAI_VERCEL_TOKEN,
        vercelFetch: (async (url: string) =>
          new Response(
            JSON.stringify(
              String(url).includes('/v9/projects/')
                ? project()
                : payload([deployment()]),
            ),
            { status: 200 },
          )) as typeof fetch,
      })
      const state = await (
        await fetch(`${base}/api/repo/state`, {
          headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
        })
      ).json()
      const commandId = state.repo.capabilities.verifyCommands[0].id
      // Observe first (token in active use), then run verification.
      expect(
        (await observeCall(base, token, { confirmed: true })).status,
      ).toBe(200)
      const run = await fetch(`${base}/api/verify/run`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          confirmed: true,
          commandId,
          runId: 'run-123e4567-e89b-42d3-a456-426614174023',
          ctxId: 'ctx-vercel-pr23',
          specDigest: `sha256:${'a'.repeat(64)}`,
          handoffDigest: `sha256:${'b'.repeat(64)}`,
          expectedRepoId: state.repo.repoId,
          expectedHead: state.repo.head,
        }),
      })
      expect(run.status).toBe(200)
      const body = await run.json()
      const childEnvKeys = JSON.parse(
        body.verification.output.trim().split('\n').at(-1),
      ) as string[]
      expect(childEnvKeys).not.toContain('BIKINPAKEAI_VERCEL_TOKEN')
      expect(childEnvKeys).not.toContain('BIKINPAKEAI_GITHUB_TOKEN')
      expect(JSON.stringify(body)).not.toContain(secrets.BIKINPAKEAI_VERCEL_TOKEN)
      bridge.stop()
    } finally {
      for (const key of Object.keys(secrets)) delete process.env[key]
      Object.assign(process.env, saved)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

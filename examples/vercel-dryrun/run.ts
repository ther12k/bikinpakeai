// Vercel operator runbook DRY-RUN — MOCK ONLY.
// Exercises the runbook sequence (docs/VERCEL-OPERATOR-EVIDENCE.md)
// against in-memory fixture payloads: no network, no credentials,
// no real project. Output is rehearsal evidence only and must
// never be recorded as the operator gate, which stays OPEN until
// an operator runs it live on a project they own.
import { canonicalEnvironment, reconcileDeployment } from '../../src/deployment-evidence'
import { mapVercelObservation, markVercelStale } from '../../src/vercel-observation'

const ACCEPTED = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const dep = (sha: string, over: Record<string, unknown> = {}) => ({
  uid: 'dpl_mock_prod', name: 'mock-app', projectId: 'prj_mock',
  url: 'mock-app.vercel.app', readyState: 'READY', target: 'production',
  createdAt: Date.parse('2026-12-15T11:50:00.000Z'),
  meta: { githubCommitSha: sha },
  gitSource: { type: 'github', repoId: 12345, ref: 'main', sha }, ...over,
})
const project = (prod: unknown) => ({
  id: 'prj_mock', name: 'mock-app', accountId: 'team_mock',
  link: { type: 'github', org: 'example', repo: 'mock-app', repoId: 12345, productionBranch: 'main' },
  targets: { production: prod },
})
const run = (label: string, prod: unknown, now = '2026-12-15T12:00:00.000Z', extra: unknown[] = [], disconnect = false) => {
  const bundle = mapVercelObservation({
    binding: { project: 'mock-app', team: 'team_mock' },
    project: project(prod),
    deploymentsPayload: { deployments: [prod, ...extra], pagination: { count: 1 + extra.length, next: null, prev: null } },
    sessionId: 'mock-session', connectedAt: '2026-12-15T11:45:00.000Z',
    observedAt: '2026-12-15T11:58:00.000Z',
  })
  const r = reconcileDeployment({
    readyToRelease: true,
    releaseRecord: { kind: 'none', version: null, environment: null, revisionSha: null },
    acceptedRevisionSha: ACCEPTED,
    intendedEnvironment: canonicalEnvironment('production'),
    intendedScope: bundle.scope, observations: bundle.observations,
    connection: disconnect ? markVercelStale(bundle.connection) : bundle.connection, now: new Date(now),
  })
  console.log(`[MOCK dry-run] ${label}: correlation=${r.correlation} delivered=${r.acceptedRevisionDelivered} freshness=${r.freshness}`)
  return { ...r, observations: bundle.observations }
}
const exact = run('production = accepted revision', dep(ACCEPTED))
const different = run('production = other revision', dep(OTHER))
const metaOnly = run('meta-only SHA, no git source', dep(ACCEPTED, { gitSource: undefined }))
const stale = run('exact but observed >15min ago', dep(ACCEPTED), '2026-12-15T12:30:00.000Z')
// Preview matches accepted, production serves other: preview evidence
// must not make production delivered.
const previewOnly = run('preview=accepted, production=other', dep(OTHER), '2026-12-15T12:00:00.000Z',
  [dep(ACCEPTED, { uid: 'dpl_mock_preview', target: null, url: 'mock-app-preview.vercel.app' })])
const disconnected = run('exact then disconnect/revoked', dep(ACCEPTED), '2026-12-15T12:00:00.000Z', [], true)
// Row identity oracle (Dot PR #35 sibling P3): a count alone cannot
// prove WHICH deployment survived mapping. Pin deploymentId +
// environment kind/name + source SHA for every expected row.
const row = (obs: typeof exact.observations, id: string, kind: string, sha: string | null) =>
  obs.some((o) => o.deploymentId === id && o.environment.kind === kind
    && o.environment.name === kind && o.sourceRevision.sha === sha)
const checks: [string, boolean][] = [
  ['exact delivered', exact.correlation === 'exact' && exact.acceptedRevisionDelivered === true
    && exact.observations.length === 1 && row(exact.observations, 'dpl_mock_prod', 'production', ACCEPTED)],
  ['different not delivered', different.correlation === 'different' && different.acceptedRevisionDelivered === false
    && row(different.observations, 'dpl_mock_prod', 'production', OTHER)],
  // Meta-only SHA is not provenance: row survives with sha null.
  ['meta-only unknown, not delivered', metaOnly.correlation === 'unknown' && metaOnly.acceptedRevisionDelivered === false
    && row(metaOnly.observations, 'dpl_mock_prod', 'production', null)],
  ['stale not delivered', stale.freshness === 'stale' && stale.acceptedRevisionDelivered === false
    && row(stale.observations, 'dpl_mock_prod', 'production', ACCEPTED)],
  // Both scoped rows survive mapping with their own identity/SHA
  // (preview row not dropped, not relabeled production) and
  // production correlation is independently 'different'.
  ['preview match does not deliver production', previewOnly.observations.length === 2
    && row(previewOnly.observations, 'dpl_mock_preview', 'preview', ACCEPTED)
    && row(previewOnly.observations, 'dpl_mock_prod', 'production', OTHER)
    && previewOnly.correlation === 'different' && previewOnly.acceptedRevisionDelivered === false],
  // Disconnect reason asserted independently: exact revision but
  // stale freshness after markVercelStale, so not delivered.
  ['disconnect not delivered', disconnected.correlation === 'exact'
    && disconnected.freshness === 'stale' && disconnected.acceptedRevisionDelivered === false
    && row(disconnected.observations, 'dpl_mock_prod', 'production', ACCEPTED)],
]
for (const [name, ok] of checks) console.log(`[MOCK dry-run] check ${name}: ${ok ? 'PASS' : 'FAIL'}`)
if (checks.some(([, ok]) => !ok)) process.exit(1)
console.log('[MOCK dry-run] rehearsal complete — operator gate remains OPEN/unproven; no network or credentials used.')

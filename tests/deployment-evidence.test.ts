import { describe, expect, test } from 'bun:test'
import {
  canonicalEnvironment,
  correlateRevision,
  environmentFromLabel,
  reconcileDeployment,
  validateDeploymentObservation,
  type DeploymentObservation,
} from '../src/deployment-evidence'
import {
  ACCEPTED,
  CONNECTION,
  SCOPE,
  EARLIER,
  MERGE,
  NOW,
  OTHER,
  observation,
  scenarios,
} from './fixtures/deployment-evidence'

const reconcile = (
  observations: unknown[],
  over: Partial<Parameters<typeof reconcileDeployment>[0]> = {},
) =>
  reconcileDeployment({
    readyToRelease: true,
    releaseRecord: {
      kind: 'recorded',
      version: 'v0.4.1',
      environment: 'Production',
      revisionSha: ACCEPTED,
    },
    acceptedRevisionSha: ACCEPTED,
    intendedEnvironment: canonicalEnvironment('production'),
    intendedScope: SCOPE,
    observations,
    connection: CONNECTION,
    now: NOW,
    ...over,
  })

describe('revision correlation identity', () => {
  test('exact only for identical full-length SHAs', () => {
    expect(correlateRevision(ACCEPTED, ACCEPTED)).toBe('exact')
    expect(correlateRevision(ACCEPTED, ACCEPTED.toUpperCase())).toBe('exact')
    expect(correlateRevision(ACCEPTED, OTHER)).toBe('different')
  })
  test('short, prefix, or missing SHAs are unknown, never exact', () => {
    expect(correlateRevision(ACCEPTED.slice(0, 7), ACCEPTED)).toBe('unknown')
    expect(correlateRevision(ACCEPTED, ACCEPTED.slice(0, 12))).toBe('unknown')
    expect(correlateRevision(ACCEPTED, null)).toBe('unknown')
    expect(correlateRevision(null, ACCEPTED)).toBe('unknown')
    expect(correlateRevision('aaaaaaa', 'aaaaaaa')).toBe('unknown')
  })
})

describe('eight Astra PR #22 scenarios', () => {
  test('exact SHA in intended environment is delivered', () => {
    const r = reconcile(scenarios.exactIntended)
    expect(r.verdict).toBe('delivered-exact')
    expect(r.correlation).toBe('exact')
    expect(r.environmentMatch).toBe('intended')
    expect(r.freshness).toBe('current')
    expect(r.releaseObserved).toBe(true)
    expect(r.acceptedRevisionDelivered).toBe(true)
    // Ready is still not health.
    expect(r.applicationHealth).toBe('unknown')
  })

  test('different SHA success: release observed, accepted not delivered', () => {
    const r = reconcile(scenarios.differentShaServing)
    expect(r.verdict).toBe('different-revision-serving')
    expect(r.correlation).toBe('different')
    expect(r.releaseObserved).toBe(true)
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.headline).toContain(OTHER.slice(0, 7))
    expect(r.headline).toContain(ACCEPTED.slice(0, 7))
  })

  test('preview mistaken for production stays preview evidence', () => {
    const r = reconcile(scenarios.previewOnly)
    expect(r.verdict).toBe('preview-or-other-environment')
    expect(r.environmentMatch).toBe('different')
    expect(r.correlation).toBe('exact')
    expect(r.releaseObserved).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(false)
  })

  test('missing revision metadata: correlation unknown, not delivered', () => {
    const r = reconcile(scenarios.missingRevision)
    expect(r.verdict).toBe('missing-revision-metadata')
    expect(r.correlation).toBe('unknown')
    expect(r.releaseObserved).toBe(true)
    expect(r.acceptedRevisionDelivered).toBe(false)
  })

  test('superseded success: exact deployment noted, current one rules', () => {
    const r = reconcile(scenarios.supersededSuccess)
    expect(r.observation?.deploymentId).toBe('dep-other')
    expect(r.verdict).toBe('different-revision-serving')
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.notes.join(' ')).toContain('superseded')
    // Alone, the superseded exact deployment is not current evidence.
    const alone = reconcile([scenarios.supersededSuccess[0]])
    expect(alone.verdict).toBe('superseded')
    expect(alone.releaseObserved).toBe(false)
    expect(alone.acceptedRevisionDelivered).toBe(false)
  })

  test('rollback to earlier revision is named, never inferred', () => {
    const r = reconcile(scenarios.rollbackEarlier)
    expect(r.verdict).toBe('rollback-serving')
    expect(r.correlation).toBe('different')
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.headline).toContain(EARLIER.slice(0, 7))
    // Same SHA without a provider-reported rollback reason is just
    // a different revision — age ordering is never guessed.
    const plain = reconcile([
      observation({ sourceRevision: { sha: EARLIER, branch: 'main' } }),
    ])
    expect(plain.verdict).toBe('different-revision-serving')
  })

  test('stale after disconnect: exact history, not current evidence', () => {
    const r = reconcile(scenarios.staleAfterDisconnect, {
      connection: { state: 'disconnected', sessionId: null, connectedAt: null },
    })
    expect(r.verdict).toBe('stale')
    expect(r.freshness).toBe('stale')
    expect(r.correlation).toBe('exact')
    expect(r.releaseObserved).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(false)
    // Age alone also stales a connected observation past the window.
    const old = reconcile([
      observation({ observedAt: '2026-12-15T11:00:00.000Z' }),
    ])
    expect(old.freshness).toBe('stale')
    expect(old.acceptedRevisionDelivered).toBe(false)
  })

  test('merge/squash different identity never becomes exact', () => {
    const evidenced = reconcile(scenarios.squashDifferentIdentity)
    expect(evidenced.correlation).toBe('different')
    expect(evidenced.lineage).toBe('evidenced')
    expect(evidenced.acceptedRevisionDelivered).toBe(false)
    expect(evidenced.headline).toContain(MERGE.slice(0, 7))
    const claimed = reconcile(scenarios.squashClaimedOnly)
    expect(claimed.correlation).toBe('different')
    expect(claimed.lineage).toBe('claimed-unverified')
    expect(claimed.acceptedRevisionDelivered).toBe(false)
    expect(claimed.notes.join(' ')).toContain('without evidence')
  })
})

describe('ready-to-release vs release-observed separation', () => {
  test('ready to release with no observation: nothing observed', () => {
    const r = reconcile([])
    expect(r.readyToRelease).toBe(true)
    expect(r.verdict).toBe('not-observed')
    expect(r.releaseObserved).toBe(false)
    expect(r.freshness).toBe('not-observed')
  })
  test('deployment evidence never grants or blocks readiness', () => {
    // Observed exact delivery does not flip a not-ready gate...
    expect(
      reconcile(scenarios.exactIntended, { readyToRelease: false })
        .readyToRelease,
    ).toBe(false)
    // ...and a failed deployment does not revoke a ready gate.
    const failed = reconcile([
      observation({ state: 'failed', serving: 'not-serving' }),
    ])
    expect(failed.readyToRelease).toBe(true)
    expect(failed.verdict).toBe('failed')
    expect(failed.acceptedRevisionDelivered).toBe(false)
  })
  test('release record stays its own dimension', () => {
    const r = reconcile([], {
      releaseRecord: {
        kind: 'simulated',
        version: 'v0.4.0',
        environment: 'Production',
        revisionSha: null,
      },
    })
    expect(r.releaseRecord.kind).toBe('simulated')
    expect(r.releaseObserved).toBe(false)
  })
})

describe('state and serving honesty', () => {
  test('ready but not established serving is not delivered', () => {
    for (const serving of ['not-serving', 'unknown'] as const) {
      const r = reconcile([observation({ serving })])
      expect(r.verdict).toBe('not-serving')
      expect(r.releaseObserved).toBe(false)
      expect(r.acceptedRevisionDelivered).toBe(false)
    }
  })
  test('queued/building/cancelled/unknown never deliver', () => {
    for (const state of ['queued', 'building'] as const) {
      const r = reconcile([observation({ state, serving: 'not-serving' })])
      expect(r.verdict).toBe('in-progress')
      expect(r.acceptedRevisionDelivered).toBe(false)
    }
    const cancelled = reconcile([
      observation({ state: 'cancelled', serving: 'not-serving' }),
    ])
    expect(cancelled.verdict).toBe('cancelled')
    const unknown = reconcile([
      observation({ state: 'unknown', serving: 'unknown' }),
    ])
    expect(unknown.verdict).toBe('unknown')
    expect(unknown.releaseObserved).toBe(false)
  })
  test('unknown connection cannot establish current evidence', () => {
    const r = reconcile(scenarios.exactIntended, {
      connection: { state: 'unknown', sessionId: null, connectedAt: null },
    })
    expect(r.freshness).toBe('unknown')
    expect(r.releaseObserved).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(false)
  })
  test('custom environment must match by name', () => {
    const qa = canonicalEnvironment('custom', 'qa-2')
    const r = reconcile(
      [observation({ environment: canonicalEnvironment('custom', 'eu-west') })],
      { intendedEnvironment: qa },
    )
    expect(r.environmentMatch).toBe('different')
    expect(r.acceptedRevisionDelivered).toBe(false)
    const match = reconcile([observation({ environment: qa })], {
      intendedEnvironment: qa,
    })
    expect(match.acceptedRevisionDelivered).toBe(true)
  })
  test('workspace labels map without inventing production', () => {
    expect(environmentFromLabel('Production').kind).toBe('production')
    expect(environmentFromLabel('Staging').kind).toBe('staging')
    expect(environmentFromLabel('Local')).toEqual({
      kind: 'custom',
      name: 'Local',
    })
  })
})

describe('observation validation', () => {
  test('fixture observations are valid', () => {
    for (const list of Object.values(scenarios))
      for (const o of list)
        expect(validateDeploymentObservation(o)).toEqual([])
  })
  test('malformed observations are rejected whole and counted', () => {
    const bad: unknown[] = [
      null,
      { ...observation(), state: 'success' },
      { ...observation(), sourceRevision: { sha: 'abc1234', branch: 'main' } },
      // Preview wearing a production name: the classic mix-up.
      {
        ...observation(),
        environment: { kind: 'preview', name: 'production' },
      },
      { ...observation(), environment: { kind: 'custom', name: ' ' } },
      { ...observation(), serving: 'current', state: 'building' },
      {
        ...observation(),
        serving: 'current',
        supersededByDeploymentId: 'dep-2',
      },
      { ...observation(), url: 'http://provider.example/x' },
      { ...observation(), url: 'https://user:pass@provider.example/x' },
      {
        ...observation(),
        lineage: {
          kind: 'squash',
          integratedRevision: ACCEPTED,
          evidence: null,
          observedAt: NOW.toISOString(),
        },
      },
    ]
    for (const candidate of bad)
      expect(validateDeploymentObservation(candidate).length).toBeGreaterThan(0)
    const r = reconcile(bad)
    expect(r.invalidObservations).toBe(bad.length)
    expect(r.verdict).toBe('not-observed')
    expect(r.acceptedRevisionDelivered).toBe(false)
  })
  test('a valid observation survives alongside malformed ones', () => {
    const r = reconcile([{ nope: true }, ...scenarios.exactIntended])
    expect(r.invalidObservations).toBe(1)
    expect(r.acceptedRevisionDelivered).toBe(true)
  })
})

describe('Dot PR #22 P1: reduction, revocation, conflicts', () => {
  const currentExact = observation({
    observedAt: '2026-12-15T11:56:00.000Z',
  })
  const revoked = observation({
    serving: 'superseded',
    supersededByDeploymentId: 'dep-other',
    observedAt: '2026-12-15T11:59:00.000Z',
  })
  test('newer revocation beats historical current inside TTL, any order', () => {
    for (const list of [
      [currentExact, revoked],
      [revoked, currentExact],
    ]) {
      const r = reconcile(list)
      expect(r.observation?.serving).toBe('superseded')
      expect(r.verdict).toBe('superseded')
      expect(r.releaseObserved).toBe(false)
      expect(r.acceptedRevisionDelivered).toBe(false)
    }
    const notServing = reconcile([
      currentExact,
      observation({
        serving: 'not-serving',
        observedAt: '2026-12-15T11:59:00.000Z',
      }),
    ])
    expect(notServing.verdict).toBe('not-serving')
    expect(notServing.acceptedRevisionDelivered).toBe(false)
  })
  test('equal-time contradiction for one deployment is unknown', () => {
    const r = reconcile([
      observation({ observedAt: '2026-12-15T11:58:00.000Z' }),
      observation({
        serving: 'not-serving',
        observedAt: '2026-12-15T11:58:00.000Z',
      }),
    ])
    expect(r.verdict).toBe('unknown')
    expect(r.conflictingObservations).toBeGreaterThan(0)
    expect(r.releaseObserved).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(false)
  })
  test('multiple tied serving claims are unknown; newer claim resolves', () => {
    const tied = reconcile([
      observation({ deploymentId: 'dep-a' }),
      observation({
        deploymentId: 'dep-b',
        sourceRevision: { sha: OTHER, branch: 'main' },
      }),
    ])
    expect(tied.verdict).toBe('unknown')
    expect(tied.acceptedRevisionDelivered).toBe(false)
    const resolved = reconcile([
      observation({
        deploymentId: 'dep-a',
        observedAt: '2026-12-15T11:50:00.000Z',
      }),
      observation({
        deploymentId: 'dep-b',
        sourceRevision: { sha: OTHER, branch: 'main' },
        observedAt: '2026-12-15T11:58:00.000Z',
      }),
    ])
    expect(resolved.verdict).toBe('different-revision-serving')
    expect(resolved.observation?.deploymentId).toBe('dep-b')
  })
})

describe('Dot PR #22 round 2: serving watermark', () => {
  const aCurrent = observation({
    deploymentId: 'dep-a',
    observedAt: '2026-12-15T11:50:00.000Z',
  })
  const bCurrent = observation({
    deploymentId: 'dep-b',
    sourceRevision: { sha: OTHER, branch: 'main' },
    observedAt: '2026-12-15T11:55:00.000Z',
  })
  const bNotServing = observation({
    deploymentId: 'dep-b',
    sourceRevision: { sha: OTHER, branch: 'main' },
    serving: 'not-serving',
    observedAt: '2026-12-15T11:58:00.000Z',
  })
  test('displaced A does not resurrect when B stops serving (TTL)', () => {
    for (const list of [
      [aCurrent, bCurrent, bNotServing],
      [bNotServing, aCurrent, bCurrent],
    ]) {
      const r = reconcile(list)
      expect(r.servingDisplaced).toBe(true)
      expect(r.releaseObserved).toBe(false)
      expect(r.acceptedRevisionDelivered).toBe(false)
      expect(r.verdict).not.toBe('delivered-exact')
      expect(r.notes.join(' ')).toContain('does not resurrect')
    }
    // Same when B is superseded with no replacement observed.
    const superseded = reconcile([
      aCurrent,
      bCurrent,
      observation({
        deploymentId: 'dep-b',
        sourceRevision: { sha: OTHER, branch: 'main' },
        serving: 'superseded',
        supersededByDeploymentId: 'dep-c',
        observedAt: '2026-12-15T11:58:00.000Z',
      }),
    ])
    expect(superseded.acceptedRevisionDelivered).toBe(false)
    expect(superseded.servingDisplaced).toBe(true)
  })
  test('explicitly observed rollback back to A delivers again', () => {
    const r = reconcile([
      aCurrent,
      bCurrent,
      bNotServing,
      observation({
        deploymentId: 'dep-a',
        servingReason: 'rollback',
        observedAt: '2026-12-15T11:59:00.000Z',
      }),
    ])
    expect(r.servingDisplaced).toBe(false)
    expect(r.verdict).toBe('delivered-exact')
    expect(r.acceptedRevisionDelivered).toBe(true)
  })
  test('later non-serving deployment never displaces current A', () => {
    const r = reconcile([
      aCurrent,
      observation({
        deploymentId: 'dep-b',
        sourceRevision: { sha: OTHER, branch: 'main' },
        state: 'failed',
        serving: 'not-serving',
        observedAt: '2026-12-15T11:58:00.000Z',
      }),
    ])
    expect(r.servingDisplaced).toBe(false)
    expect(r.acceptedRevisionDelivered).toBe(true)
  })
  test('preview serving move does not displace production A', () => {
    const r = reconcile([
      aCurrent,
      observation({
        deploymentId: 'dep-preview',
        environment: canonicalEnvironment('preview'),
        observedAt: '2026-12-15T11:58:00.000Z',
      }),
    ])
    expect(r.acceptedRevisionDelivered).toBe(true)
  })
})

describe('Dot PR #22 round 3: tied claims then withdrawal', () => {
  const aTied = observation({
    deploymentId: 'dep-a',
    observedAt: '2026-12-15T11:55:00.000Z',
  })
  const bTied = observation({
    deploymentId: 'dep-b',
    sourceRevision: { sha: OTHER, branch: 'main' },
    observedAt: '2026-12-15T11:55:00.000Z',
  })
  const bStopped = observation({
    deploymentId: 'dep-b',
    sourceRevision: { sha: OTHER, branch: 'main' },
    serving: 'not-serving',
    observedAt: '2026-12-15T11:58:00.000Z',
  })
  test('B stopping does not prove tied A serves, both orderings', () => {
    for (const list of [
      [aTied, bTied, bStopped],
      [bStopped, bTied, aTied],
    ]) {
      const r = reconcile(list)
      expect(r.verdict).toBe('unknown')
      expect(r.observationConflicted).toBe(true)
      expect(r.conflictingObservations).toBe(2)
      expect(r.releaseObserved).toBe(false)
      expect(r.acceptedRevisionDelivered).toBe(false)
    }
  })
  test('later explicit current observation of A resolves the tie', () => {
    const r = reconcile([
      aTied,
      bTied,
      bStopped,
      observation({
        deploymentId: 'dep-a',
        observedAt: '2026-12-15T11:59:00.000Z',
      }),
    ])
    expect(r.observationConflicted).toBe(false)
    expect(r.verdict).toBe('delivered-exact')
    expect(r.acceptedRevisionDelivered).toBe(true)
  })
})

describe('Dot PR #22: scope + trusted freshness + P2', () => {
  test('out-of-scope exact deployment is excluded, never delivered', () => {
    const r = reconcile([
      observation({
        scope: { provider: 'fixture', project: 'other-project', target: 'fixture-target' },
      }),
    ])
    expect(r.outOfScopeObservations).toBe(1)
    expect(r.verdict).toBe('not-observed')
    expect(r.acceptedRevisionDelivered).toBe(false)
    const unbound = reconcile(scenarios.exactIntended, {
      intendedScope: null,
    })
    expect(unbound.outOfScopeObservations).toBe(1)
    expect(unbound.acceptedRevisionDelivered).toBe(false)
  })
  test('prior-session / pre-reconnect observation is stale inside TTL', () => {
    const priorSession = reconcile([
      observation({ sessionId: 'session-0' }),
    ])
    expect(priorSession.freshness).toBe('stale')
    expect(priorSession.acceptedRevisionDelivered).toBe(false)
    const preReconnect = reconcile(scenarios.exactIntended, {
      connection: {
        state: 'connected',
        sessionId: 'session-1',
        connectedAt: '2026-12-15T11:59:30.000Z',
      },
    })
    expect(preReconnect.freshness).toBe('stale')
    expect(preReconnect.acceptedRevisionDelivered).toBe(false)
  })
  test('P2: null accepted SHA + recorded release + matching evidence stays unknown', () => {
    const r = reconcile(scenarios.exactIntended, {
      acceptedRevisionSha: null,
    })
    expect(r.releaseRecord.kind).toBe('recorded')
    expect(r.correlation).toBe('unknown')
    expect(r.acceptedRevisionDelivered).toBe(false)
  })
  test('scope/session are required by validation', () => {
    expect(
      validateDeploymentObservation({ ...observation(), scope: undefined })
        .length,
    ).toBeGreaterThan(0)
    expect(
      validateDeploymentObservation({ ...observation(), sessionId: '' })
        .length,
    ).toBeGreaterThan(0)
  })
})

describe('Deploy UI dimensions (source contract)', () => {
  test('panel shows dimensions separately, no global green verdict', async () => {
    const ui = await Bun.file(
      new URL('../src/components/WorkflowStages.tsx', import.meta.url),
    ).text()
    for (const label of [
      'Ready to release',
      'Release record',
      'Deployment observed',
      'Revision correlation',
      'Currently serving',
      'Observation freshness',
      'Application health',
      'Accepted revision delivered',
    ])
      expect(ui).toContain(label)
    expect(ui).toContain('reconcileDeployment')
    // The delivered row must not reuse the green success tag styling
    // as a blanket verdict for the whole stage.
    expect(ui).not.toContain('deployment-verdict green')
    // P2: accepted revision must not fall back to release metadata.
    expect(ui).not.toContain('acceptedRevisionSha ??')
    expect(ui).toContain('Unknown — last reported')
  })
})

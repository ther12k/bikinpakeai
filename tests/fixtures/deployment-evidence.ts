// Deployment evidence fixtures (M4 PR #22): the eight reconciliation
// scenarios from the Astra M4 plan, as provider-neutral observations.
// No real provider data — SHAs are synthetic, provider is "fixture".
import {
  canonicalEnvironment,
  type DeploymentConnection,
  type DeploymentObservation,
  type DeploymentScope,
} from '../../src/deployment-evidence'

export const NOW = new Date('2026-12-15T12:00:00.000Z')
export const ACCEPTED = 'a'.repeat(40)
export const OTHER = 'b'.repeat(40)
export const EARLIER = 'c'.repeat(40)
export const MERGE = 'd'.repeat(40)

const fresh = '2026-12-15T11:58:00.000Z'

export const SCOPE: DeploymentScope = {
  provider: 'fixture',
  project: 'fixture-project',
  target: 'fixture-target',
}
export const CONNECTION: DeploymentConnection = {
  state: 'connected',
  sessionId: 'session-1',
  connectedAt: '2026-12-15T11:45:00.000Z',
}

export const observation = (
  over: Partial<DeploymentObservation> = {},
): DeploymentObservation => ({
  scope: SCOPE,
  sessionId: 'session-1',
  deploymentId: 'dep-1',
  environment: canonicalEnvironment('production'),
  state: 'ready',
  sourceRevision: { sha: ACCEPTED, branch: 'main' },
  serving: 'current',
  servingReason: 'deployment',
  supersededByDeploymentId: null,
  lineage: null,
  url: 'https://provider.example/deployments/dep-1',
  createdAt: '2026-12-15T11:50:00.000Z',
  updatedAt: '2026-12-15T11:55:00.000Z',
  observedAt: fresh,
  ...over,
})

export const scenarios = {
  /** Same repository, exact accepted SHA, intended environment. */
  exactIntended: [observation()],
  /** Successful deployment of a different SHA, serving production. */
  differentShaServing: [
    observation({
      deploymentId: 'dep-other',
      sourceRevision: { sha: OTHER, branch: 'main' },
    }),
  ],
  /** Preview deployment that must not be mistaken for production. */
  previewOnly: [
    observation({
      deploymentId: 'dep-preview',
      environment: canonicalEnvironment('preview'),
    }),
  ],
  /** Provider gave no revision metadata. */
  missingRevision: [
    observation({
      deploymentId: 'dep-norev',
      sourceRevision: { sha: null, branch: 'main' },
    }),
  ],
  /** Accepted revision deployed successfully, then superseded by a
   * different revision now serving. */
  supersededSuccess: [
    observation({
      deploymentId: 'dep-accepted',
      serving: 'superseded',
      supersededByDeploymentId: 'dep-other',
      observedAt: '2026-12-15T11:57:00.000Z',
    }),
    observation({
      deploymentId: 'dep-other',
      sourceRevision: { sha: OTHER, branch: 'main' },
    }),
  ],
  /** Production rolled back to an earlier revision. */
  rollbackEarlier: [
    observation({
      deploymentId: 'dep-earlier',
      sourceRevision: { sha: EARLIER, branch: 'main' },
      servingReason: 'rollback',
    }),
  ],
  /** Exact deployment, but the observation predates a disconnect. */
  staleAfterDisconnect: [
    observation({ observedAt: '2026-12-15T11:59:00.000Z' }),
  ],
  /** Squash-merged: deployed identity differs from the accepted one,
   * lineage claimed with evidence. Still not exact. */
  squashDifferentIdentity: [
    observation({
      deploymentId: 'dep-squash',
      sourceRevision: { sha: MERGE, branch: 'main' },
      lineage: {
        kind: 'squash',
        integratedRevision: ACCEPTED,
        evidence: 'repository-observed',
        observedAt: fresh,
      },
    }),
  ],
  /** Same squash, lineage claimed with no evidence at all. */
  squashClaimedOnly: [
    observation({
      deploymentId: 'dep-squash-claim',
      sourceRevision: { sha: MERGE, branch: 'main' },
      lineage: {
        kind: 'merge',
        integratedRevision: ACCEPTED,
        evidence: null,
        observedAt: null,
      },
    }),
  ],
}

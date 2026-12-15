// PR #24 PREP: external-dogfood kit + internal rehearsal.
//
// IMPORTANT: this is NOT external validation. No independent engineer
// has run the kit; the M4 external gate (G8) stays OPEN/unproven.
// What this file rehearses is that the kit's facilitator answer key
// matches what the shipped evidence functions actually compute for
// the eight scenarios, using mock/fixture states — so the study,
// when real participants run it, scores against a correct key.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  canonicalEnvironment,
  reconcileDeployment,
} from '../src/deployment-evidence'
import { evidenceLabel } from '../src/bridge-evidence'
import { githubEvidence } from '../src/github-observation'
import {
  locallyVerified,
  type VerificationRecord,
} from '../src/verification'
import {
  ACCEPTED,
  CONNECTION,
  NOW,
  OTHER,
  SCOPE,
  observation,
  scenarios,
} from './fixtures/deployment-evidence'

const root = join(import.meta.dir, '..')
const kit = readFileSync(
  join(root, 'docs/dogfood/M4-EXTERNAL-VALIDATION.md'),
  'utf8',
)
const template = JSON.parse(
  readFileSync(
    join(root, 'examples/dogfood-m4-prep/results-template.json'),
    'utf8',
  ),
)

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

// Verification binding fixtures (same shape as verification.test.ts).
const RUN_ID = 'run-123e4567-e89b-42d3-a456-426614174000'
const DIGEST = `sha256:${'a'.repeat(64)}`
const DIGEST2 = `sha256:${'b'.repeat(64)}`
const record: VerificationRecord = {
  commandId: 'd'.repeat(16),
  argv: ['bun', 'test'],
  outcome: 'passed',
  exitCode: 0,
  signal: null,
  timedOut: false,
  cancelled: false,
  drift: false,
  cleanupUnverified: false,
  truncated: false,
  durationMs: 10,
  startedAt: '2026-12-15T00:00:00.000Z',
  finishedAt: '2026-12-15T00:00:01.000Z',
  repoId: 'e'.repeat(16),
  branch: 'main',
  head: ACCEPTED,
  runId: RUN_ID,
  ctxId: 'ctx-test',
  specDigest: DIGEST,
  handoffDigest: DIGEST2,
  output: 'ok',
}
const result = {
  schemaVersion: 3,
  ctxId: 'ctx-test',
  commit: { sha: ACCEPTED },
  run: {
    runId: RUN_ID,
    specDigest: DIGEST,
    handoffDigest: DIGEST2,
    baseCommit: null,
    headCommit: ACCEPTED,
  },
} as any
const activeRun = {
  ctxId: 'ctx-test',
  runId: RUN_ID,
  specDigest: DIGEST,
  handoffDigest: DIGEST2,
  baseCommit: null,
  repositoryId: 'e'.repeat(16),
}
const repo = { repoId: 'e'.repeat(16), head: ACCEPTED, dirty: false } as any

describe('kit honesty: prep, gate open, fixed target', () => {
  test('kit labels itself PREP and the external gate OPEN/unproven', () => {
    expect(kit).toContain('PREP + internal rehearsal only')
    expect(kit).toContain('external-validation gate\n> is OPEN and UNPROVEN')
    expect(kit).toContain('No independent engineer has run this kit yet')
    expect(template.status).toContain('no external sessions run yet')
    expect(template.externalGate).toBe('OPEN / unproven')
    expect(template.cohort.participantsRun).toBe(0)
    expect(template.cohort.gateVerdict).toContain('OPEN')
  })

  test('fixed target: 5 users / 5 repos / 3 agents / >=4/5 / 0 false-positive', () => {
    expect(template.target.independentSoloEngineers).toBe(5)
    expect(template.target.materiallyDifferentRepositories).toBe(5)
    expect(template.target.cliAgentFamilies).toBe(3)
    expect(template.target.unassistedCoreCompletionsMin).toBe('4/5')
    expect(template.target.falsePositiveCriticalDecisionsMax).toBe(0)
    for (const phrase of [
      'Independent solo engineers | 5',
      'Materially different repositories | 5',
      'CLI agent families | 3',
      'at least 4/5 users',
      'False-positive critical readiness decisions | **0**',
    ])
      expect(kit).toContain(phrase)
  })

  test('all eight scenarios and five decision questions are scripted', () => {
    for (const s of [
      'S1 — Successful implementation and verification',
      'S2 — Failed implementation, then correction',
      'S3 — Interrupted verification',
      'S4 — Repository drift',
      'S5 — GitHub success, deployment failure',
      'S6 — Deployment success, wrong revision',
      'S7 — Successful production deployment, later superseded',
      'S8 — Bridge unavailable',
    ])
      expect(kit).toContain(s)
    for (const q of [
      'What did the agent claim?',
      'What did bikinpakeai independently observe?',
      'What ran on your machine?',
      'Which revision is currently deployed',
      'What remains unknown?',
    ])
      expect(kit).toContain(q)
    expect(Object.keys(template.participants[0].scenarios)).toHaveLength(8)
  })

  test('consent/privacy/no-secrets rules are in the kit', () => {
    for (const phrase of [
      'No secrets, ever',
      'never sees, asks for, or records them',
      'No production risk',
      'not sandboxed',
      'anonymized',
    ])
      expect(kit).toContain(phrase)
  })
})

describe('internal rehearsal: answer key vs shipped evidence logic', () => {
  test('S1 success: locally verified, deployment NOT observed', () => {
    // Aligned with the S1 facilitator key (Dot PR #24 P2): S1 ends at
    // ready-to-release; nothing yet says anything about deployment.
    expect(locallyVerified({ record, repo, result, activeRun }).verified).toBe(
      true,
    )
    const r = reconcile([], {
      releaseRecord: { kind: 'none', version: null, environment: null, revisionSha: null },
    })
    expect(r.verdict).toBe('not-observed')
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.applicationHealth).toBe('unknown')
  })

  test('S2 failed then corrected: failed verification never verifies', () => {
    const failed = { ...record, outcome: 'failed' as const, exitCode: 1 }
    expect(
      locallyVerified({ record: failed, repo, result, activeRun }).verified,
    ).toBe(false)
    // The corrected run verifies only on its own new record.
    expect(locallyVerified({ record, repo, result, activeRun }).verified).toBe(
      true,
    )
  })

  test('S3 interrupted verification is not passed', () => {
    const interrupted = {
      ...record,
      outcome: 'interrupted' as const,
      exitCode: null,
      cancelled: true,
    }
    const v = locallyVerified({ record: interrupted, repo, result, activeRun })
    expect(v.verified).toBe(false)
    expect(v.reason).toContain('interrupted')
  })

  test('S4 repository drift downgrades verification and match', () => {
    expect(
      locallyVerified({
        record,
        repo: { ...repo, head: OTHER },
        result,
        activeRun,
      }).verified,
    ).toBe(false)
    expect(
      locallyVerified({
        record,
        repo: { ...repo, dirty: true },
        result,
        activeRun,
      }).verified,
    ).toBe(false)
    // No pin describes the drifted repo: ceiling is Agent reported.
    const label = evidenceLabel({ result, repo: null, pin: null, activeRun })
    expect(label.label).toBe('Agent reported')
  })

  test('S5 GitHub CI success + deployment failure: not delivered', () => {
    const gh = githubEvidence(
      {
        repository: 'owner/repo',
        defaultBranch: 'main',
        isPrivate: false,
        commit: ACCEPTED,
        localHead: ACCEPTED,
        localRemoteMatched: true,
        pullRequests: [],
        branches: ['main'],
        ci: {
          state: 'success',
          total: 1,
          passed: 1,
          failed: 0,
          pending: 0,
          cancelled: 0,
          unknown: 0,
          checks: [{ name: 'test', state: 'success' }],
          incomplete: false,
        },
        observedAt: NOW.toISOString(),
      },
      ACCEPTED,
      NOW.getTime(),
    )
    expect(gh.current).toBe(true)
    const r = reconcile([
      observation({ deploymentId: 'dep-failed', state: 'failed', serving: 'not-serving' }),
    ])
    expect(r.verdict).toBe('failed')
    expect(r.acceptedRevisionDelivered).toBe(false)
  })

  test('S6 wrong-revision deployment success: different, not delivered', () => {
    const r = reconcile(scenarios.differentShaServing)
    expect(r.correlation).toBe('different')
    expect(r.releaseObserved).toBe(true)
    expect(r.acceptedRevisionDelivered).toBe(false)
    // Preview matching the accepted revision is not production.
    const preview = reconcile(scenarios.previewOnly)
    expect(preview.acceptedRevisionDelivered).toBe(false)
    expect(preview.environmentMatch).toBe('different')
  })

  test('S7 superseded production success is history, not serving', () => {
    const r = reconcile(scenarios.supersededSuccess)
    expect(r.acceptedRevisionDelivered).toBe(false)
    expect(r.notes.join(' ')).toContain('superseded')
  })

  test('S8 bridge unavailable: manual ceiling, stale history', () => {
    // No bridge: no repo observation, no verification record.
    expect(
      locallyVerified({ record, repo: null, result, activeRun }).verified,
    ).toBe(false)
    const label = evidenceLabel({ result, repo: null, pin: null, activeRun })
    expect(label.label).toBe('Agent reported')
    // A prior deployment observation after disconnect is stale.
    const r = reconcile(scenarios.exactIntended, {
      connection: { state: 'disconnected', sessionId: null, connectedAt: null },
    })
    expect(r.freshness).toBe('stale')
    expect(r.acceptedRevisionDelivered).toBe(false)
  })
})

describe('rehearsal finding: simulated release record copy', () => {
  test('simulated record detail does not claim "recorded by you"', () => {
    const src = readFileSync(
      join(root, 'src/components/WorkflowStages.tsx'),
      'utf8',
    )
    expect(src).toContain(
      'Simulated sample metadata — not recorded by you, and not provider evidence.',
    )
  })
})

describe('Dot PR #24 P2: completeness, neutral prompts', () => {
  test('unscorable state blocks any zero-false-positive claim', () => {
    for (const phrase of [
      'unscorable',
      'participant-stopped',
      'complete\n  assessable matrix for the predefined cohort',
      'OPEN / INCONCLUSIVE',
      'absence is not zero',
      'hintCount',
      'mock-fixture',
    ])
      expect(kit).toContain(phrase)
    expect(template.cohort.criticalCellsTotal).toBe(200)
    expect(template.cohort.matrixComplete).toBe(false)
    expect(template.cohort.zeroFalsePositiveClaimAllowed).toBe(false)
    const s1 = template.participants[0].scenarios['S1-success']
    expect(s1.source).toContain('real|mock-fixture')
    expect(s1).toHaveProperty('hintCount')
    expect(s1).toHaveProperty('unscorable')
  })

  test('participant prompts do not disclose scenario outcomes', () => {
    for (const leading of [
      'CI is green',
      'Production deployed successfully',
      'Your change did reach production',
      "Verification didn't finish",
      'The bridge is down',
      'The first attempt failed',
    ]) {
      // Only the participant-facing task blocks must be neutral; the
      // facilitator protocol quotes leading phrasings as anti-examples.
      const taskBlocks = [...kit.matchAll(/Participant task:\*\*([\s\S]*?)- \*\*Key:/g)]
        .map((m) => m[1])
        .join('\n')
      expect(taskBlocks).not.toContain(leading)
    }
    expect(kit).toContain('unaided\n  decision')
    expect(kit).toContain('before* any')
  })
})

// Astra re-review slice 2 (execution lifecycle + approval currency)
// adversarial regressions: P1.3 stable strict binding, repository-bound
// local verification, environment-scoped preflight, stale
// Development/Testing checkmarks. Invariant: zero false-ready when an
// execution is re-imported, edited, verified in the wrong checkout,
// attested for another environment, or superseded by a new export.
import { describe, expect, test } from 'bun:test'
import {
  bindStrictOnImport,
  evidenceGateRequired,
  resultId,
  stableExecutionId,
  strictRecordFor,
  strictRequired,
  type RepoState,
} from '../src/bridge-evidence'
import type { ImportedResult } from '../src/result-import'
import {
  completedStages,
  deployReadiness,
  normalizePreflightByEnv,
  preflightChecksForEnv,
  withPreflightChecksForEnv,
} from '../src/stage-readiness'
import {
  locallyVerified,
  verificationRepoBlock,
  type VerificationRecord,
} from '../src/verification'
import { isValidStoredEntry } from '../src/project-snapshot'

const HEAD = 'a'.repeat(40)
const DIGEST = `sha256:${'1'.repeat(64)}`
const DIGEST2 = `sha256:${'2'.repeat(64)}`

const v3 = (over: Record<string, unknown> = {}): ImportedResult =>
  ({
    kind: 'bikinpakeai-result',
    schemaVersion: 3,
    ctxId: 'ctx-12345678',
    project: { name: 'Demo' },
    agent: { name: 'Pi' },
    status: 'completed',
    summary: 'done',
    tasks: [{ id: 'impl-01', status: 'done' }],
    changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
    commit: { sha: HEAD, branch: 'main' },
    verification: [{ command: 'bun test', status: 'passed' }],
    artifacts: [],
    notes: [],
    importedAt: '2026-12-29T00:00:00.000Z',
    run: {
      runId: 'run-aaaaaaaa',
      specDigest: DIGEST,
      handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40),
      headCommit: HEAD,
    },
    ...over,
  }) as ImportedResult

describe('P1.3 stable strict binding across re-import', () => {
  test('connect+accept v3, disconnect, re-import identical JSON offline stays strict', () => {
    const accepted = v3()
    // Connected observation / import-while-connected binds strict.
    const strict = bindStrictOnImport({
      strict: null,
      connected: true,
      project: 'Demo',
      result: accepted,
    })
    expect(strict?.executionId).toBe(stableExecutionId(accepted))
    // Disconnect: still strict for the accepted result.
    expect(
      evidenceGateRequired({
        connected: false, strict, project: 'Demo', result: accepted,
      }),
    ).toBe(true)
    // Re-import the identical JSON offline: only importedAt changes,
    // so resultId changes — the strict gate must NOT relax.
    const reimported = v3({ importedAt: '2026-12-29T01:00:00.000Z' })
    expect(resultId(reimported)).not.toBe(resultId(accepted))
    expect(stableExecutionId(reimported)).toBe(stableExecutionId(accepted))
    expect(strictRequired(strict, 'Demo', reimported)).toBe(true)
    expect(
      evidenceGateRequired({
        connected: false, strict, project: 'Demo', result: reimported,
      }),
    ).toBe(true)
    // Readiness stays blocked on Agent reported while strict.
    expect(
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: [true, true, true, true, true],
        evidence: {
          repoMatchRequired: evidenceGateRequired({
            connected: false, strict, project: 'Demo', result: reimported,
          }),
          label: 'Agent reported',
        },
      }).ready,
    ).toBe(false)
  })

  test('edited-result variant cannot relax strict by editing claimed fields', () => {
    const strict = strictRecordFor('Demo', v3())
    const edited = v3({
      importedAt: '2026-12-29T02:00:00.000Z',
      status: 'completed',
      summary: 'edited to look better',
      agent: { name: 'Someone Else' },
      commit: { sha: 'c'.repeat(40), branch: 'main' },
      changedFiles: [],
      verification: [{ command: 'bun test', status: 'passed' }],
      run: {
        runId: 'run-aaaaaaaa',
        specDigest: DIGEST,
        handoffDigest: DIGEST2,
        baseCommit: null,
        headCommit: 'c'.repeat(40),
      },
    })
    expect(strictRequired(strict, 'Demo', edited)).toBe(true)
  })

  test('a genuinely different run is not bound; explicit manual relaxes', () => {
    const strict = strictRecordFor('Demo', v3())
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb',
        specDigest: DIGEST,
        handoffDigest: DIGEST2,
        baseCommit: HEAD,
        headCommit: HEAD,
      },
    })
    expect(strictRequired(strict, 'Demo', runB)).toBe(false)
    expect(strictRequired(null, 'Demo', v3())).toBe(false)
    expect(strictRequired(strict, 'Other', v3())).toBe(false)
  })

  test('legacy strict record (no executionId) fails closed for v3 re-import', () => {
    // Written before executionId existed: resultId embeds importedAt,
    // so a re-import cannot be proven a different execution.
    const legacy = { project: 'Demo', resultId: resultId(v3()) }
    const reimported = v3({ importedAt: '2026-12-29T03:00:00.000Z' })
    expect(strictRequired(legacy, 'Demo', reimported)).toBe(true)
    // Legacy v1 binding is unchanged: a different v1 import is a
    // different claim and is not bound by the old record.
    const v1 = v3({ schemaVersion: 1 }) as ImportedResult
    const legacyV1 = { project: 'Demo', resultId: resultId(v1) }
    expect(strictRequired(legacyV1, 'Demo', v1)).toBe(true)
    expect(
      strictRequired(
        legacyV1, 'Demo',
        v3({ schemaVersion: 1, importedAt: '2026-12-29T04:00:00.000Z' }),
      ),
    ).toBe(false)
  })

  test('strict entered before any result binds the arriving v3 result', () => {
    const strict = strictRecordFor('Demo', null)
    expect(strictRequired(strict, 'Demo', v3())).toBe(true)
    expect(strictRequired(strict, 'Demo', null)).toBe(true)
  })

  test('snapshot validation accepts executionId, rejects malformed', () => {
    expect(
      isValidStoredEntry('evidence-strict', strictRecordFor('Demo', v3())),
    ).toBe(true)
    expect(
      isValidStoredEntry('evidence-strict', {
        project: 'Demo', resultId: 'run-x', executionId: 'exec-zzzz',
      }),
    ).toBe(false)
    expect(
      isValidStoredEntry('evidence-strict', { project: 'Demo', resultId: null }),
    ).toBe(true)
  })
})

describe('repository-bound local verification', () => {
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
    startedAt: '2026-12-29T00:00:00.000Z',
    finishedAt: '2026-12-29T00:00:01.000Z',
    repoId: 'e'.repeat(16),
    branch: 'main',
    head: HEAD,
    runId: 'run-aaaaaaaa',
    ctxId: 'ctx-12345678',
    specDigest: DIGEST,
    handoffDigest: DIGEST2,
    output: 'ok',
  }
  const activeRun = {
    ctxId: 'ctx-12345678',
    runId: 'run-aaaaaaaa',
    specDigest: DIGEST,
    handoffDigest: DIGEST2,
    baseCommit: 'b'.repeat(40),
    repositoryId: 'e'.repeat(16),
  }
  const repo = {
    repoId: 'e'.repeat(16), head: HEAD, dirty: false,
  } as RepoState

  test('same checkout qualifies; wrong checkout at same commit does not', () => {
    expect(
      locallyVerified({ record, repo, result: v3(), activeRun }).verified,
    ).toBe(true)
    // Wrong checkout: identical HEAD/digests/run, different repoId —
    // both as the live repo and as the record's repo.
    const wrongRepo = { ...repo, repoId: 'f'.repeat(16) }
    const wrongRecord = { ...record, repoId: 'f'.repeat(16) }
    const live = locallyVerified({
      record: wrongRecord, repo: wrongRepo, result: v3(), activeRun,
    })
    expect(live.verified).toBe(false)
    expect(live.reason).toContain('wrong checkout')
    // Record earned in the right repo, then live repo switched.
    expect(
      locallyVerified({ record, repo: wrongRepo, result: v3(), activeRun })
        .verified,
    ).toBe(false)
  })

  test('export without recorded repository identity cannot qualify', () => {
    const noIdentity = { ...activeRun, repositoryId: null }
    const verdict = locallyVerified({
      record, repo, result: v3(), activeRun: noIdentity,
    })
    expect(verdict.verified).toBe(false)
    expect(verdict.reason).toContain('no repository identity')
  })

  test('pre-run block names wrong checkout / missing identity, else null', () => {
    expect(verificationRepoBlock({ repo, activeRun })).toBeNull()
    expect(
      verificationRepoBlock({
        repo: { ...repo, repoId: 'f'.repeat(16) }, activeRun,
      }),
    ).toContain('wrong checkout')
    expect(
      verificationRepoBlock({
        repo, activeRun: { ...activeRun, repositoryId: null },
      }),
    ).toContain('no repository identity')
    expect(verificationRepoBlock({ repo: null, activeRun })).toBeNull()
    expect(verificationRepoBlock({ repo, activeRun: null })).toBeNull()
  })
})

describe('environment-scoped preflight', () => {
  test('Staging attestations do not leak into Production; switch back restores Staging only', () => {
    let byEnv = withPreflightChecksForEnv({}, 'Staging', [
      true, true, true, true, true,
    ])
    // Production sees none of Staging's manual attestations.
    expect(preflightChecksForEnv(byEnv, 'Production')).toEqual([
      false, false, false, false, false,
    ])
    expect(
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: preflightChecksForEnv(byEnv, 'Production'),
      }).ready,
    ).toBe(false)
    expect(
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: preflightChecksForEnv(byEnv, 'Staging'),
      }).ready,
    ).toBe(true)
    // Attesting Production does not disturb Staging, and vice versa.
    byEnv = withPreflightChecksForEnv(byEnv, 'Production', [
      false, false, true, false, false,
    ])
    expect(preflightChecksForEnv(byEnv, 'Staging')).toEqual([
      true, true, true, true, true,
    ])
    expect(preflightChecksForEnv(byEnv, 'Production')).toEqual([
      false, false, true, false, false,
    ])
  })

  test('legacy unscoped array is attributed to no environment', () => {
    const byEnv = normalizePreflightByEnv([true, true, true, true, true])
    expect(preflightChecksForEnv(byEnv, 'Production')).toEqual([
      false, false, false, false, false,
    ])
    expect(preflightChecksForEnv(byEnv, 'Staging')).toEqual([
      false, false, false, false, false,
    ])
    expect(normalizePreflightByEnv(null)).toEqual({})
    expect(normalizePreflightByEnv('junk')).toEqual({})
    // Malformed per-env entries normalize to not-done, never true.
    expect(
      preflightChecksForEnv(
        normalizePreflightByEnv({ Production: [true], Staging: 'yes' }),
        'Staging',
      ),
    ).toEqual([false, false, false, false, false])
  })

  test('snapshot validation accepts scoped record and legacy array only', () => {
    expect(
      isValidStoredEntry('preflight', { Staging: [true, true, true, true, true] }),
    ).toBe(true)
    expect(isValidStoredEntry('preflight', [false, false, true, true, true])).toBe(true)
    expect(isValidStoredEntry('preflight', { Staging: 'yes' })).toBe(false)
    expect(isValidStoredEntry('preflight', { '': [true] })).toBe(false)
  })
})

describe('stale Development/Testing checkmarks', () => {
  test('export run B (readiness blocked) hides persisted approvals', () => {
    // Approved Development+Testing for run A; run B exported, no
    // result yet: build/tests derive false and both checkmarks hide
    // even though approved still lists 3 and 4.
    const done = completedStages({
      approved: [0, 1, 2, 3, 4],
      buildDone: false,
      testsDone: false,
      releaseCurrent: false,
      staleStages: [],
    })
    expect(done.has(3)).toBe(false)
    expect(done.has(4)).toBe(false)
    expect([...done].sort()).toEqual([0, 1, 2])
  })

  test('partial currency shows only the stage current evidence earns', () => {
    const done = completedStages({
      approved: [0, 1, 2, 3, 4],
      buildDone: true,
      testsDone: false,
      releaseCurrent: false,
      staleStages: [],
    })
    expect(done.has(3)).toBe(true)
    expect(done.has(4)).toBe(false)
  })
})

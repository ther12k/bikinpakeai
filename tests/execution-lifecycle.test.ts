// Astra re-review slice 2 (execution lifecycle + approval currency)
// adversarial regressions: P1.3 stable strict binding, repository-bound
// local verification, environment-scoped preflight, stale
// Development/Testing checkmarks. Invariant: zero false-ready when an
// execution is re-imported, edited, verified in the wrong checkout,
// attested for another environment, or superseded by a new export.
import { describe, expect, test } from 'bun:test'
import {
  bindStrictOnExport,
  bindStrictOnContextChange,
  evidenceGateRequired,
  nextStrictRecord,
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
import { stripManualAttestations } from '../src/project-store'
import { copyAgentPrompt } from '../src/clipboard'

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
    const strict = bindStrictOnContextChange({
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

  test('different claim without export anchor stays strict; operator-exported new run permitted (Dot P1)', () => {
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
    // No locally recorded export: a different claimed identity is not
    // independently an operator run — strict must not relax.
    expect(strictRequired(strict, 'Demo', runB)).toBe(true)
    expect(strictRequired(strict, 'Demo', runB, null)).toBe(true)
    // Export record for a different run than the claim: still strict.
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    expect(strictRequired(strict, 'Demo', runB, exportA)).toBe(true)
    // Ordinary new operator-exported run B, answered exactly: permitted.
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(false)
    // Anchored runId but edited digests: not the exported run, strict.
    const editedB = v3({
      run: {
        runId: 'run-bbbbbbbb',
        specDigest: DIGEST2,
        handoffDigest: DIGEST2,
        baseCommit: HEAD,
        headCommit: HEAD,
      },
    })
    expect(strictRequired(strict, 'Demo', editedB, exportB)).toBe(true)
    // Legacy v1 claim replacing a strict v3 execution: unanchored, strict.
    expect(
      strictRequired(strict, 'Demo', v3({ schemaVersion: 1 }), exportB),
    ).toBe(true)
    expect(strictRequired(null, 'Demo', v3())).toBe(false)
    expect(strictRequired(strict, 'Other', v3())).toBe(false)
  })

  test('legacy strict record (no executionId) fails closed for v3 re-import', () => {
    // Written before executionId existed: resultId embeds importedAt,
    // so a re-import cannot be proven a different execution.
    const legacy = { project: 'Demo', resultId: resultId(v3()) }
    const reimported = v3({ importedAt: '2026-12-29T03:00:00.000Z' })
    expect(strictRequired(legacy, 'Demo', reimported)).toBe(true)
    // A different v1 import is an unanchored claim replacement: it
    // cannot relax strict either (Dot P1); explicit manual is the exit.
    const v1 = v3({ schemaVersion: 1 }) as ImportedResult
    const legacyV1 = { project: 'Demo', resultId: resultId(v1) }
    expect(strictRequired(legacyV1, 'Demo', v1)).toBe(true)
    expect(
      strictRequired(
        legacyV1, 'Demo',
        v3({ schemaVersion: 1, importedAt: '2026-12-29T04:00:00.000Z' }),
      ),
    ).toBe(true)
  })

  test('legacy import while connected cannot overwrite strict v3 binding (Astra P1)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    let strict = strictRecordFor('Demo', v3())
    const legacy = v3({ schemaVersion: 1 })
    // Connected observation + import path both preserve the binding.
    strict = nextStrictRecord({
      strict, project: 'Demo', result: legacy, activeRun: exportA,
    })
    strict = bindStrictOnContextChange({
      strict, connected: true, project: 'Demo', result: legacy,
      activeRun: exportA,
    })
    expect(strict?.executionId).toBe(stableExecutionId(v3()))
    // Disconnect, re-import identical v3 A: still strict, even though
    // A answers the export — it is the bound execution, not a new run.
    const reimported = v3({ importedAt: '2026-12-29T05:00:00.000Z' })
    expect(strictRequired(strict, 'Demo', reimported, exportA)).toBe(true)
    // Operator-exported new run B while connected replaces the binding.
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    const rebound = nextStrictRecord({
      strict, project: 'Demo', result: runB, activeRun: exportB,
    })
    expect(rebound?.executionId).toBe(stableExecutionId(runB))
  })

  test('edited handoffDigest with no export record stays strict (Astra P1)', () => {
    const strict = strictRecordFor('Demo', v3())
    const edited = v3({
      importedAt: '2026-12-29T06:00:00.000Z',
      run: {
        runId: 'run-aaaaaaaa', specDigest: DIGEST,
        handoffDigest: `sha256:${'9'.repeat(64)}`,
        baseCommit: 'b'.repeat(40), headCommit: HEAD,
      },
    })
    expect(stableExecutionId(edited)).not.toBe(stableExecutionId(v3()))
    expect(strictRequired(strict, 'Demo', edited)).toBe(true)
    expect(strictRequired(strict, 'Demo', edited, null)).toBe(true)
  })

  test('strict entered before any result binds the arriving v3 result', () => {
    const strict = strictRecordFor('Demo', null)
    expect(strictRequired(strict, 'Demo', v3())).toBe(true)
    expect(strictRequired(strict, 'Demo', null)).toBe(true)
  })

  test('strict latched when result/export reset; manual return is the exit (Dot round2 P1)', () => {
    const strict = strictRecordFor('Demo', v3())
    // Plan change clears accepted result + local export, strict record
    // preserved, disconnected: still strict, manual readiness blocked.
    expect(strictRequired(strict, 'Demo', null, null)).toBe(true)
    const manualReady = (repoMatchRequired: boolean) =>
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: [true, true, true, true, true],
        evidence: { repoMatchRequired, label: 'Agent reported' },
      }).ready
    expect(manualReady(strictRequired(strict, 'Demo', null, null))).toBe(false)
    // Positive control: explicit return to manual (strict cleared).
    expect(manualReady(strictRequired(null, 'Demo', null, null))).toBe(true)
    // Operator exports a new run for the new plan and its result
    // answers that export: authorized transition, strict relaxes.
    const runB = v3({
      ctxId: 'ctx-87654321',
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = {
      ctxId: 'ctx-87654321', runId: 'run-bbbbbbbb',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: HEAD, repositoryId: null,
    }
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(false)
  })

  test('expired legacy import cannot consume pre-result binding (Astra round2 P1)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    // Connect before any result, export run A, import legacy v1 while
    // connected (expired history), disconnect, import valid v3 A.
    let strict = strictRecordFor('Demo', null)
    const legacy = v3({ schemaVersion: 1 })
    strict = nextStrictRecord({
      strict, project: 'Demo', result: legacy, activeRun: exportA,
    })
    strict = bindStrictOnContextChange({
      strict, connected: true, project: 'Demo', result: legacy,
      activeRun: exportA,
    })
    expect(strict?.resultId).toBeNull()
    expect(strictRequired(strict, 'Demo', v3(), exportA)).toBe(true)
    // Incoming result answering the active export binds its execution.
    const bound = nextStrictRecord({
      strict, project: 'Demo', result: v3(), activeRun: exportA,
    })
    expect(bound?.executionId).toBe(stableExecutionId(v3()))
  })

  test('expired history never becomes binding: first connection + spec drift (Astra round3 P1)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    const legacy = v3({ schemaVersion: 1 })
    // Variant A: export A offline, import legacy (expired), connect
    // first time, disconnect, import valid v3 A — strict, not manual.
    let strict = nextStrictRecord({
      strict: null, project: 'Demo', result: legacy,
      activeRun: exportA, outstandingRun: exportA,
    })
    expect(strict?.resultId).toBeNull()
    expect(strictRequired(strict, 'Demo', v3(), exportA)).toBe(true)
    // Variant B: pending wildcard, temporary spec drift (activeRun
    // null, export still outstanding), legacy import/observation must
    // not consume the wildcard; spec restored, v3 A stays strict.
    strict = strictRecordFor('Demo', null)
    strict = nextStrictRecord({
      strict, project: 'Demo', result: legacy,
      activeRun: null, outstandingRun: exportA,
    })
    strict = bindStrictOnContextChange({
      strict, connected: true, project: 'Demo', result: legacy,
      activeRun: null, outstandingRun: exportA,
    })
    expect(strict?.resultId).toBeNull()
    expect(strictRequired(strict, 'Demo', v3(), exportA)).toBe(true)
    // Positive controls: result answering the outstanding export binds
    // its execution on first connection; no outstanding export binds
    // the current claim as before.
    expect(
      nextStrictRecord({
        strict: null, project: 'Demo', result: v3(),
        activeRun: exportA, outstandingRun: exportA,
      })?.executionId,
    ).toBe(stableExecutionId(v3()))
    expect(
      nextStrictRecord({
        strict: null, project: 'Demo', result: legacy,
        activeRun: null, outstandingRun: null,
      })?.resultId,
    ).toBe(resultId(legacy))
  })

  test('reconnect with superseded binding anchors to outstanding export (Astra round4 P1)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    // Connect+accept A (binding A), disconnect, export B offline,
    // reconnect with A attached + B outstanding, disconnect, import B.
    let strict = strictRecordFor('Demo', v3())
    strict = nextStrictRecord({
      strict, project: 'Demo', result: v3(),
      activeRun: exportB, outstandingRun: exportB,
    })
    expect(strict?.resultId).toBeNull()
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    // Positive control: genuinely new export after final disconnect,
    // no reconnect in between — anchored transition permitted.
    const boundA = strictRecordFor('Demo', v3())
    expect(strictRequired(boundA, 'Demo', runB, exportB)).toBe(false)
    // Bound A with A still outstanding + legacy history: binding A is
    // preserved (not reset), so the later offline B export control
    // above remains available.
    const preserved = nextStrictRecord({
      strict: boundA, project: 'Demo', result: v3({ schemaVersion: 1 }),
      activeRun: exportA, outstandingRun: exportA,
    })
    expect(preserved?.executionId).toBe(stableExecutionId(v3()))
  })

  test('pending binding anchored to outstanding export permits later new offline export (Astra round5 P2)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    // Accept A connected, disconnect, export B offline, reconnect with
    // A attached (pending anchored to B), disconnect, import B offline:
    // B stays strict. Then genuinely new C exported+imported offline:
    // anchored transition permitted, not blocked indefinitely.
    let strict = strictRecordFor('Demo', v3())
    strict = nextStrictRecord({
      strict, project: 'Demo', result: v3(),
      activeRun: exportB, outstandingRun: exportB,
    })
    expect(strict?.resultId).toBeNull()
    expect(strict?.executionId).toBe(stableExecutionId(runB))
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    const runC = v3({
      run: {
        runId: 'run-cccccccc', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportC = { ...exportA, runId: 'run-cccccccc', baseCommit: HEAD }
    expect(strictRequired(strict, 'Demo', runC, exportC)).toBe(false)
    // Unanchored claim under pending-B binding stays strict.
    expect(strictRequired(strict, 'Demo', runC, exportB)).toBe(true)
  })

  test('first connection, outstanding export, no result: pending anchored not wildcard (Dot round6 P2)', () => {
    const exportB = {
      ctxId: 'ctx-12345678', runId: 'run-bbbbbbbb',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: HEAD, repositoryId: null,
    }
    const strict = nextStrictRecord({
      strict: null, project: 'Demo', result: null,
      activeRun: exportB, outstandingRun: exportB,
    })
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    expect(strict?.executionId).toBe(stableExecutionId(runB))
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    // Later genuinely new offline export C: anchored transition works.
    const runC = v3({
      run: {
        runId: 'run-cccccccc', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportC = { ...exportB, runId: 'run-cccccccc' }
    expect(strictRequired(strict, 'Demo', runC, exportC)).toBe(false)
  })

  test('connected export binds strict immediately, before any poll (Astra final P1)', () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    // Accept A connected, download B while connected, disconnect
    // before next poll, import B offline: strict, not authorized.
    let strict = bindStrictOnExport({
      strict: strictRecordFor('Demo', v3()), connected: true,
      project: 'Demo', result: v3(), run: exportB,
    })
    expect(strict?.executionId).toBe(stableExecutionId(runB))
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    // Pending A (no accepted result), export B connected: same.
    strict = bindStrictOnExport({
      strict: strictRecordFor('Demo', null), connected: true,
      project: 'Demo', result: null, run: exportB,
    })
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    // Inverse: connect with no export (wildcard), export A connected,
    // disconnect before observation: pending A anchored, later
    // authorized offline B transition permitted.
    strict = bindStrictOnExport({
      strict: strictRecordFor('Demo', null), connected: true,
      project: 'Demo', result: null, run: exportA,
    })
    expect(strict?.executionId).toBe(stableExecutionId(v3()))
    expect(strictRequired(strict, 'Demo', v3(), exportA)).toBe(true)
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(false)
    // Offline export is a no-op (positive control preserved).
    const boundA = strictRecordFor('Demo', v3())
    expect(
      bindStrictOnExport({
        strict: boundA, connected: false, project: 'Demo',
        result: v3(), run: exportB,
      }),
    ).toBe(boundA)
    expect(strictRequired(boundA, 'Demo', runB, exportB)).toBe(false)
  })

  test('delayed connected write retains strict provenance without replacing the newer strict anchor', () => {
    const lateResult = v3()
    const lateExport = {
      ctxId: lateResult.ctxId, runId: 'run-aaaaaaaa', specDigest: DIGEST,
      handoffDigest: DIGEST2, baseCommit: 'b'.repeat(40),
    }
    const newerResult = v3({ ctxId: 'ctx-newer' })
    const newerStrict = strictRecordFor('Demo', newerResult)
    const strict = bindStrictOnExport({
      strict: newerStrict, connected: true, project: 'Demo',
      result: newerResult, run: lateExport, historical: true,
    })
    expect(strict?.executionId).toBe(stableExecutionId(newerResult))
    expect(strictRequired(strict, 'Demo', lateResult, lateExport)).toBe(true)
  })

  test('deferred clipboard copy: disconnect during await keeps connected-origin strict (Dot round7 P1)', async () => {
    const exportA = {
      ctxId: 'ctx-12345678', runId: 'run-aaaaaaaa',
      specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: 'b'.repeat(40), repositoryId: null,
    }
    const runB = v3({
      run: {
        runId: 'run-bbbbbbbb', specDigest: DIGEST,
        handoffDigest: DIGEST2, baseCommit: HEAD, headCommit: HEAD,
      },
    })
    const exportB = { ...exportA, runId: 'run-bbbbbbbb', baseCommit: HEAD }
    // Connected at dispatch; clipboard write deferred; disconnect
    // happens before completion; completion records the export with
    // the captured connected-at-dispatch context.
    let connected = true
    let strict = strictRecordFor('Demo', v3())
    let releaseClipboard!: () => void
    const clipboardGate = new Promise<void>((resolve) => {
      releaseClipboard = resolve
    })
    const connectedAtDispatch = connected
    const copy = copyAgentPrompt({
      text: '# Handoff B',
      ctxId: exportB.ctxId,
      run: exportB,
      clipboard: { writeText: () => clipboardGate },
      onExportHandoff: (_ctxId, run) => {
        if (run)
          strict = bindStrictOnExport({
            strict,
            // Session is gone at completion; dispatch context governs.
            connected: connected || connectedAtDispatch,
            project: 'Demo',
            result: v3(),
            run,
          })
      },
    })
    connected = false // disconnect during the await
    releaseClipboard()
    expect(await copy).toBe(true)
    expect(strict?.executionId).toBe(stableExecutionId(runB))
    expect(strictRequired(strict, 'Demo', runB, exportB)).toBe(true)
    // Genuine offline copy positive control: no dispatch connection,
    // binding untouched, anchored transition permitted.
    const boundA = strictRecordFor('Demo', v3())
    let offlineStrict = boundA
    await copyAgentPrompt({
      text: '# Handoff B',
      ctxId: exportB.ctxId,
      run: exportB,
      clipboard: { writeText: async () => {} },
      onExportHandoff: (_ctxId, run) => {
        if (run)
          offlineStrict = bindStrictOnExport({
            strict: offlineStrict, connected: false,
            project: 'Demo', result: v3(), run,
          })
      },
    })
    expect(offlineStrict).toBe(boundA)
    expect(strictRequired(offlineStrict, 'Demo', runB, exportB)).toBe(false)
  })

  test('connected bindings survive spec changes and restore without blocking a fresh offline run', () => {
    const resultA = v3()
    const exportA = {
      ctxId: resultA.ctxId, runId: 'run-aaaaaaaa', specDigest: DIGEST,
      handoffDigest: DIGEST2, baseCommit: 'b'.repeat(40),
    }
    const exportB = {
      ...exportA, ctxId: 'ctx-87654321', specDigest: DIGEST2,
      runId: 'run-bbbbbbbb', handoffDigest: DIGEST,
    }
    const resultFor = ({ ctxId, ...binding }: typeof exportA) =>
      v3({ ctxId, run: { ...binding, headCommit: HEAD } })
    const resultB = resultFor(exportB)
    let strict = bindStrictOnExport({
      strict: strictRecordFor('Demo', resultA), connected: true,
      project: 'Demo', result: resultA, run: exportB,
    })
    expect(strictRequired(strict, 'Demo', resultA, exportA)).toBe(true)
    strict = bindStrictOnContextChange({
      strict, connected: true, project: 'Demo', result: resultB, activeRun: exportB,
    })
    const restored = JSON.parse(JSON.stringify(strict)) as typeof strict
    expect(isValidStoredEntry('evidence-strict', restored)).toBe(true)
    expect(strictRequired(restored, 'Demo', resultA, exportA)).toBe(true)
    expect(strictRequired(restored, 'Demo', resultB, exportB)).toBe(true)
    const exportC = { ...exportA, runId: 'run-cccccccc' }
    expect(strictRequired(restored, 'Demo', resultFor(exportC), exportC)).toBe(false)
    expect(strictRequired(null, 'Demo', resultA, exportA)).toBe(false)
  })

  test('a pending spec switch binds immediately without blocking a later offline export', () => {
    const resultX = v3()
    const exportX = {
      ctxId: resultX.ctxId, runId: 'run-aaaaaaaa', specDigest: DIGEST,
      handoffDigest: DIGEST2, baseCommit: 'b'.repeat(40),
    }
    const exportY = {
      ...exportX, ctxId: 'ctx-87654321', runId: 'run-bbbbbbbb', specDigest: DIGEST2,
    }
    const strictY = nextStrictRecord({
      strict: null, project: 'Demo', result: null, activeRun: exportY,
    })
    const strictX = bindStrictOnContextChange({
      strict: strictY, connected: true, project: 'Demo', result: null,
      activeRun: exportX, outstandingRun: exportY,
    })
    expect(strictX?.executionId).toBe(stableExecutionId(resultX))
    expect(strictX?.resultId).toBeNull()
    expect(strictRequired(strictX, 'Demo', resultX, exportX)).toBe(true)
    const exportZ = { ...exportX, runId: 'run-cccccccc' }
    const { ctxId, ...bindingZ } = exportZ
    const resultZ = v3({ ctxId, run: { ...bindingZ, headCommit: HEAD } })
    const offline = bindStrictOnContextChange({
      strict: strictX, connected: false, project: 'Demo', result: null, activeRun: exportZ,
    })
    expect(offline).toBe(strictX)
    expect(strictRequired(offline, 'Demo', resultZ, exportZ)).toBe(false)
  })

  test('snapshot validation accepts strict execution IDs, rejects malformed', () => {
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
    for (const priorExecutionIds of ['exec-12345678', ['exec-zzzz'], [null]]) {
      expect(isValidStoredEntry('evidence-strict', {
        project: 'Demo', resultId: null, executionId: 'exec-12345678', priorExecutionIds,
      })).toBe(false)
    }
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

  test('no seeded attestations: empty record reads unset in both environments (Dot P2)', () => {
    for (const env of ['Production', 'Staging'])
      expect(preflightChecksForEnv({}, env)).toEqual([
        false, false, false, false, false,
      ])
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

describe('shareable snapshot preflight strip (Astra P2)', () => {
  test('shareable strip resets preflight attestations, keeps other state', () => {
    const stripped = stripManualAttestations({
      preflight: { Production: [true, true, true, true, true] },
      'manual-check-attestations': { ctxId: 'ctx-x', checks: {} },
      environment: 'Production',
    })
    expect(stripped.preflight).toEqual({})
    expect(stripped['manual-check-attestations']).toBeUndefined()
    expect(stripped.environment).toBe('Production')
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

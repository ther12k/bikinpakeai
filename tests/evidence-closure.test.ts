// PR #17 — evidence regression closure (Astra S1b/S3b). These are
// permanent deterministic fixtures, not a one-off dogfood document:
// - S1b: non-empty reported-vs-observed diff match, deliberate
//   mismatch blocked, subsequent repository drift downgrades evidence.
// - S3b: failed result is the ONLY Deploy blocker with every other
//   preflight item complete (incl. Design), corrected result clears
//   it, and a late/stale success cannot override a newer failure.
// - Additional CLI agent family identity (Codex/OpenCode; Pi and
//   Muse were exercised in M2), manual workflow, and a
//   replay/schema-drift guard over the committed example artifacts.
import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createPin,
  evidenceLabel,
  expectedBindingFromRecord,
  matchResultToRepo,
  reconcilePin,
  sameRepoObservation,
  verifyReportedPaths,
  type DiffSummary,
  type RepoState,
} from '../src/bridge-evidence'
import {
  buildHandoff,
  exportedRunRecordOf,
  handoffContentDigest,
  handoffSpecDigest,
  validateHandoff,
  validateResult,
  SUPPORTED_AGENTS,
  type HandoffInput,
  type HandoffV3,
} from '../src/handoff-contract'
import {
  applyResultImport,
  buildTestsDone,
  realTestsPassed,
  type ImportedResult,
} from '../src/result-import'
import { deployReadiness } from '../src/stage-readiness'
import { readCommitDiff } from '../bridge/bridge'

const BASE = 'b'.repeat(40)
const HEAD = 'a'.repeat(40)
const RUN_A = 'run-11111111-2222-4333-8444-555555555555'
const RUN_B = 'run-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const RUN_C = 'run-12345678-1234-4234-8234-1234567890ab'

const input: HandoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic',
  agent: 'Codex',
  branch: 'main',
  stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'], requirements: [], flows: [], scope: [] },
  boardTasks: [
    {
      id: 'task-1', number: 1, title: 'Build booking flow',
      description: 'Service, schedule, details, confirm.', status: 'todo',
      priority: 'High', area: 'Development', assignee: 'agent',
      checklist: [{ id: 'a', text: 'Booking form validates input', done: false }],
    },
  ],
  implementationTasks: [
    { name: 'Set up project and dependencies', done: true },
    { name: 'Build the public clinic screens', done: false },
  ],
  screens: [{ id: 'home', name: 'Landing / Home', kind: 'home' }],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' },
  exportedAt: new Date('2026-12-15T00:00:00.000Z'),
  runId: RUN_A,
  baseCommit: BASE,
  repositoryId: 'repo-1',
}

const resultFor = (handoff: HandoffV3, over: Record<string, unknown> = {}) => ({
  kind: 'bikinpakeai-result',
  schemaVersion: 3,
  ctxId: handoff.ctxId,
  run: {
    runId: handoff.run.runId,
    specDigest: handoff.run.specDigest,
    handoffDigest: handoff.run.handoffDigest,
    baseCommit: handoff.run.baseCommit,
    headCommit: HEAD,
  },
  project: { name: 'Klinik Gigi' },
  agent: { name: 'Codex' },
  status: 'completed',
  summary: 'Done.',
  tasks: [{ id: 'task-1', status: 'done' }, { id: 'impl-02', status: 'done' }],
  changedFiles: [
    { path: 'src/a.ts', change: 'modified' },
    { path: 'src/b.ts', change: 'added' },
  ],
  commit: { sha: HEAD, branch: 'main' },
  verification: [
    { command: 'bun run build', status: 'passed' },
    { command: 'bunx tsc --noEmit', status: 'passed' },
    { command: 'bun test', status: 'passed' },
    { command: 'bun run e2e', status: 'passed' },
  ],
  artifacts: [],
  notes: [],
  ...over,
})

const importFor = (handoff: HandoffV3, over: Record<string, unknown> = {}) =>
  applyResultImport({
    text: JSON.stringify(resultFor(handoff, over)),
    expectedCtxId: handoff.ctxId,
    expectedSpecDigest: handoff.run.specDigest,
    expectedRunId: handoff.run.runId,
    expectedHandoffDigest: handoff.run.handoffDigest,
    expectedBaseCommit: handoff.run.baseCommit,
    projectName: 'Klinik Gigi',
    boardTaskIds: ['task-1'],
    implementation: [true, true],
    importedAt: new Date('2026-12-15T01:00:00.000Z'),
  })

const repo = (over: Partial<RepoState> = {}): RepoState => ({
  repoName: 'demo',
  repoId: 'repo-1',
  branch: 'main',
  head: HEAD,
  dirty: false,
  changedFiles: [],
  observedAt: '2026-12-15T01:00:00.000Z',
  ...over,
})

const diffOf = (paths: string[], over: Partial<DiffSummary> = {}): DiffSummary => ({
  files: paths.map((path) => ({ path, additions: 3, deletions: 1, binary: false })),
  paths: [...paths],
  totalFiles: paths.length,
  additions: paths.length * 3,
  deletions: paths.length,
  truncated: false,
  commit: HEAD,
  baseCommit: BASE,
  baseKind: 'range',
  ...over,
})

const handoffA = buildHandoff(input)
const recordA = exportedRunRecordOf(handoffA)
const appliedA = importFor(handoffA)
if (!appliedA.ok) throw new Error('fixture import A failed')
const resultA: ImportedResult = appliedA.value.result
const observed = diffOf(['src/a.ts', 'src/b.ts'])

describe('S1b non-empty diff evidence', () => {
  test('non-empty reported files matching observed run diff earn full Repo matched', () => {
    const match = matchResultToRepo(
      resultA, repo(), expectedBindingFromRecord(recordA), observed,
    )
    expect(match).toMatchObject({ matched: true, binding: 'full', bindingNotes: [] })
    const pin = createPin(
      'Klinik Gigi', resultA, repo(), expectedBindingFromRecord(recordA), observed,
    )
    expect(pin.binding).toBe('full')
    expect(
      evidenceLabel({ result: resultA, repo: repo(), pin, activeRun: recordA }),
    ).toMatchObject({ label: 'Repo matched', binding: 'full', stale: false })
  })

  test('deliberate mismatch is blocked: invented, missing, and empty reports', () => {
    const expected = expectedBindingFromRecord(recordA)
    // Invented extra file the run never touched.
    const invented = {
      ...resultA,
      changedFiles: [...resultA.changedFiles, { path: 'src/evil.ts', change: 'added' as const }],
    }
    const m1 = matchResultToRepo(invented, repo(), expected, observed)
    expect(m1.matched).toBe(false)
    expect(m1.reasons.join(' ')).toContain('only reported: src/evil.ts')
    // Omits a file the run actually changed.
    const omitted = { ...resultA, changedFiles: [resultA.changedFiles[0]] }
    const m2 = matchResultToRepo(omitted, repo(), expected, observed)
    expect(m2.matched).toBe(false)
    expect(m2.reasons.join(' ')).toContain('only observed: src/b.ts')
    // Empty report against a non-empty diff (the M2 S1 weakness).
    const empty = { ...resultA, changedFiles: [] }
    expect(matchResultToRepo(empty, repo(), expected, observed).matched).toBe(false)
    // Correct report against an empty observed diff.
    expect(matchResultToRepo(resultA, repo(), expected, diffOf([])).matched).toBe(false)
  })

  test('unavailable observed diff fails closed; unchecked diff is partial, never full', () => {
    const expected = expectedBindingFromRecord(recordA)
    const unavailable = matchResultToRepo(resultA, repo(), expected, null)
    expect(unavailable.matched).toBe(false)
    expect(unavailable.reasons.join(' ')).toContain('cannot be verified')
    const unchecked = matchResultToRepo(resultA, repo(), expected)
    expect(unchecked).toMatchObject({ matched: true, binding: 'partial' })
    expect(unchecked.bindingNotes.join(' ')).toContain('unverified')
    // A pin earned without the diff stays partial even with a full
    // export record — the record cannot upgrade it after the fact.
    const pin = createPin('Klinik Gigi', resultA, repo(), expected)
    expect(pin.binding).toBe('partial')
    expect(
      evidenceLabel({ result: resultA, repo: repo(), pin, activeRun: recordA }),
    ).toMatchObject({ label: 'Repo matched', binding: 'partial' })
  })

  test('truncated diff: visible subset compared, count-only earns no pin, complete path set verifies exactly', () => {
    const expected = expectedBindingFromRecord(recordA)
    // Display truncated, no complete path set: visible subset + count
    // agree -> partial match, count-only, and NO pin is earned.
    const countOnly = diffOf(['src/a.ts'], {
      totalFiles: 2, truncated: true, paths: undefined,
    })
    const byCount = matchResultToRepo(resultA, repo(), expected, countOnly)
    expect(byCount).toMatchObject({
      matched: true, binding: 'partial', pathVerification: 'count-only',
    })
    expect(byCount.bindingNotes.join(' ')).toContain('count only')
    expect(reconcilePin({
      pin: null, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: countOnly,
    })).toBeNull()
    expect(createPin('Klinik Gigi', resultA, repo(), expected, countOnly))
      .toMatchObject({ binding: 'partial', pathVerification: 'count-only' })
    // Same count, visible path mismatch: blocked (Dot PR #17 P2
    // regression — count equality must not hide a wrong visible set).
    const sameCountWrongVisible = diffOf(['src/evil.ts'], {
      totalFiles: 2, truncated: true, paths: undefined,
    })
    const blocked = matchResultToRepo(
      resultA, repo(), expected, sameCountWrongVisible,
    )
    expect(blocked.matched).toBe(false)
    expect(blocked.pathVerification).toBe('mismatch')
    expect(blocked.reasons.join(' ')).toContain('only observed (visible): src/evil.ts')
    // Wrong count still blocks.
    const wrongCount = diffOf(['src/a.ts'], {
      totalFiles: 5, truncated: true, paths: undefined,
    })
    expect(matchResultToRepo(resultA, repo(), expected, wrongCount).matched)
      .toBe(false)
    // Truncated display WITH the bridge complete path set (computed
    // before the cap): exact verification, full binding, pin earned.
    const completeSet = diffOf(['src/a.ts'], {
      totalFiles: 2, truncated: true, paths: ['src/a.ts', 'src/b.ts'],
    })
    expect(matchResultToRepo(resultA, repo(), expected, completeSet))
      .toMatchObject({
        matched: true, binding: 'full', pathVerification: 'complete',
      })
    const pin = reconcilePin({
      pin: null, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: completeSet,
    })
    expect(pin).toMatchObject({
      binding: 'full', pinVersion: 2, schemaVersion: 3,
      provenance: 'run-v3', pathVerification: 'complete',
    })
    // A hidden-path mismatch in the complete set blocks too.
    const hiddenWrong = diffOf(['src/a.ts'], {
      totalFiles: 2, truncated: true, paths: ['src/a.ts', 'src/hidden.ts'],
    })
    const hidden = matchResultToRepo(resultA, repo(), expected, hiddenWrong)
    expect(hidden.matched).toBe(false)
    expect(hidden.reasons.join(' ')).toContain('only observed: src/hidden.ts')
  })

  test('recheck mismatch revokes pin+evidence; count-only/unavailable recheck downgrades stored claim', () => {
    const expected = expectedBindingFromRecord(recordA)
    const pin = createPin('Klinik Gigi', resultA, repo(), expected, observed)
    expect(pin).toMatchObject({
      pinVersion: 2, schemaVersion: 3, provenance: 'run-v3',
      pathVerification: 'complete', binding: 'full',
    })
    expect(evidenceLabel({ result: resultA, repo: repo(), pin, activeRun: recordA }))
      .toMatchObject({ label: 'Repo matched', binding: 'full' })
    // Recheck proves reported files mismatch: pin revoked, evidence
    // back to Agent reported (not merely stale-restorable).
    const revoked = reconcilePin({
      pin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: diffOf(['src/a.ts', 'src/other.ts']),
    })
    expect(revoked).toBeNull()
    expect(evidenceLabel({
      result: resultA, repo: repo(), pin: revoked, activeRun: recordA,
    }).label).toBe('Agent reported')
    // Count-only recheck downgrades the stored claim to partial with
    // the weaker verification recorded; full is never left standing.
    const downgraded = reconcilePin({
      pin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected,
      observedDiff: diffOf(['src/a.ts'], {
        totalFiles: 2, truncated: true, paths: undefined,
      }),
    })
    expect(downgraded).toMatchObject({
      binding: 'partial', pathVerification: 'count-only',
      pinVersion: 2, schemaVersion: 3, provenance: 'run-v3',
    })
    expect(evidenceLabel({
      result: resultA, repo: repo(), pin: downgraded, activeRun: recordA,
    })).toMatchObject({ label: 'Repo matched', binding: 'partial' })
    // Identical complete recheck keeps the pin object (no churn).
    expect(reconcilePin({
      pin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: observed,
    })).toBe(pin)
    // Unavailable recheck downgrades likewise; drift (dirty tree)
    // leaves the pin stale-but-restorable, untouched.
    expect(reconcilePin({
      pin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: null,
    })).toMatchObject({ binding: 'partial', pathVerification: 'unavailable' })
    expect(reconcilePin({
      pin, project: 'Klinik Gigi', result: resultA,
      repo: repo({ dirty: true, changedFiles: [{ path: 'src/a.ts', status: 'M' }] }),
      expected, observedDiff: observed,
    })).toBe(pin)
  })

  test('reload of pre-PR17 pin (binding full, no pathVerification) is historical/partial until exact recheck', () => {
    const expected = expectedBindingFromRecord(recordA)
    // Simulate a pin persisted before PR #17 recorded path
    // verification: binding 'full' stored, pinVersion/schemaVersion/
    // pathVerification absent, round-tripped through JSON as on reload.
    const earned = createPin('Klinik Gigi', resultA, repo(), expected, observed)
    const stored = JSON.parse(JSON.stringify(earned)) as Record<string, unknown>
    delete stored.pinVersion
    delete stored.schemaVersion
    delete stored.pathVerification
    const oldPin = stored as typeof earned
    expect(oldPin.binding).toBe('full')
    expect(oldPin.pathVerification).toBeUndefined()
    // Reload, before any recheck diff arrives: compat keeps the pin
    // (Repo matched), but never full and never claims the reported
    // files were verified — with or without the export record.
    for (const activeRun of [recordA, null]) {
      const label = evidenceLabel({
        result: resultA, repo: repo(), pin: oldPin, activeRun,
      })
      expect(label).toMatchObject({ label: 'Repo matched', binding: 'partial', stale: false })
      expect(label.bindingNote).toContain('historical')
      expect(label.bindingNote).toContain('not been re-verified')
      expect(label.bindingNote).not.toContain('reported changed files verified')
    }
    // Weaker rechecks do not upgrade it: count-only and unavailable
    // both stay partial with the weaker verification recorded.
    const countOnly = reconcilePin({
      pin: oldPin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected,
      observedDiff: diffOf(['src/a.ts'], {
        totalFiles: 2, truncated: true, paths: undefined,
      }),
    })
    expect(countOnly).toMatchObject({ binding: 'partial', pathVerification: 'count-only' })
    expect(evidenceLabel({
      result: resultA, repo: repo(), pin: countOnly, activeRun: recordA,
    })).toMatchObject({ label: 'Repo matched', binding: 'partial' })
    expect(reconcilePin({
      pin: oldPin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: null,
    })).toMatchObject({ binding: 'partial', pathVerification: 'unavailable' })
    // Only a recheck proving the exact reported path set upgrades it
    // to full, recording complete verification on the pin.
    const upgraded = reconcilePin({
      pin: oldPin, project: 'Klinik Gigi', result: resultA, repo: repo(),
      expected, observedDiff: observed,
    })
    expect(upgraded).toMatchObject({
      binding: 'full', pinVersion: 2, schemaVersion: 3,
      pathVerification: 'complete',
    })
    const fullLabel = evidenceLabel({
      result: resultA, repo: repo(), pin: upgraded, activeRun: recordA,
    })
    expect(fullLabel).toMatchObject({ label: 'Repo matched', binding: 'full' })
    expect(fullLabel.bindingNote).toContain('reported changed files verified')
  })

  test('diff identity is exact: head commit, base sha, explicit null base vs single-commit', () => {
    // Wrong head commit in the diff identity.
    expect(verifyReportedPaths(resultA, diffOf(['src/a.ts', 'src/b.ts'], {
      commit: 'c'.repeat(40),
    })).pathVerification).toBe('mismatch')
    // Empty-tree (null base) diff cannot verify a baseCommit run,
    // and a single-commit diff cannot verify a v3 run at all.
    expect(verifyReportedPaths(resultA, diffOf(['src/a.ts', 'src/b.ts'], {
      baseCommit: null, baseKind: 'empty-tree',
    })).pathVerification).toBe('mismatch')
    expect(verifyReportedPaths(resultA, diffOf(['src/a.ts', 'src/b.ts'], {
      baseCommit: null, baseKind: 'single-commit',
    })).pathVerification).toBe('mismatch')
    expect(verifyReportedPaths(resultA, diffOf(['src/a.ts', 'src/b.ts'], {
      baseCommit: 'c'.repeat(40),
    })).pathVerification).toBe('mismatch')
    // Bracketed strict snapshot observations must agree exactly.
    expect(sameRepoObservation(repo(), repo())).toBe(true)
    expect(sameRepoObservation(repo(), repo({ head: 'c'.repeat(40) }))).toBe(false)
    expect(sameRepoObservation(repo(), repo({
      dirty: true, changedFiles: [{ path: 'src/a.ts', status: 'M' }],
    }))).toBe(false)
    expect(sameRepoObservation(repo(), repo({ repoId: 'repo-2' }))).toBe(false)
  })

  test('subsequent repository drift downgrades matched evidence and re-blocks Deploy', () => {
    const pin = createPin(
      'Klinik Gigi', resultA, repo(), expectedBindingFromRecord(recordA), observed,
    )
    const readyWith = (label: string) =>
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: [true, true, true, true, true],
        evidence: { repoMatchRequired: true, label },
      }).ready
    expect(readyWith('Repo matched')).toBe(true)
    for (const drifted of [
      repo({ head: 'c'.repeat(40) }), // new commit after the match
      repo({ dirty: true, changedFiles: [{ path: 'src/a.ts', status: 'M' }] }),
      repo({ branch: 'feat/other' }),
      repo({ repoId: 'repo-2' }),
      null, // disconnect
    ]) {
      const label = evidenceLabel({
        result: resultA, repo: drifted, pin, activeRun: recordA,
      })
      expect(label).toMatchObject({ label: 'Agent reported', stale: true })
      expect(readyWith(label.label)).toBe(false)
    }
    // Re-observing the drifted HEAD cannot re-earn the match either.
    expect(
      matchResultToRepo(
        resultA, repo({ head: 'c'.repeat(40) }),
        expectedBindingFromRecord(recordA), observed,
      ).matched,
    ).toBe(false)
  })

  test('bridge observed diff covers the whole base..head range (multi-commit run)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-s1b-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 't@example.com')
    git('config', 'user.name', 'T')
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git('add', '.'); git('commit', '-m', 'base')
    const base = git('rev-parse', 'HEAD')
    writeFileSync(join(dir, 'a.txt'), 'a2\n')
    writeFileSync(join(dir, 'b.txt'), 'b\n')
    git('add', '.'); git('commit', '-m', 'run part 1')
    writeFileSync(join(dir, 'c.txt'), 'c\n')
    git('add', '.'); git('commit', '-m', 'run part 2')
    const head = git('rev-parse', 'HEAD')
    // Range diff sees all three files; single-commit diff only c.txt.
    const range = readCommitDiff(dir, head, base)
    expect(range.diff.files.map((f) => f.path).sort())
      .toEqual(['a.txt', 'b.txt', 'c.txt'])
    const single = readCommitDiff(dir, head)
    expect(single.diff.files.map((f) => f.path)).toEqual(['c.txt'])
    // Explicit null base diffs from the empty tree (new repository).
    const emptyTree = readCommitDiff(dir, head, 'none')
    expect(emptyTree.diff.files.map((f) => f.path).sort())
      .toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(emptyTree.base).toBeNull()
    // Diff identity + complete path set ride along for exact checks.
    expect(range.diff).toMatchObject({
      commit: head, baseCommit: base, baseKind: 'range',
      paths: expect.arrayContaining(['a.txt', 'b.txt', 'c.txt']),
    })
    expect(emptyTree.diff).toMatchObject({
      commit: head, baseCommit: null, baseKind: 'empty-tree',
    })
    expect(single.diff).toMatchObject({
      commit: head, baseCommit: null, baseKind: 'single-commit',
    })
    // Non-hex / unknown bases are refused, never treated as refs.
    expect(() => readCommitDiff(dir, head, 'main')).toThrow()
    expect(() => readCommitDiff(dir, head, 'f'.repeat(40))).toThrow()
  })
})

describe('S3b isolated failed-run Deploy hold', () => {
  // Every unrelated preflight requirement is satisfied: Design
  // approved, build tasks done, all manual checks ticked, and the
  // failed run itself is repo-matched. The failed verification is
  // the only remaining blocker.
  const deployFor = (
    result: ImportedResult,
    activeRun: typeof recordA,
    pin: ReturnType<typeof createPin>,
  ) => {
    const { buildDone, testsDone } = buildTestsDone({
      imported: result,
      currentCtxId: handoffA.ctxId,
      exportedRun: activeRun,
      implementationComplete: true,
    })
    const label = evidenceLabel({ result, repo: repo(), pin, activeRun })
    return {
      buildDone, testsDone, label,
      deploy: deployReadiness({
        designApproved: true,
        buildDone,
        testsDone,
        checks: [true, true, true, true, true],
        evidence: { repoMatchRequired: true, label: label.label },
      }),
    }
  }

  const failedA = importFor(handoffA, {
    status: 'failed',
    summary: 'Verification failed.',
    verification: [{ command: 'bun test', status: 'failed', output: '1 fail' }],
  })
  if (!failedA.ok) throw new Error('fixture failed import failed')

  test('failed result alone holds Deploy with all other preflight complete', () => {
    const pin = createPin(
      'Klinik Gigi', failedA.value.result, repo(),
      expectedBindingFromRecord(recordA), observed,
    )
    const s = deployFor(failedA.value.result, recordA, pin)
    expect(s.label.label).toBe('Repo matched') // evidence is not the blocker
    expect(s.buildDone).toBe(true)
    expect(s.testsDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
    // Isolation proof: exactly one effective check is false, and
    // flipping only testsDone would make Deploy ready.
    expect(s.deploy.effectiveChecks).toEqual([true, false, true, true, true])
    expect(s.deploy.firstIncompleteStage).toBe(4)
    expect(
      deployReadiness({
        designApproved: true, buildDone: true, testsDone: true,
        checks: [true, true, true, true, true],
        evidence: { repoMatchRequired: true, label: 'Repo matched' },
      }).ready,
    ).toBe(true)
    // A failed status with passing verification is contradictory
    // evidence and holds the same gate.
    const contradictory = importFor(handoffA, { status: 'failed' })
    if (!contradictory.ok) throw new Error('fixture import failed')
    expect(
      realTestsPassed(contradictory.value.result, handoffA.ctxId, recordA),
    ).toBe(false)
  })

  test('corrected result for a new run clears the hold', () => {
    const handoffB = buildHandoff({ ...input, runId: RUN_B })
    const recordB = exportedRunRecordOf(handoffB)
    const corrected = importFor(handoffB)
    if (!corrected.ok) throw new Error('fixture corrected import failed')
    const pin = createPin(
      'Klinik Gigi', corrected.value.result, repo(),
      expectedBindingFromRecord(recordB), observed,
    )
    const s = deployFor(corrected.value.result, recordB, pin)
    expect(s.testsDone).toBe(true)
    expect(s.deploy.ready).toBe(true)
    expect(s.deploy.effectiveChecks).toEqual([true, true, true, true, true])
  })

  test('late/stale success cannot override a newer failure', () => {
    // Run B succeeded; run C (newer export) failed and was accepted.
    const handoffB = buildHandoff({ ...input, runId: RUN_B })
    const handoffC = buildHandoff({ ...input, runId: RUN_C })
    const recordC = exportedRunRecordOf(handoffC)
    const failedC = importFor(handoffC, {
      status: 'failed',
      verification: [{ command: 'bun test', status: 'failed' }],
    })
    if (!failedC.ok) throw new Error('fixture failed C import failed')
    const pinC = createPin(
      'Klinik Gigi', failedC.value.result, repo(),
      expectedBindingFromRecord(recordC), observed,
    )
    expect(deployFor(failedC.value.result, recordC, pinC).deploy.ready).toBe(false)
    // Replaying run B's success file against active run C is rejected
    // at import — it never replaces the newer failure.
    const replay = applyResultImport({
      text: JSON.stringify(resultFor(handoffB)),
      expectedCtxId: handoffC.ctxId,
      expectedSpecDigest: handoffC.run.specDigest,
      expectedRunId: handoffC.run.runId,
      expectedHandoffDigest: handoffC.run.handoffDigest,
      expectedBaseCommit: handoffC.run.baseCommit,
      projectName: 'Klinik Gigi',
      boardTaskIds: ['task-1'],
      implementation: [true, true],
    })
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.errors.join(' ')).toContain('runId mismatch')
    // Even if the stale success were the stored result, use-time
    // expiry keeps it from passing Testing/readiness under run C.
    const staleSuccess = importFor(handoffB)
    if (!staleSuccess.ok) throw new Error('fixture stale import failed')
    const s = deployFor(staleSuccess.value.result, recordC, pinC)
    expect(s.testsDone).toBe(false)
    expect(s.label).toMatchObject({ label: 'Agent reported', stale: true })
    expect(s.deploy.ready).toBe(false)
  })
})

describe('additional agent family + manual workflow', () => {
  test('Codex and OpenCode identities validate and apply (Pi/Muse were M2)', () => {
    expect(SUPPORTED_AGENTS).toContain('Codex')
    expect(SUPPORTED_AGENTS).toContain('OpenCode')
    for (const agent of ['Codex', 'OpenCode']) {
      const applied = importFor(handoffA, { agent: { name: agent } })
      expect(applied.ok).toBe(true)
      if (applied.ok) expect(applied.value.result.agent.name).toBe(agent)
    }
  })

  test('manual workflow stays functional without the bridge', () => {
    // Manual paste import (no bridge, no pin) + manual preflight.
    const applied = importFor(handoffA)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    const { buildDone, testsDone } = buildTestsDone({
      imported: applied.value.result,
      currentCtxId: handoffA.ctxId,
      exportedRun: recordA,
      implementationComplete: true,
    })
    expect(
      evidenceLabel({ result: applied.value.result, repo: null, pin: null }).label,
    ).toBe('Agent reported')
    expect(
      deployReadiness({
        designApproved: true, buildDone, testsDone,
        checks: [true, true, true, true, true],
        // no evidence gate: explicit manual mode
      }).ready,
    ).toBe(true)
    // Manual mode still respects incomplete preflight.
    expect(
      deployReadiness({
        designApproved: true, buildDone, testsDone,
        checks: [true, true, true, true, false],
      }).ready,
    ).toBe(false)
  })
})

describe('example artifacts replay / schema-drift guard', () => {
  const readJson = (path: string) =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

  test('v1 and v3 example pairs validate and answer each other', () => {
    for (const v of ['v1', 'v3'] as const) {
      const handoff = validateHandoff(
        readJson(`../examples/bikinpakeai-handoff.${v}.json`),
      )
      const result = validateResult(
        readJson(`../examples/bikinpakeai-result.${v}.json`),
      )
      expect(handoff.ok).toBe(true)
      expect(result.ok).toBe(true)
      if (!handoff.ok || !result.ok) continue
      expect(result.value.ctxId).toBe(handoff.value.ctxId)
      expect(result.value.project.name).toBe(handoff.value.project.name)
      if (handoff.value.schemaVersion === 3 && result.value.schemaVersion === 3) {
        // Digests still recompute from the committed handoff content,
        // and the result echoes the exact run binding.
        expect(handoffSpecDigest(handoff.value)).toBe(handoff.value.run.specDigest)
        expect(handoffContentDigest(handoff.value)).toBe(
          handoff.value.run.handoffDigest,
        )
        expect(result.value.run.runId).toBe(handoff.value.run.runId)
        expect(result.value.run.specDigest).toBe(handoff.value.run.specDigest)
        expect(result.value.run.handoffDigest).toBe(
          handoff.value.run.handoffDigest,
        )
        expect(result.value.run.baseCommit).toBe(handoff.value.run.baseCommit)
      }
    }
  })

  // Every committed dogfood artifact must still validate against the
  // current contract, and every v3 result must answer a committed
  // handoff's EXACT run (runId + digests + base, not just ctxId —
  // S3b handoffs share a ctx across runs) — schema drift fails here
  // instead of silently rotting the evidence.
  for (const dir of ['dogfood-m2', 'dogfood-v2'] as const) {
    test(`examples/${dir} artifacts validate and pair by exact run`, () => {
      const names = readdirSync(new URL(`../examples/${dir}/`, import.meta.url))
        .filter((n) => n.endsWith('.json') && n !== 'results.json')
      expect(names.length).toBeGreaterThan(0)
      const handoffs = new Map<string, { project: string; run?: unknown }>()
      const handoffCtx = new Set<string>()
      const results: {
        ctxId: string; project: string; name: string; run?: unknown
      }[] = []
      for (const name of names) {
        const raw = readJson(`../examples/${dir}/${name}`)
        if (raw.kind === 'bikinpakeai-handoff') {
          const v = validateHandoff(raw)
          expect(v.ok, `${name}: ${v.ok ? '' : v.errors.join('; ')}`).toBe(true)
          if (v.ok) {
            handoffCtx.add(v.value.ctxId)
            if (v.value.schemaVersion === 3)
              handoffs.set(v.value.run.runId, {
                project: v.value.project.name,
                run: {
                  runId: v.value.run.runId,
                  specDigest: v.value.run.specDigest,
                  handoffDigest: v.value.run.handoffDigest,
                  baseCommit: v.value.run.baseCommit,
                },
              })
          }
        } else if (raw.kind === 'bikinpakeai-result') {
          const v = validateResult(raw)
          expect(v.ok, `${name}: ${v.ok ? '' : v.errors.join('; ')}`).toBe(true)
          if (v.ok)
            results.push({
              ctxId: v.value.ctxId, project: v.value.project.name, name,
              run: v.value.schemaVersion === 3 ? v.value.run : undefined,
            })
        } else {
          throw new Error(`${dir}/${name}: unexpected kind ${raw.kind}`)
        }
      }
      expect(results.length).toBeGreaterThan(0)
      for (const r of results) {
        expect(handoffCtx.has(r.ctxId), `${r.name} answers uncommitted ctx ${r.ctxId}`).toBe(true)
        if (r.run) {
          const run = r.run as { runId: string; headCommit: string | null }
          const handoff = handoffs.get(run.runId)
          expect(handoff, `${r.name} answers uncommitted run ${run.runId}`).toBeDefined()
          expect(r.project).toBe(handoff!.project)
          // Exact run binding, not ctx-level pairing.
          const { headCommit: _head, ...binding } = run as Record<string, unknown>
          expect(binding).toEqual(handoff!.run as Record<string, unknown>)
        }
      }
      // results.json summary must reference committed scenarios only.
      const summary = readJson(`../examples/${dir}/results.json`) as {
        scenario: string
        pass: boolean
        ctxId: string
        agentExecution?: string
      }[]
      expect(Array.isArray(summary)).toBe(true)
      for (const entry of summary) {
        expect(entry.pass).toBe(true)
        expect(handoffCtx.has(entry.ctxId)).toBe(true)
      }
      if (dir === 'dogfood-v2') {
        // Honesty guard: every v2 result is script-written with Codex
        // identity (real codex exec was unavailable); the summary
        // must say so per scenario, never imply a real Codex run.
        for (const entry of summary)
          expect(entry.agentExecution).toContain('script-written')
        const readme = readFileSync(
          new URL('../examples/dogfood-v2/README.md', import.meta.url),
          'utf8',
        )
        expect(readme).toContain('Every')
        expect(readme).toContain('script-written with agent identity')
        // S3b replay at artifact level: the stale success answers the
        // corrected run, not the newer-failure run, and replaying it
        // against the newer failure is rejected at import.
        const stale = readJson('../examples/dogfood-v2/s3b-stale-success-result.json')
        const newer = readJson('../examples/dogfood-v2/s3b-newer-failure-handoff.json')
        expect(stale.run.runId).not.toBe(newer.run.runId)
        const replay = applyResultImport({
          text: JSON.stringify(stale),
          expectedCtxId: newer.ctxId,
          expectedSpecDigest: newer.run.specDigest,
          expectedRunId: newer.run.runId,
          expectedHandoffDigest: newer.run.handoffDigest,
          expectedBaseCommit: newer.run.baseCommit,
          projectName: newer.project.name,
          boardTaskIds: [],
          implementation: [],
        })
        expect(replay.ok).toBe(false)
      }
    })
  }
})

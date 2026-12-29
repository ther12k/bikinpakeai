import { describe, expect, test } from 'bun:test'
import { completedStages, deployReadiness } from '../src/stage-readiness'
import { buildTestsDone, realTestsPassed, type ImportedResult } from '../src/result-import'

test('deploy is not ready while development or testing is incomplete', () => {
  const seeded = [true, true, true, true, true]
  const early = deployReadiness({ designApproved: true, buildDone: false, testsDone: false, checks: seeded })
  expect(early.ready).toBe(false)
  expect(early.firstIncompleteStage).toBe(3)
  expect(early.effectiveChecks).toEqual([false, false, true, true, true])

  const mid = deployReadiness({ designApproved: true, buildDone: true, testsDone: false, checks: seeded })
  expect(mid.ready).toBe(false)
  expect(mid.firstIncompleteStage).toBe(4)
  expect(mid.effectiveChecks).toEqual([true, false, true, true, true])
})

test('deploy is ready only when upstream stages and manual checks pass', () => {
  expect(
    deployReadiness({ designApproved: true, buildDone: true, testsDone: true, checks: [false, false, true, true, true] }).ready,
  ).toBe(true)
  expect(
    deployReadiness({ designApproved: true, buildDone: true, testsDone: true, checks: [true, true, true, false, true] }).ready,
  ).toBe(false)
})

test('stepper completion follows real stage state and stale review', () => {
  const done = completedStages({
    approved: [0, 1, 2],
    buildDone: true,
    testsDone: false,
    releaseCurrent: false,
    staleStages: [],
  })
  expect([...done].sort()).toEqual([0, 1, 2, 3])

  const stale = completedStages({
    approved: [0, 1, 2, 3],
    buildDone: true,
    testsDone: true,
    releaseCurrent: false,
    staleStages: [3, 4],
  })
  expect([...stale].sort()).toEqual([0, 1, 2])
})

test('unapproved design blocks deploy and routes back to Design', () => {
  const result = deployReadiness({
    designApproved: false,
    buildDone: true,
    testsDone: true,
    checks: [true, true, true, true, true],
  })
  expect(result.ready).toBe(false)
  expect(result.upstreamDone).toBe(false)
  expect(result.firstIncompleteStage).toBe(2)
})

test('malformed preflight checklist length is normalized, missing = not done', () => {
  const short = deployReadiness({
    designApproved: true,
    buildDone: true,
    testsDone: true,
    checks: [true],
  })
  expect(short.effectiveChecks).toEqual([true, true, false, false, false])
  expect(short.ready).toBe(false)

  const long = deployReadiness({
    designApproved: true,
    buildDone: true,
    testsDone: true,
    checks: [false, false, true, true, true, true, true],
  })
  expect(long.effectiveChecks).toEqual([true, true, true, true, true])
  expect(long.ready).toBe(true)

  const empty = deployReadiness({
    designApproved: true,
    buildDone: false,
    testsDone: false,
    checks: [],
  })
  expect(empty.effectiveChecks).toEqual([false, false, false, false, false])
})

// Astra Check B: contradictory results must not become release-ready.
// testsDone is derived exactly as App.tsx derives it when a real result
// is attached; buildDone/design/manual checks are all satisfied, so
// readiness hinges solely on the result.
describe('contradictory result readiness matrix', () => {
  const ctx = 'ctx-aaaaaaaa'
  const imported = (
    status: ImportedResult['status'],
    verification: ImportedResult['verification'],
    ctxId = ctx,
  ): ImportedResult =>
    ({ status, verification, ctxId, importedAt: '2026-12-14T00:00:00.000Z' }) as ImportedResult
  const passed = [
    { command: 'bun run build', status: 'passed' as const },
    { command: 'bunx tsc --noEmit', status: 'passed' as const },
    { command: 'bun test', status: 'passed' as const },
    { command: 'bun run e2e', status: 'passed' as const },
  ]
  const ready = (result: ImportedResult) =>
    deployReadiness({
      designApproved: true,
      buildDone: true,
      testsDone: realTestsPassed(result, ctx),
      checks: [true, true, true, true, true],
    }).ready

  test('completed + every required check passed is release-ready', () => {
    expect(realTestsPassed(imported('completed', passed), ctx)).toBe(true)
    expect(ready(imported('completed', passed))).toBe(true)
  })

  test('partial/failed + verification passed is NOT release-ready', () => {
    for (const status of ['partial', 'failed'] as const) {
      expect(realTestsPassed(imported(status, passed), ctx)).toBe(false)
      expect(ready(imported(status, passed))).toBe(false)
    }
  })

  test('completed with no/failed/skipped verification is blocked', () => {
    expect(ready(imported('completed', []))).toBe(false)
    expect(
      ready(imported('completed', [{ command: 'bun test', status: 'failed' }])),
    ).toBe(false)
    expect(
      ready(imported('completed', [{ command: 'bun test', status: 'skipped' }])),
    ).toBe(false)
    expect(
      ready(
        imported('completed', [
          ...passed,
          { command: 'bun run build', status: 'failed' },
        ]),
      ),
    ).toBe(false)
  })

  test('completed + passed but stale ctx is blocked', () => {
    expect(ready(imported('completed', passed, 'ctx-bbbbbbbb'))).toBe(false)
  })
})


test('completed result with blocked board task never passes readiness (Astra 2026-12-26)', () => {
  const ctx = 'ctx-aaaaaaaa'
  const contradictory = {
    status: 'completed',
    verification: [{ command: 'bun test', status: 'passed' }],
    tasks: [
      { id: 'impl-01', status: 'done' },
      { id: 'board-1', status: 'blocked' },
    ],
    ctxId: ctx,
    importedAt: '2026-12-26T00:00:00.000Z',
  } as unknown as ImportedResult
  expect(realTestsPassed(contradictory, ctx)).toBe(false)
  const { buildDone, testsDone } = buildTestsDone({
    imported: contradictory,
    currentCtxId: ctx,
    implementationComplete: true,
  })
  expect(buildDone).toBe(false)
  expect(testsDone).toBe(false)
  const deploy = deployReadiness({
    designApproved: true,
    buildDone: true,
    testsDone: true,
    checks: [true, true, true, true, true],
    unfinishedResultTasks: 1,
  })
  expect(deploy.ready).toBe(false)
  expect(deploy.upstreamDone).toBe(false)
  expect(deploy.firstIncompleteStage).toBe(3)
})

describe('stage 5 completion derived from current release (Dot PR51 P2)', () => {
  test('persisted approved[5] does not complete Deploy for another env/run', () => {
    const done = completedStages({ approved: [0,1,2,5], buildDone: true, testsDone: true, releaseCurrent: false, staleStages: [] })
    expect(done.has(5)).toBe(false)
    expect(completedStages({ approved: [0,1,2], buildDone: true, testsDone: true, releaseCurrent: true, staleStages: [] }).has(5)).toBe(true)
  })
})

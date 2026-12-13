import { expect, test } from 'bun:test'
import { completedStages, deployReadiness } from '../src/stage-readiness'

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

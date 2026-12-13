import { expect, test } from 'bun:test'
import { completedStages, deployReadiness } from '../src/stage-readiness'

test('deploy is not ready while development or testing is incomplete', () => {
  const seeded = [true, true, true, true, true]
  const early = deployReadiness({ buildDone: false, testsDone: false, checks: seeded })
  expect(early.ready).toBe(false)
  expect(early.firstIncompleteStage).toBe(3)
  expect(early.effectiveChecks).toEqual([false, false, true, true, true])

  const mid = deployReadiness({ buildDone: true, testsDone: false, checks: seeded })
  expect(mid.ready).toBe(false)
  expect(mid.firstIncompleteStage).toBe(4)
  expect(mid.effectiveChecks).toEqual([true, false, true, true, true])
})

test('deploy is ready only when upstream stages and manual checks pass', () => {
  expect(
    deployReadiness({ buildDone: true, testsDone: true, checks: [false, false, true, true, true] }).ready,
  ).toBe(true)
  expect(
    deployReadiness({ buildDone: true, testsDone: true, checks: [true, true, true, false, true] }).ready,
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

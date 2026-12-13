// Stage completion / deploy readiness derivation (M1 Task 1 hygiene gate).
// Stepper checkmarks and the Deploy preflight must reflect real stage
// state, never stored sample defaults.

export function completedStages(input: {
  approved: number[]
  buildDone: boolean
  testsDone: boolean
  releaseCurrent: boolean
  staleStages: number[]
}): Set<number> {
  const done = new Set(input.approved)
  if (input.buildDone) done.add(3)
  if (input.testsDone) done.add(4)
  if (input.releaseCurrent) done.add(5)
  for (const stale of input.staleStages) done.delete(stale)
  return done
}

export function deployReadiness(input: {
  buildDone: boolean
  testsDone: boolean
  /** Stored preflight checkboxes; index 0/1 are derived, not trusted. */
  checks: boolean[]
}): {
  upstreamDone: boolean
  ready: boolean
  firstIncompleteStage: number | null
  effectiveChecks: boolean[]
} {
  const upstreamDone = input.buildDone && input.testsDone
  // "Production build is ready" and "UI test cases passed" are facts about
  // stages 4/5, so derive them instead of trusting stored checkboxes
  // (the sample project used to seed all five as true).
  const effectiveChecks = [
    input.buildDone,
    input.testsDone,
    ...input.checks.slice(2),
  ]
  return {
    upstreamDone,
    ready: upstreamDone && effectiveChecks.every(Boolean),
    firstIncompleteStage: !input.buildDone ? 3 : !input.testsDone ? 4 : null,
    effectiveChecks,
  }
}

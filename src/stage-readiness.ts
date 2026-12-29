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
  // Development/Testing completion is derived from current evidence,
  // like Deploy: a persisted approval from earlier evidence must not
  // retain its checkmark after a newer incomplete result.
  if (input.buildDone) done.add(3)
  else done.delete(3)
  if (input.testsDone) done.add(4)
  else done.delete(4)
  // Stage 5 completion is derived solely from current release
  // identity; a persisted approved[5] from another env/run is history.
  if (input.releaseCurrent) done.add(5)
  else done.delete(5)
  for (const stale of input.staleStages) done.delete(stale)
  return done
}

export const PREFLIGHT_CHECK_COUNT = 5

export function deployReadiness(input: {
  /** Stage 3 approved for the current plan (M1T1 review follow-up). */
  designApproved: boolean
  buildDone: boolean
  testsDone: boolean
  /** Stored preflight checkboxes; index 0/1 are derived, not trusted. */
  checks: boolean[]
  /** Evidence gate (M2): once a run has been repo-matched (or a bridge
   * is connected), release-ready requires a current "Repo matched"
   * label — disconnecting does not relax the gate. Manual-only is an
   * explicit mode the user chooses, not an automatic fallback.
   * Omit = manual. */
  evidence?: { repoMatchRequired: boolean; label: string }
  /** Unfinished (blocked/in-progress) tasks in the current result.
   *  Any > 0 holds readiness regardless of checklist/manual state.
   *  Omit = none known. */
  unfinishedResultTasks?: number
}): {
  upstreamDone: boolean
  ready: boolean
  firstIncompleteStage: number | null
  effectiveChecks: boolean[]
} {
  const tasksFinished = !(input.unfinishedResultTasks ?? 0)
  const upstreamDone =
    input.designApproved && input.buildDone && input.testsDone && tasksFinished
  // "Implementation established" and "Required checks established
  // (build, typecheck, unit, UI)" are facts about stages 3/4, so
  // derive them instead of trusting stored checkboxes. buildDone /
  // testsDone already exclude simulation and incomplete required-
  // check matrices (see buildTestsDone); a simulation-only project
  // therefore gets no affirmative preflight.
  // (the sample project used to seed all five as true). A malformed stored
  // checklist (wrong length from an old/imported state) is normalized to
  // exactly five entries; missing manual checks count as not done.
  const manual = Array.from(
    { length: PREFLIGHT_CHECK_COUNT - 2 },
    (_, i) => input.checks[2 + i] === true,
  )
  const effectiveChecks = [input.buildDone, input.testsDone, ...manual]
  const evidenceOk =
    !input.evidence?.repoMatchRequired || input.evidence.label === 'Repo matched'
  return {
    upstreamDone,
    ready: upstreamDone && evidenceOk && effectiveChecks.every(Boolean),
    firstIncompleteStage: !input.designApproved
      ? 2
      : !input.buildDone || !tasksFinished
        ? 3
        : !input.testsDone
          ? 4
          : null,
    effectiveChecks,
  }
}

/** Manual preflight attestations scoped per environment (Astra slice
 * 2 P2): "Environment configured" / "Local storage initialized" /
 * "Release settings reviewed" attested for Staging must never read as
 * attested for Production. Stored as { [environment]: boolean[5] }
 * under the existing 'preflight' key. A legacy bare boolean[] was
 * recorded without an environment, so it is attributed to NO
 * environment (fail closed: re-attest per environment) rather than
 * leaking into whichever environment happens to be selected. */
export type PreflightByEnv = Record<string, boolean[]>

const normalizedChecks = (value: unknown): boolean[] =>
  Array.from(
    { length: PREFLIGHT_CHECK_COUNT },
    (_, i) => Array.isArray(value) && value[i] === true,
  )

export function normalizePreflightByEnv(value: unknown): PreflightByEnv {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: PreflightByEnv = {}
  for (const [env, checks] of Object.entries(value as Record<string, unknown>))
    if (env.trim()) out[env] = normalizedChecks(checks)
  return out
}

/** Stored checks for exactly this environment; another environment's
 * attestations are invisible here. */
export const preflightChecksForEnv = (
  byEnv: PreflightByEnv,
  environment: string,
): boolean[] => normalizedChecks(byEnv[environment])

/** Record checks for one environment, preserving every other
 * environment's attestations untouched. */
export const withPreflightChecksForEnv = (
  byEnv: PreflightByEnv,
  environment: string,
  checks: boolean[],
): PreflightByEnv => ({
  ...byEnv,
  [environment]: normalizedChecks(checks),
})

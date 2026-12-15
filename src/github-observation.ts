// GitHub read-only evidence (M3 PR #20). Pure logic shared by the
// bridge (which alone holds the token and talks to api.github.com)
// and the workspace (which only renders the observation).
//
// Honest semantics: "GitHub observed" means GitHub reported this
// repository/commit/CI state at observedAt. It is NOT locally
// verified, NOT deployment proof, and missing checks never count
// as passed. An observation for another commit, or an old one, is
// stale — never current evidence.

export type GithubCiState =
  | 'success'
  | 'failure'
  | 'pending'
  | 'cancelled'
  | 'unknown'
  | 'missing'

export type GithubCheck = { name: string; state: GithubCiState }

export type GithubObservation = {
  /** Explicit operator-bound repository, "owner/name". */
  repository: string
  defaultBranch: string | null
  isPrivate: boolean | null
  /** Exact commit observed on GitHub (full sha). */
  commit: string
  /** Local bound-repo HEAD at observation time. */
  localHead: string
  /** Local `origin` remote slug matches `repository`; null when the
   * bound repo has no parseable GitHub origin remote. */
  localRemoteMatched: boolean | null
  pullRequests: { number: number; state: string }[]
  /** Branches whose head is exactly this commit on GitHub. */
  branches: string[]
  ci: {
    state: GithubCiState
    total: number
    passed: number
    failed: number
    pending: number
    cancelled: number
    unknown: number
    checks: GithubCheck[]
    /** True when GitHub reported more check-runs than could be
     * fetched: the summary is partial and can never read success. */
    incomplete: boolean
  }
  observedAt: string
}

const SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/

/** Validate an explicit "owner/name" binding. Returns the slug or
 * null; never accepts URLs, paths, or traversal. */
export function parseGithubRepoSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const slug = value.trim()
  if (!SLUG_RE.test(slug) || slug.includes('..')) return null
  return slug
}

/** Extract "owner/name" from a github.com remote URL (https or ssh).
 * Any other host/shape returns null — never guessed. */
export function parseGithubRemote(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim()
  const match =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(trimmed) ??
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(trimmed) ??
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(trimmed)
  if (!match) return null
  return parseGithubRepoSlug(`${match[1]}/${match[2]}`)
}

const CHECK_FAILURES = new Set([
  'failure', 'timed_out', 'action_required', 'startup_failure',
])
// Only an actual success passes: skipped/neutral checks did not
// verify anything and classify as unknown, never passed (Dot P2).
const CHECK_PASSED = new Set(['success'])

/** Classify one GitHub check-run. Unfinished = pending; an
 * unrecognized conclusion = unknown, never passed. */
export function classifyCheckRun(run: {
  status?: unknown
  conclusion?: unknown
}): GithubCiState {
  if (run.status !== 'completed') return 'pending'
  const conclusion = typeof run.conclusion === 'string' ? run.conclusion : ''
  if (CHECK_PASSED.has(conclusion)) return 'success'
  if (CHECK_FAILURES.has(conclusion)) return 'failure'
  if (conclusion === 'cancelled') return 'cancelled'
  return 'unknown'
}

/** Summarize check-runs + legacy combined commit status. No checks
 * at all = 'missing' (never success). Any failure dominates; then
 * pending; then cancelled/unknown; success only when every check
 * passed and at least one exists. */
export function summarizeCi(
  checkRuns: { name?: unknown; status?: unknown; conclusion?: unknown }[],
  // `undefined` = absent (caller did not fetch legacy status).
  // Anything else must be the combined-status object GitHub
  // returned: null/scalar/array is INVALID, not absent (Dot PR #21
  // P2) — normalizing it to "no legacy statuses" would mint success
  // from check-runs alone over an unobserved legacy state.
  combinedStatus?: unknown,
  incomplete = false,
): GithubObservation['ci'] {
  const allChecks: GithubCheck[] = checkRuns.map((run) => ({
    name:
      typeof run.name === 'string' && run.name
        ? run.name.slice(0, 120)
        : '(unnamed check)',
    state: classifyCheckRun(run),
  }))
  // Legacy commit statuses count as one aggregate check when present.
  // A malformed total_count (PR #21) — non-number, negative, fractional,
  // NaN — or a state/total disagreement (failure/error reported with
  // zero statuses) makes
  // the whole summary incomplete: unknown, never success. Silently
  // treating a malformed count as "no legacy statuses" would let
  // passing check-runs mint success over unobserved legacy failures.
  let malformed = incomplete
  const legacy =
    combinedStatus !== undefined &&
    combinedStatus !== null &&
    typeof combinedStatus === 'object' &&
    !Array.isArray(combinedStatus)
      ? (combinedStatus as {
          state?: unknown
          total_count?: unknown
          statuses?: unknown
        })
      : null
  if (combinedStatus !== undefined && legacy === null)
    malformed = true // present but not an object: invalid, not absent
  const legacyTotal = legacy?.total_count
  const legacyState = legacy?.state
  if (legacy !== null) {
    if (
      typeof legacyTotal !== 'number' ||
      !Number.isInteger(legacyTotal) ||
      legacyTotal < 0 ||
      typeof legacyState !== 'string' ||
      (legacy.statuses !== undefined &&
        (!Array.isArray(legacy.statuses) ||
          legacy.statuses.length > (legacyTotal as number)))
    )
      malformed = true
    else if (
      legacyTotal === 0 &&
      legacyState !== 'success' &&
      legacyState !== 'pending'
    )
      // GitHub reports state "pending" with zero statuses when no
      // legacy status exists; a failure/error with zero statuses is
      // internally inconsistent and must not be dropped.
      malformed = true
  }
  if (typeof legacyTotal === 'number' && legacyTotal > 0) {
    const state = legacyState
    allChecks.push({
      name: 'commit status (legacy)',
      state:
        state === 'success'
          ? 'success'
          : state === 'failure' || state === 'error'
            ? 'failure'
            : state === 'pending'
              ? 'pending'
              : 'unknown',
    })
  }
  const checks = allChecks.slice(0, 100)
  const count = (s: GithubCiState) => allChecks.filter((c) => c.state === s).length
  const passed = count('success')
  const failed = count('failure')
  const pending = count('pending')
  const cancelled = count('cancelled')
  const unknown = count('unknown')
  const state: GithubCiState =
    allChecks.length === 0 && !malformed
      ? 'missing'
      : failed > 0
        ? 'failure'
        : pending > 0
          ? 'pending'
          : cancelled > 0
            ? 'cancelled'
            : unknown > 0 || malformed
              ? 'unknown'
              : 'success'
  return {
    state,
    total: allChecks.length,
    passed,
    failed,
    pending,
    cancelled,
    unknown,
    checks,
    incomplete: malformed,
  }
}

const SHA_RE = /^[0-9a-f]{40}$/i
const CI_STATES = new Set<GithubCiState>([
  'success', 'failure', 'pending', 'cancelled', 'unknown', 'missing',
])

/** Strict shape check for a bridge observation before the workspace
 * renders it as evidence. Malformed = no evidence. */
export function validateGithubObservation(
  value: unknown,
): GithubObservation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  if (!parseGithubRepoSlug(o.repository)) return null
  if (typeof o.commit !== 'string' || !SHA_RE.test(o.commit)) return null
  if (typeof o.localHead !== 'string' || !SHA_RE.test(o.localHead)) return null
  if (typeof o.observedAt !== 'string' || Number.isNaN(Date.parse(o.observedAt)))
    return null
  if (
    o.defaultBranch !== null &&
    (typeof o.defaultBranch !== 'string' || o.defaultBranch.length > 255)
  )
    return null
  if (o.isPrivate !== null && typeof o.isPrivate !== 'boolean') return null
  if (o.localRemoteMatched !== null && typeof o.localRemoteMatched !== 'boolean')
    return null
  if (!Array.isArray(o.pullRequests) || o.pullRequests.length > 20) return null
  if (
    !Array.isArray(o.branches) ||
    o.branches.length > 20 ||
    !o.branches.every((b) => typeof b === 'string' && b.length <= 255)
  )
    return null
  for (const pr of o.pullRequests) {
    if (!pr || typeof pr !== 'object') return null
    const p = pr as Record<string, unknown>
    if (!Number.isInteger(p.number) || (p.number as number) < 1) return null
    if (typeof p.state !== 'string' || p.state.length > 32) return null
  }
  const ci = o.ci as Record<string, unknown> | null
  if (!ci || typeof ci !== 'object' || Array.isArray(ci)) return null
  if (!CI_STATES.has(ci.state as GithubCiState)) return null
  for (const key of ['total', 'passed', 'failed', 'pending', 'cancelled', 'unknown'])
    if (!Number.isInteger(ci[key]) || (ci[key] as number) < 0) return null
  if (!Array.isArray(ci.checks) || ci.checks.length > 101) return null
  for (const check of ci.checks) {
    if (!check || typeof check !== 'object') return null
    const c = check as Record<string, unknown>
    if (typeof c.name !== 'string' || c.name.length > 120) return null
    if (!CI_STATES.has(c.state as GithubCiState) || c.state === 'missing')
      return null
  }
  // Internal consistency: counts must agree with the check list, and
  // 'success' requires at least one check, all passed.
  const checks = ci.checks as GithubCheck[]
  if ((ci.total as number) < checks.length) return null
  if (
    (ci.passed as number) + (ci.failed as number) + (ci.pending as number) +
      (ci.cancelled as number) + (ci.unknown as number) !==
    ci.total
  )
    return null
  if (ci.state === 'success' && (ci.total === 0 || ci.passed !== ci.total))
    return null
  if (ci.state === 'missing' && ci.total !== 0) return null
  if (typeof ci.incomplete !== 'boolean') return null
  if (ci.incomplete && ci.state === 'success') return null
  // State must be exactly what the counts derive (PR #21): a summary
  // claiming e.g. 'failure' with zero failed, 'pending' with zero
  // pending, or 'unknown' over all-passed complete counts is
  // internally inconsistent — no evidence, never reinterpreted.
  const derived: GithubCiState =
    ci.total === 0 && !ci.incomplete
      ? 'missing'
      : (ci.failed as number) > 0
        ? 'failure'
        : (ci.pending as number) > 0
          ? 'pending'
          : (ci.cancelled as number) > 0
            ? 'cancelled'
            : (ci.unknown as number) > 0 || ci.incomplete
              ? 'unknown'
              : 'success'
  if (ci.state !== derived) return null
  // The visible check list must not contradict the counts: more
  // visible checks of a state than the count claims (e.g. a visible
  // failure under passed=total) is forged/inconsistent. The list is
  // display-capped, so visible counts may be lower, never higher.
  const visible = (s: GithubCiState) =>
    checks.filter((c) => c.state === s).length
  if (
    visible('success') > (ci.passed as number) ||
    visible('failure') > (ci.failed as number) ||
    visible('pending') > (ci.pending as number) ||
    visible('cancelled') > (ci.cancelled as number) ||
    visible('unknown') > (ci.unknown as number)
  )
    return null
  // A non-empty total with an empty visible list proves nothing.
  if ((ci.total as number) > 0 && checks.length === 0) return null
  return o as unknown as GithubObservation
}

export const GITHUB_OBSERVATION_MAX_AGE_MS = 15 * 60_000

/** Current-evidence judgment. Downgrades on commit drift (local HEAD
 * moved), age, or a mismatched local remote. CI state itself is
 * reported as-is; this only decides freshness/binding. */
export function githubEvidence(
  observation: GithubObservation | null,
  currentHead: string | null,
  now: number = Date.now(),
): { label: string; current: boolean; reason?: string } {
  if (!observation) return { label: 'Not observed', current: false }
  if (observation.localRemoteMatched === false)
    return {
      label: 'GitHub observation — wrong repository',
      current: false,
      reason: 'local origin remote does not match the bound GitHub repository',
    }
  if (!currentHead || observation.commit.toLowerCase() !== currentHead.toLowerCase())
    return {
      label: 'GitHub observation stale',
      current: false,
      reason: 'local HEAD moved since the observation',
    }
  const age = now - Date.parse(observation.observedAt)
  if (age > GITHUB_OBSERVATION_MAX_AGE_MS || age < -60_000)
    return {
      label: 'GitHub observation stale',
      current: false,
      reason: 'observation is older than 15 minutes — observe again',
    }
  return { label: 'GitHub observed', current: true }
}

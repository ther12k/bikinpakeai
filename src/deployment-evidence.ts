// Deployment evidence contract (M4 PR #22) — provider-neutral.
//
// Architecture before any provider (Vercel is PR #23): this module
// defines what a deployment *observation* means independently of who
// reported it, and how it reconciles against the accepted revision
// and the intended environment. It performs no I/O, holds no
// credentials, and never mutates a deployment.
//
// Honest semantics — these dimensions coexist and none may silently
// stand in for another:
// - Release record: user-recorded local metadata (release-metadata.ts).
//   Recording a release is not a deployment.
// - Deployment observation: what a provider reported, at observedAt.
// - Revision correlation: exact / different / unknown between the
//   accepted revision and the deployed revision. Exact requires
//   identical full-length SHAs; a short/prefix SHA is unknown, and a
//   merge/squash commit is a *different* revision whose lineage is a
//   separate, evidence-requiring dimension — never an exact match.
// - Environment: preview / staging / production / custom(name). A
//   preview deployment is never production evidence.
// - Current serving: only what the provider establishes. A `ready`
//   deployment is not necessarily serving, and ready is not
//   application health (health stays unknown here, always).
// - Scope: an observation is evidence only for the explicitly bound
//   provider project/target it was observed in. An environment label
//   alone is not provenance; out-of-scope observations are excluded.
// - Freshness: current evidence only from the live connection
//   session, observed at/after that session connected, and recent.
//   Pre-reconnect or prior-session observations are stale history,
//   however recent; disconnect makes everything historical.
// - Reduction: observations reduce to the latest record per scoped
//   deployment before any selection — a newer superseded/not-serving
//   record revokes an earlier current claim inside its TTL.
//   Equal-time contradictions and unresolved multiple serving
//   claims are unknown, never a coin-flip delivery. A target-level
//   serving watermark (latest current-claim time per scope +
//   environment, from full history) displaces older current claims:
//   once serving was observed to move to another deployment, the
//   displaced claim stays non-delivering even if the successor later
//   stops serving — it must be explicitly re-observed as current
//   (e.g. an observed rollback) to count again.
// - Ready to release (the preflight gate) is an input, never derived
//   from deployment evidence: requiring "release observed" before
//   authorizing the first release would be circular. Conversely,
//   ready-to-release does not imply any deployment was observed.

export type DeploymentState =
  | 'queued'
  | 'building'
  | 'ready'
  | 'failed'
  | 'cancelled'
  | 'unknown'

export type DeploymentEnvironmentKind =
  | 'preview'
  | 'staging'
  | 'production'
  | 'custom'

export type DeploymentEnvironment = {
  kind: DeploymentEnvironmentKind
  /** Canonical for preview/staging/production; the explicit target
   * name for custom (e.g. "eu-west", "qa-2"). */
  name: string
}

export type RevisionCorrelation = 'exact' | 'different' | 'unknown'

export type ServingState = 'current' | 'superseded' | 'not-serving' | 'unknown'

export type ObservationFreshness = 'current' | 'stale' | 'unknown' | 'not-observed'

export type LineageKind = 'merge' | 'squash'

/** Claimed integration lineage between the accepted revision and the
 * deployed (merge/squash) revision. `evidence: null` is a bare claim:
 * it is displayed as unverified and proves nothing. */
export type RevisionLineage = {
  kind: LineageKind
  /** The accepted revision said to be integrated into the deployed one. */
  integratedRevision: string
  evidence: 'provider-reported' | 'repository-observed' | null
  observedAt: string | null
}

export type LineageStatus = 'none' | 'claimed-unverified' | 'evidenced'

/** Explicit observation scope: which provider project/target this
 * evidence is about. Labels only — never credentials. The workspace
 * binds an intended scope; observations from any other scope are
 * excluded, however good they look. */
export type DeploymentScope = {
  provider: string
  project: string
  target: string
}

export const scopesMatch = (a: DeploymentScope, b: DeploymentScope): boolean =>
  a.provider === b.provider && a.project === b.project && a.target === b.target

/** Connection provenance for freshness: which live session observed
 * what, and when that session connected (trusted local timing). */
export type DeploymentConnection = {
  state: 'connected' | 'disconnected' | 'unknown'
  sessionId: string | null
  connectedAt: string | null
}

/** One provider-reported deployment, normalized provider-neutrally.
 * A future connector (PR #23) maps its API into this shape; nothing
 * provider-specific (tokens, raw payloads) belongs here. */
export type DeploymentObservation = {
  scope: DeploymentScope
  /** Connection session that produced this observation. */
  sessionId: string
  /** Provider's deployment identity. */
  deploymentId: string
  environment: DeploymentEnvironment
  state: DeploymentState
  /** Source revision the provider reports for this deployment.
   * `sha: null` = provider gave no revision metadata; correlation is
   * then unknown, never guessed from branch or timing. */
  sourceRevision: { sha: string | null; branch: string | null }
  /** Whether the provider establishes this deployment as the one
   * currently serving its environment. `ready` alone never implies
   * `current`; unknown stays unknown. */
  serving: ServingState
  /** Why it is serving, when the provider says so. Rollback is only
   * ever provider-reported — never inferred from an older SHA. */
  servingReason: 'deployment' | 'rollback' | 'promotion' | 'unknown'
  supersededByDeploymentId: string | null
  lineage: RevisionLineage | null
  /** Safe external link to provider details (https, no credentials). */
  url: string | null
  createdAt: string | null
  updatedAt: string | null
  /** When bikinpakeai observed this state from the provider. */
  observedAt: string
}

export const DEPLOYMENT_FRESHNESS_MS = 15 * 60 * 1000
const CLOCK_SKEW_MS = 5 * 60 * 1000

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
export const isFullSha = (v: unknown): v is string =>
  typeof v === 'string' && FULL_SHA_RE.test(v)

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isIso = (v: unknown): v is string =>
  typeof v === 'string' && v.includes('T') && !Number.isNaN(Date.parse(v))
const isNonEmpty = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0

export const canonicalEnvironment = (
  kind: DeploymentEnvironmentKind,
  name?: string,
): DeploymentEnvironment => ({
  kind,
  name: kind === 'custom' ? (name ?? '').trim() : kind,
})

/** Map the workspace's stored environment label to the contract.
 * Unknown labels become explicit custom targets, never production. */
export function environmentFromLabel(label: string): DeploymentEnvironment {
  const normalized = label.trim().toLowerCase()
  if (normalized === 'production') return canonicalEnvironment('production')
  if (normalized === 'staging') return canonicalEnvironment('staging')
  if (normalized === 'preview') return canonicalEnvironment('preview')
  return canonicalEnvironment('custom', label.trim() || 'custom')
}

export const environmentsMatch = (
  a: DeploymentEnvironment,
  b: DeploymentEnvironment,
): boolean =>
  a.kind === b.kind && a.name.trim().toLowerCase() === b.name.trim().toLowerCase()

/** Exact only for identical full-length SHAs. A short SHA, a prefix
 * match, or a missing revision is unknown — identity is not guessed. */
export function correlateRevision(
  acceptedSha: string | null | undefined,
  deployedSha: string | null | undefined,
): RevisionCorrelation {
  if (!isFullSha(acceptedSha) || !isFullSha(deployedSha)) return 'unknown'
  return acceptedSha.toLowerCase() === deployedSha.toLowerCase()
    ? 'exact'
    : 'different'
}

function lineageStatus(
  observation: DeploymentObservation,
  acceptedSha: string | null,
): LineageStatus {
  const lineage = observation.lineage
  if (!lineage) return 'none'
  const evidenced =
    lineage.evidence !== null &&
    isIso(lineage.observedAt) &&
    isFullSha(acceptedSha) &&
    isFullSha(lineage.integratedRevision) &&
    lineage.integratedRevision.toLowerCase() === acceptedSha.toLowerCase() &&
    // Lineage only makes sense across different identities; an exact
    // SHA needs no lineage and a lineage claim on it is not evidence.
    correlateRevision(acceptedSha, observation.sourceRevision.sha) === 'different'
  return evidenced ? 'evidenced' : 'claimed-unverified'
}

const STATES: DeploymentState[] = [
  'queued',
  'building',
  'ready',
  'failed',
  'cancelled',
  'unknown',
]
const ENV_KINDS: DeploymentEnvironmentKind[] = [
  'preview',
  'staging',
  'production',
  'custom',
]
const SERVING: ServingState[] = ['current', 'superseded', 'not-serving', 'unknown']
const SERVING_REASONS = ['deployment', 'rollback', 'promotion', 'unknown']

/** Strict validation for an observation crossing a trust boundary
 * (connector → workspace). Malformed observations are rejected whole:
 * partial data must never mint deployment evidence. Returns the list
 * of problems; empty = valid. */
export function validateDeploymentObservation(value: unknown): string[] {
  const errors: string[] = []
  if (!isRecord(value)) return ['observation is not an object']
  const scope = value.scope
  if (!isRecord(scope)) {
    errors.push('scope missing')
  } else {
    if (!isNonEmpty(scope.provider)) errors.push('scope.provider missing')
    if (!isNonEmpty(scope.project)) errors.push('scope.project missing')
    if (!isNonEmpty(scope.target)) errors.push('scope.target missing')
  }
  if (!isNonEmpty(value.sessionId)) errors.push('sessionId missing')
  if (!isNonEmpty(value.deploymentId)) errors.push('deploymentId missing')
  if (!STATES.includes(value.state as DeploymentState))
    errors.push('state not in contract')
  if (!SERVING.includes(value.serving as ServingState))
    errors.push('serving not in contract')
  if (!SERVING_REASONS.includes(value.servingReason as string))
    errors.push('servingReason not in contract')
  if (!isIso(value.observedAt)) errors.push('observedAt not ISO')
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (value[field] !== null && !isIso(value[field]))
      errors.push(`${field} not ISO or null`)
  }
  const env = value.environment
  if (!isRecord(env) || !ENV_KINDS.includes(env.kind as DeploymentEnvironmentKind)) {
    errors.push('environment kind not in contract')
  } else if (env.kind === 'custom') {
    if (!isNonEmpty(env.name)) errors.push('custom environment needs a name')
  } else if (env.name !== env.kind) {
    // A "production" kind wearing another name (or vice versa) is how
    // preview gets mistaken for production — reject, never normalize.
    errors.push('environment name must be canonical for its kind')
  }
  const rev = value.sourceRevision
  if (!isRecord(rev)) {
    errors.push('sourceRevision missing')
  } else {
    if (rev.sha !== null && !isFullSha(rev.sha))
      errors.push('sourceRevision.sha must be a full SHA or null')
    if (rev.branch !== null && !isNonEmpty(rev.branch))
      errors.push('sourceRevision.branch must be a name or null')
  }
  if (
    value.supersededByDeploymentId !== null &&
    !isNonEmpty(value.supersededByDeploymentId)
  )
    errors.push('supersededByDeploymentId must be an id or null')
  if (value.supersededByDeploymentId !== null && value.serving !== 'superseded')
    errors.push('supersededByDeploymentId requires serving=superseded')
  if (value.serving === 'current' && value.state !== 'ready')
    errors.push('only a ready deployment can be currently serving')
  if (value.url !== null) {
    let ok = false
    if (typeof value.url === 'string') {
      try {
        const url = new URL(value.url)
        ok =
          url.protocol === 'https:' && !url.username && !url.password
      } catch {
        ok = false
      }
    }
    if (!ok) errors.push('url must be https without credentials, or null')
  }
  const lineage = value.lineage
  if (lineage !== null) {
    if (!isRecord(lineage)) {
      errors.push('lineage must be an object or null')
    } else {
      if (lineage.kind !== 'merge' && lineage.kind !== 'squash')
        errors.push('lineage kind not in contract')
      if (!isFullSha(lineage.integratedRevision))
        errors.push('lineage integratedRevision must be a full SHA')
      if (
        lineage.evidence !== null &&
        lineage.evidence !== 'provider-reported' &&
        lineage.evidence !== 'repository-observed'
      )
        errors.push('lineage evidence not in contract')
      if (lineage.evidence !== null && !isIso(lineage.observedAt))
        errors.push('evidenced lineage needs observedAt')
      if (lineage.evidence === null && lineage.observedAt !== null)
        errors.push('unverified lineage claim carries no observedAt')
    }
  }
  return errors
}

export const isDeploymentObservation = (
  value: unknown,
): value is DeploymentObservation =>
  validateDeploymentObservation(value).length === 0

export type ReleaseRecordDimension = {
  kind: 'recorded' | 'simulated' | 'none'
  version: string | null
  environment: string | null
  revisionSha: string | null
}

export type DeploymentVerdict =
  | 'not-observed'
  | 'delivered-exact'
  | 'different-revision-serving'
  | 'rollback-serving'
  | 'preview-or-other-environment'
  | 'missing-revision-metadata'
  | 'superseded'
  | 'not-serving'
  | 'in-progress'
  | 'failed'
  | 'cancelled'
  | 'stale'
  | 'unknown'

export type DeploymentReconciliation = {
  /** Preflight gate, passed through untouched: deployment evidence
   * neither grants nor blocks readiness to release. */
  readyToRelease: boolean
  releaseRecord: ReleaseRecordDimension
  acceptedRevisionSha: string | null
  intendedEnvironment: DeploymentEnvironment
  /** Explicitly bound provider project/target (null = unbound; then
   * no observation can establish anything). */
  intendedScope: DeploymentScope | null
  /** The observation the dimensions below describe (null = none). */
  observation: DeploymentObservation | null
  /** Observations rejected by validation — counted, never used. */
  invalidObservations: number
  /** Valid observations from another scope — excluded, never used. */
  outOfScopeObservations: number
  /** Deployments/claims in unresolved contradiction — unknown. */
  conflictingObservations: number
  /** Selected observation is in unresolved contradiction. */
  observationConflicted: boolean
  /** A current claim displaced by a later serving-pointer move. */
  servingDisplaced: boolean
  environmentMatch: 'intended' | 'different' | 'unknown'
  correlation: RevisionCorrelation
  lineage: LineageStatus
  freshness: ObservationFreshness
  /** A ready deployment is provider-established as currently serving
   * the intended environment, freshly observed. Says nothing about
   * which revision it is — read `correlation` alongside. */
  releaseObserved: boolean
  /** The accepted revision itself is the one observed serving the
   * intended environment. The only "delivered" claim allowed. */
  acceptedRevisionDelivered: boolean
  /** Ready is not health: this contract never observes the app. */
  applicationHealth: 'unknown'
  verdict: DeploymentVerdict
  headline: string
  notes: string[]
}

const short = (sha: string | null | undefined) =>
  sha ? sha.slice(0, 7) : 'unknown'

function freshnessOf(
  observation: DeploymentObservation,
  connection: DeploymentConnection,
  now: Date,
  freshnessMs: number,
): ObservationFreshness {
  if (connection.state === 'disconnected') return 'stale'
  if (connection.state === 'unknown') return 'unknown'
  // Trusted timing: only this live session, observed at/after it
  // connected, counts as current. A prior session's record — or one
  // predating reconnect — is stale history even inside the TTL.
  if (
    !connection.sessionId ||
    observation.sessionId !== connection.sessionId ||
    !isIso(connection.connectedAt) ||
    Date.parse(observation.observedAt) < Date.parse(connection.connectedAt)
  )
    return 'stale'
  const age = now.getTime() - Date.parse(observation.observedAt)
  if (age < -CLOCK_SKEW_MS) return 'unknown'
  return age <= freshnessMs ? 'current' : 'stale'
}

/** Material identity of a record for equal-time contradiction checks. */
const materialOf = (o: DeploymentObservation) =>
  JSON.stringify([
    o.environment.kind,
    o.environment.name.toLowerCase(),
    o.state,
    o.serving,
    o.servingReason,
    o.sourceRevision.sha?.toLowerCase() ?? null,
    o.supersededByDeploymentId,
  ])

/** Reduce to the latest record per scoped deployment BEFORE any
 * selection (Dot PR #22 P1): a newer superseded/not-serving record
 * revokes an earlier current claim. Equal-time records that
 * materially disagree mark the deployment conflicted (state and
 * serving unknown) instead of picking a winner. */
function reduceObservations(valid: DeploymentObservation[]): {
  reduced: DeploymentObservation[]
  conflicted: Set<string>
} {
  const groups = new Map<string, DeploymentObservation[]>()
  for (const o of valid) {
    const key = [
      o.scope.provider,
      o.scope.project,
      o.scope.target,
      o.deploymentId,
    ].join('\u0000')
    const group = groups.get(key)
    if (group) group.push(o)
    else groups.set(key, [o])
  }
  const reduced: DeploymentObservation[] = []
  const conflicted = new Set<string>()
  for (const [key, group] of groups) {
    const latestAt = Math.max(...group.map((o) => Date.parse(o.observedAt)))
    const latest = group.filter((o) => Date.parse(o.observedAt) === latestAt)
    if (new Set(latest.map(materialOf)).size > 1) {
      conflicted.add(key)
      reduced.push({ ...latest[0], state: 'unknown', serving: 'unknown' })
    } else {
      reduced.push(latest[0])
    }
  }
  return { reduced, conflicted }
}

const scopedKey = (o: DeploymentObservation) =>
  [o.scope.provider, o.scope.project, o.scope.target, o.deploymentId].join(
    '\u0000',
  )

/** Reconcile the accepted revision + intended environment against
 * provider observations. Pure: callers supply observations and the
 * connection state; nothing here fetches or trusts a label. */
export function reconcileDeployment(input: {
  readyToRelease: boolean
  releaseRecord: ReleaseRecordDimension
  acceptedRevisionSha: string | null
  intendedEnvironment: DeploymentEnvironment
  /** Explicit provider project/target binding; null = unbound. */
  intendedScope: DeploymentScope | null
  observations: unknown[]
  connection: DeploymentConnection
  now?: Date
  freshnessMs?: number
}): DeploymentReconciliation {
  const now = input.now ?? new Date()
  const valid: DeploymentObservation[] = []
  let invalidObservations = 0
  for (const candidate of input.observations) {
    if (isDeploymentObservation(candidate)) valid.push(candidate)
    else invalidObservations++
  }
  // Scope first: only the explicitly bound provider project/target
  // is evidence. Everything else is excluded and counted.
  const inScope = input.intendedScope
    ? valid.filter((o) => scopesMatch(o.scope, input.intendedScope!))
    : []
  const outOfScopeObservations = valid.length - inScope.length
  // Then reduce to latest-per-deployment so a newer revocation
  // (superseded/not-serving) beats a historical current claim.
  const { reduced, conflicted } = reduceObservations(inScope)
  const byRecency = (a: DeploymentObservation, b: DeploymentObservation) =>
    Date.parse(b.observedAt) - Date.parse(a.observedAt)
  const intended = reduced.filter((o) =>
    environmentsMatch(o.environment, input.intendedEnvironment),
  )
  // Target-level serving watermark (Dot PR #22 round 2 P1): from the
  // FULL in-scope history for this environment, the latest time any
  // deployment was observed current. A reduced current claim older
  // than the watermark was displaced by that later pointer move and
  // stays non-delivering — even if the successor later becomes
  // not-serving/superseded with no replacement observed. Only an
  // explicit newer current re-observation (e.g. rollback) revives it.
  const claimHistory = inScope.filter(
    (o) =>
      o.serving === 'current' &&
      environmentsMatch(o.environment, input.intendedEnvironment),
  )
  const servingWatermark = claimHistory.length
    ? Math.max(...claimHistory.map((o) => Date.parse(o.observedAt)))
    : null
  const isDisplaced = (o: DeploymentObservation) =>
    o.serving === 'current' &&
    servingWatermark !== null &&
    Date.parse(o.observedAt) < servingWatermark
  const displacedClaims = intended.filter(isDisplaced)
  // Unresolved multiple serving claims: distinct deployments tied
  // current at the watermark in FULL history (Dot PR #22 round 3).
  // The tied set is carried through reduction: if B later stops, A
  // does not become proven serving — B stopping is not an affirmative
  // observation of A. Only a later explicit current observation
  // (which moves the watermark past the tie) resolves it.
  const watermarkClaimIds = new Set(
    servingWatermark === null
      ? []
      : claimHistory
          .filter((o) => Date.parse(o.observedAt) === servingWatermark)
          .map((o) => o.deploymentId),
  )
  const currentClaims = intended.filter(
    (o) => o.serving === 'current' && !isDisplaced(o),
  )
  const tiedClaims = currentClaims.filter(
    (o) =>
      servingWatermark !== null &&
      Date.parse(o.observedAt) === servingWatermark &&
      watermarkClaimIds.has(o.deploymentId),
  )
  const servingConflict = watermarkClaimIds.size > 1 && tiedClaims.length > 0
  // Prefer the provider-established current-serving deployment in the
  // intended environment; then the freshest intended observation;
  // only then fall back to another environment (e.g. preview), which
  // is reported as exactly that — never as production.
  const observation =
    [...currentClaims].sort(byRecency)[0] ??
    [...intended].sort(byRecency)[0] ??
    [...reduced].sort(byRecency)[0] ??
    null
  const observationConflicted =
    observation !== null &&
    (conflicted.has(scopedKey(observation)) ||
      (servingConflict && tiedClaims.includes(observation)))
  const conflictingObservations =
    conflicted.size + (servingConflict ? watermarkClaimIds.size : 0)
  const servingDisplaced =
    displacedClaims.length > 0 &&
    // Only relevant when no live (non-displaced) current claim in the
    // intended environment establishes what serves now.
    currentClaims.length === 0

  const base = {
    readyToRelease: input.readyToRelease,
    releaseRecord: input.releaseRecord,
    acceptedRevisionSha: input.acceptedRevisionSha,
    intendedEnvironment: input.intendedEnvironment,
    intendedScope: input.intendedScope,
    invalidObservations,
    outOfScopeObservations,
    conflictingObservations,
    observationConflicted,
    servingDisplaced,
    applicationHealth: 'unknown' as const,
  }
  if (!observation) {
    return {
      ...base,
      observation: null,
      environmentMatch: 'unknown',
      correlation: 'unknown',
      lineage: 'none',
      freshness: 'not-observed',
      releaseObserved: false,
      acceptedRevisionDelivered: false,
      verdict: 'not-observed',
      headline:
        'No deployment observed — no provider evidence for the intended environment.',
      notes: [
        input.readyToRelease
          ? 'Ready to release is a preflight decision; it does not mean a deployment was observed.'
          : 'Not ready to release, and no deployment has been observed either.',
        ...(invalidObservations
          ? [`${invalidObservations} malformed observation(s) were rejected, not used.`]
          : []),
        ...(outOfScopeObservations
          ? [
              input.intendedScope
                ? `${outOfScopeObservations} observation(s) from another provider project/target were excluded — not evidence for the bound scope.`
                : `${outOfScopeObservations} observation(s) ignored: no provider project/target is bound, so none of them is provenance.`,
            ]
          : []),
      ],
    }
  }

  const environmentMatch = environmentsMatch(
    observation.environment,
    input.intendedEnvironment,
  )
    ? 'intended'
    : 'different'
  const correlation = correlateRevision(
    input.acceptedRevisionSha,
    observation.sourceRevision.sha,
  )
  const lineage = lineageStatus(observation, input.acceptedRevisionSha)
  const freshness = freshnessOf(
    observation,
    input.connection,
    now,
    input.freshnessMs ?? DEPLOYMENT_FRESHNESS_MS,
  )
  const releaseObserved =
    !observationConflicted &&
    !isDisplaced(observation) &&
    observation.state === 'ready' &&
    environmentMatch === 'intended' &&
    observation.serving === 'current' &&
    freshness === 'current'
  const acceptedRevisionDelivered = releaseObserved && correlation === 'exact'

  const notes: string[] = []
  if (observation.state === 'ready')
    notes.push(
      'Provider-reported ready is not application health and not proof of serving traffic.',
    )
  if (lineage === 'evidenced')
    notes.push(
      `${observation.lineage?.kind} lineage is evidenced, but the deployed revision ${short(observation.sourceRevision.sha)} is still not the accepted revision ${short(input.acceptedRevisionSha)} — correlation stays different.`,
    )
  if (lineage === 'claimed-unverified')
    notes.push(
      'A merge/squash lineage is claimed without evidence; it does not make this an exact revision match.',
    )
  const supersededExact = reduced.find(
    (o) =>
      o !== observation &&
      o.serving === 'superseded' &&
      environmentsMatch(o.environment, input.intendedEnvironment) &&
      correlateRevision(input.acceptedRevisionSha, o.sourceRevision.sha) ===
        'exact',
  )
  if (supersededExact)
    notes.push(
      `The accepted revision was deployed (${supersededExact.deploymentId}) but that deployment has been superseded — it is not what is serving now.`,
    )
  if (invalidObservations)
    notes.push(
      `${invalidObservations} malformed observation(s) were rejected, not used.`,
    )
  if (outOfScopeObservations)
    notes.push(
      `${outOfScopeObservations} observation(s) from another provider project/target were excluded.`,
    )
  if (observationConflicted)
    notes.push(
      'Contradictory serving claims at the same observation time are unresolved — one side stopping does not prove the other serves; treated as unknown until explicitly re-observed current.',
    )
  if (servingDisplaced)
    notes.push(
      `Serving was later observed to move away from ${displacedClaims.map((o) => o.deploymentId).join(', ')}; that older current claim does not resurrect — current serving must be re-observed.`,
    )

  const envName = input.intendedEnvironment.name
  let verdict: DeploymentVerdict
  let headline: string
  if (observationConflicted) {
    verdict = 'unknown'
    headline = `${envName} serving state is contradictory in the latest observations — cannot establish what is serving.`
  } else if (isDisplaced(observation)) {
    verdict = 'unknown'
    headline = `${envName} serving moved after this deployment was last reported current — what serves now is unknown until re-observed.`
  } else if (freshness === 'stale') {
    verdict = 'stale'
    headline = `Last ${observation.environment.name} observation is stale (${observation.observedAt}) — reconnect to re-observe before trusting it as current.`
  } else if (environmentMatch === 'different') {
    verdict = 'preview-or-other-environment'
    headline = `Only a ${observation.environment.name} deployment was observed; that is not ${envName} evidence.`
  } else if (observation.state === 'queued' || observation.state === 'building') {
    verdict = 'in-progress'
    headline = `${envName} deployment is ${observation.state} — not ready, not serving evidence yet.`
  } else if (observation.state === 'failed' || observation.state === 'cancelled') {
    verdict = observation.state
    headline = `${envName} deployment ${observation.state} — the accepted revision is not delivered by it.`
  } else if (observation.state === 'unknown' || freshness === 'unknown') {
    verdict = 'unknown'
    headline = `${envName} deployment state cannot be established from this observation.`
  } else if (observation.serving === 'superseded') {
    verdict = 'superseded'
    headline = `This ${envName} deployment succeeded but has been superseded — it is not currently serving.`
  } else if (observation.serving !== 'current') {
    verdict = 'not-serving'
    headline = `${envName} deployment is ready, but the provider does not establish it as currently serving.`
  } else if (correlation === 'unknown') {
    verdict = 'missing-revision-metadata'
    headline = `${envName} is serving a ready deployment, but its revision is unknown — cannot tell whether it is the accepted revision.`
  } else if (correlation === 'different') {
    if (observation.servingReason === 'rollback') {
      verdict = 'rollback-serving'
      headline = `${envName} was rolled back to ${short(observation.sourceRevision.sha)}; the accepted revision ${short(input.acceptedRevisionSha)} is not serving.`
    } else {
      verdict = 'different-revision-serving'
      headline = `${envName} is serving ${short(observation.sourceRevision.sha)}, not the accepted revision ${short(input.acceptedRevisionSha)}.`
    }
  } else {
    verdict = 'delivered-exact'
    headline = `${envName} is observed serving the accepted revision ${short(input.acceptedRevisionSha)}.`
  }

  return {
    ...base,
    observation,
    environmentMatch,
    correlation,
    lineage,
    freshness,
    releaseObserved,
    acceptedRevisionDelivered,
    verdict,
    headline,
    notes,
  }
}

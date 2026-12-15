// Vercel read-only deployment observation (M4 PR #23). Pure logic
// shared by the bridge (which alone holds the token and talks to the
// fixed https://api.vercel.com host, GET only) and the workspace
// (which only renders the observation bundle).
//
// Honest semantics, on top of the provider-neutral PR #22 contract:
// - The ONLY provider-established current-production pointer used is
//   the project object's `targets.production` deployment. The latest
//   READY production deployment is never inferred to be serving:
//   without that pointer, serving is unknown for every deployment.
// - A non-pointer production deployment is "not-serving" only when a
//   pointer was established; otherwise its serving is unknown.
// - Preview deployments (target null/'preview') are preview evidence,
//   never production. Custom/staging targets keep their own name.
// - Source revision is verified ONLY when the deployment carries a
//   provider git source (gitSource) whose type and repository id
//   match the project's linked Git repository (project.link), with
//   a full SHA consistent with any commit metadata. Deployment
//   `meta` is caller-settable (vercel deploy --meta), so a
//   SHA-shaped meta value alone is unverified: sha stays null
//   (correlation unknown) and can never establish exact delivery.
//   Missing/short/conflicting values are likewise null, never
//   guessed from branch or timing.
// - READY is provider-reported readiness, not application health and
//   not serving. No mutations, no promotion, no health claim.
// - Incomplete data (pagination beyond the fetched page, malformed or
//   out-of-scope entries, missing pointer/metadata) is flagged
//   `incomplete` with notes — it never upgrades to success.

import {
  canonicalEnvironment,
  isDeploymentObservation,
  isFullSha,
  scopesMatch,
  type DeploymentConnection,
  type DeploymentEnvironment,
  type DeploymentObservation,
  type DeploymentScope,
  type DeploymentState,
} from './deployment-evidence'

export type VercelBinding = {
  /** Explicit operator-bound project id (prj_…) or name. */
  project: string
  /** Explicit operator-bound team id (team_…) or slug; null = the
   * token owner's personal account, stated explicitly. */
  team: string | null
}

export type VercelObservationBundle = {
  provider: 'vercel'
  /** Operator binding echoed back (labels only, never credentials). */
  binding: VercelBinding
  /** Resolved project identity from the provider. */
  projectId: string
  projectName: string
  accountId: string | null
  /** PR #22 scope every observation in this bundle belongs to. */
  scope: DeploymentScope
  connection: DeploymentConnection
  observations: DeploymentObservation[]
  /** Deployment id of the provider-established current production
   * pointer (`targets.production`), or null when the provider did
   * not establish one. Null never means "latest ready". */
  currentProductionDeploymentId: string | null
  productionPointer: 'provider-established' | 'unknown'
  /** True when anything needed for a complete picture was missing,
   * malformed, out of scope, or beyond the fetched page. The two
   * kinds below distinguish truncated deployment *history* (older
   * deployments unobserved; the current pointer can still be
   * established) from incomplete *current* evidence (pointer,
   * identity, or revision provenance not established). */
  incomplete: boolean
  historyTruncated: boolean
  currentEvidenceIncomplete: boolean
  notes: string[]
  observedAt: string
}

const BINDING_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Validate an explicit project/team binding. Returns the value or
 * null; never accepts URLs, paths, whitespace, or traversal. */
export function parseVercelBinding(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!BINDING_RE.test(trimmed) || trimmed.includes('..')) return null
  return trimmed
}

export const vercelScope = (
  binding: VercelBinding,
  projectId: string,
): DeploymentScope => ({
  provider: 'vercel',
  project: projectId,
  target: binding.team ?? 'personal-account',
})

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null

/** Vercel readyState/state → contract state. Unrecognized or missing
 * is unknown, never ready. BLOCKED (never built) is not a build
 * failure claim either — unknown. */
export function mapVercelState(value: unknown): DeploymentState {
  switch (typeof value === 'string' ? value.toUpperCase() : '') {
    case 'READY':
      return 'ready'
    case 'BUILDING':
    case 'INITIALIZING':
      return 'building'
    case 'QUEUED':
      return 'queued'
    case 'ERROR':
      return 'failed'
    case 'CANCELED':
    case 'CANCELLED':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

/** Vercel target → contract environment. Null/'preview' is preview;
 * a missing target field is an explicit unknown custom target —
 * never silently production (or preview). */
export function mapVercelEnvironment(
  target: unknown,
  present: boolean,
): DeploymentEnvironment {
  if (!present) return canonicalEnvironment('custom', 'unknown-target')
  if (target === null) return canonicalEnvironment('preview')
  const name = str(target)?.toLowerCase()
  if (name === 'production') return canonicalEnvironment('production')
  if (name === 'preview') return canonicalEnvironment('preview')
  if (name === 'staging') return canonicalEnvironment('staging')
  if (name) return canonicalEnvironment('custom', name.slice(0, 64))
  return canonicalEnvironment('custom', 'unknown-target')
}

const SHA_KEYS = [
  'githubCommitSha',
  'gitlabCommitSha',
  'bitbucketCommitSha',
  'gitCommitSha',
] as const
const REF_KEYS = [
  'githubCommitRef',
  'gitlabCommitRef',
  'bitbucketCommitRef',
  'gitCommitRef',
] as const

export type VercelGitLink = {
  type: string
  repoId: string | null
  org: string | null
  repo: string | null
}

/** The project's linked Git repository identity (project.link), or
 * null when the project is not Git-linked. This is the independent
 * repository identity a deployment git source must match. */
export function vercelGitLink(project: unknown): VercelGitLink | null {
  if (!isRecord(project) || !isRecord(project.link)) return null
  const link = project.link
  const type = str(link.type)?.toLowerCase()
  if (!type || !['github', 'gitlab', 'bitbucket'].includes(type)) return null
  const repoId =
    typeof link.repoId === 'number' || typeof link.repoId === 'string'
      ? String(link.repoId)
      : null
  const org = str(link.org)
  const repo = str(link.repo)
  // Repository identity must be provable: a name-only link
  // (org/repo without repoId) cannot be matched against a
  // deployment gitSource repoId, so it establishes nothing
  // (Dot PR #23 round 2 P2) — correlation stays unknown.
  if (!repoId || repoId === '0') return null
  return { type, repoId, org, repo }
}

/**
 * Verified source revision for one deployment (Dot PR #23 P1).
 * Deployment `meta` is caller-settable, so a meta SHA alone proves
 * nothing. The SHA counts only when the deployment's provider
 * `gitSource` matches the project's linked repository (same type;
 * same repoId when both are present; org/repo identity present on
 * the link) and its full SHA agrees with any meta SHA. Otherwise
 * sha is null and `unverifiedMetaSha` reports what was claimed.
 */
export function vercelSourceRevision(
  deployment: Record<string, unknown>,
  link: VercelGitLink | null,
): {
  sha: string | null
  branch: string | null
  conflict: boolean
  unverifiedMetaSha: string | null
} {
  const meta = isRecord(deployment.meta) ? deployment.meta : null
  const metaShas = new Set<string>()
  if (meta)
    for (const key of SHA_KEYS) {
      const value = meta[key]
      if (isFullSha(value)) metaShas.add(value.toLowerCase())
    }
  const metaBranch = meta
    ? REF_KEYS.map((key) => str(meta[key])).find(Boolean)?.slice(0, 255) ?? null
    : null
  const gitSource = isRecord(deployment.gitSource)
    ? deployment.gitSource
    : null
  const gitSha = gitSource && isFullSha(gitSource.sha)
    ? gitSource.sha.toLowerCase()
    : null
  const gitBranch = gitSource ? str(gitSource.ref)?.slice(0, 255) ?? null : null
  const branch = gitBranch ?? metaBranch
  const conflict =
    metaShas.size > 1 ||
    (gitSha !== null && metaShas.size === 1 && !metaShas.has(gitSha))
  if (conflict)
    return { sha: null, branch, conflict: true, unverifiedMetaSha: null }
  const gitRepoId =
    gitSource &&
    (typeof gitSource.repoId === 'number' ||
      typeof gitSource.repoId === 'string')
      ? String(gitSource.repoId)
      : null
  const gitType = gitSource ? str(gitSource.type)?.toLowerCase() : null
  const verified =
    link !== null &&
    gitSource !== null &&
    gitSha !== null &&
    gitType === link.type &&
    // Repository identity must actually match: nonempty repoIds on
    // BOTH sides, exactly equal. Anything else is unproven.
    link.repoId !== null &&
    gitRepoId !== null &&
    gitRepoId === link.repoId
  if (verified)
    return { sha: gitSha, branch, conflict: false, unverifiedMetaSha: null }
  return {
    sha: null,
    branch,
    conflict: false,
    unverifiedMetaSha: metaShas.size === 1 ? [...metaShas][0] : gitSha,
  }
}

/** Safe external link: the provider inspector URL only when it is
 * https on vercel.com without credentials/query/fragment; else the
 * deployment hostname as https. Anything else is null. */
export function safeVercelUrl(deployment: Record<string, unknown>): string | null {
  const inspector = str(deployment.inspectorUrl)
  if (inspector) {
    try {
      const url = new URL(inspector)
      if (
        url.protocol === 'https:' &&
        url.hostname === 'vercel.com' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
        return url.toString()
    } catch {
      /* fall through to hostname */
    }
  }
  const host = str(deployment.url)
  if (host && /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}$/.test(host) && !host.includes('..'))
    return `https://${host.toLowerCase()}`
  return null
}

const isoOf = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  if (typeof value === 'string' && value.includes('T') && !Number.isNaN(Date.parse(value)))
    return new Date(value).toISOString()
  return null
}

const deploymentIdOf = (d: Record<string, unknown>): string | null =>
  str(d.uid) ?? str(d.id)

/**
 * Map a Vercel project object + deployments list payload into the
 * PR #22 observation bundle. Pure: the bridge supplies the payloads
 * and the live session; this decides nothing beyond the mapping
 * rules above. Throws only when the project identity does not match
 * the operator binding (evidence for another project must never be
 * minted); everything else degrades to incomplete/unknown.
 */
export function mapVercelObservation(input: {
  binding: VercelBinding
  project: unknown
  deploymentsPayload: unknown
  sessionId: string
  connectedAt: string
  observedAt: string
}): VercelObservationBundle {
  const { binding, sessionId, connectedAt, observedAt } = input
  if (!isRecord(input.project))
    throw new Error('Vercel returned a malformed project — treated as no evidence')
  const project = input.project
  const projectId = str(project.id)
  const projectName = str(project.name)
  if (!projectId || !projectName)
    throw new Error('Vercel project identity is missing — treated as no evidence')
  if (
    binding.project !== projectId &&
    binding.project.toLowerCase() !== projectName.toLowerCase()
  )
    throw new Error('Vercel project identity did not match the operator binding')
  const accountId = str(project.accountId)
  if (
    binding.team?.startsWith('team_') &&
    accountId &&
    accountId !== binding.team
  )
    throw new Error('Vercel project account did not match the bound team')

  const notes: string[] = []
  let historyTruncated = false
  let currentEvidenceIncomplete = false
  const scope = vercelScope(binding, projectId)
  const gitLink = vercelGitLink(project)
  if (!gitLink)
    notes.push(
      'Project has no linked Git repository identity — deployment revision metadata is unverified and cannot establish exact delivery.',
    )

  // Provider-established current production pointer. Only a record
  // with a deployment identity counts; null/absent/malformed means
  // the provider did not establish one — never infer latest ready.
  const targets = isRecord(project.targets) ? project.targets : null
  const pointerRaw = targets ? targets.production : undefined
  const pointer =
    isRecord(pointerRaw) && deploymentIdOf(pointerRaw) ? pointerRaw : null
  const pointerId = pointer ? deploymentIdOf(pointer) : null
  if (!pointerId) {
    currentEvidenceIncomplete = true
    notes.push(
      'Vercel did not establish a current production deployment (no targets.production pointer) — serving is unknown, not inferred from the latest ready deployment.',
    )
  }

  // Deployments list. A malformed payload is incomplete evidence
  // with zero observations, never a guessed empty success — except
  // the pointer deployment itself, which the project object proves.
  let rawList: unknown[] = []
  if (
    isRecord(input.deploymentsPayload) &&
    Array.isArray(input.deploymentsPayload.deployments)
  ) {
    rawList = input.deploymentsPayload.deployments
    const pagination = isRecord(input.deploymentsPayload.pagination)
      ? input.deploymentsPayload.pagination
      : null
    if (pagination && pagination.next !== null && pagination.next !== undefined) {
      historyTruncated = true
      notes.push(
        'More deployments exist beyond the fetched page — the list is incomplete; older deployments were not observed.',
      )
    }
  } else {
    currentEvidenceIncomplete = true
    notes.push('Vercel deployments list was malformed — treated as incomplete, not as zero deployments.')
  }

  const toObservation = (
    d: Record<string, unknown>,
  ): DeploymentObservation | null => {
    const deploymentId = deploymentIdOf(d)
    if (!deploymentId) return null
    const environment = mapVercelEnvironment(d.target, 'target' in d)
    const state = mapVercelState(d.readyState ?? d.state)
    const revision = vercelSourceRevision(d, gitLink)
    if (revision.conflict) {
      if (deploymentId === pointerId) currentEvidenceIncomplete = true
      notes.push(
        `Deployment ${deploymentId} carries conflicting source-revision metadata — correlation unknown.`,
      )
    } else if (!revision.sha && revision.unverifiedMetaSha) {
      if (deploymentId === pointerId) currentEvidenceIncomplete = true
      notes.push(
        `Deployment ${deploymentId} claims revision ${revision.unverifiedMetaSha.slice(0, 7)} in caller-settable metadata without a verified Git source matching the linked repository — unverified, correlation unknown, never exact delivery.`,
      )
    } else if (!revision.sha) {
      if (deploymentId === pointerId) currentEvidenceIncomplete = true
      notes.push(
        `Deployment ${deploymentId} has no verified full source revision — correlation unknown.`,
      )
    }
    const isPointer = pointerId !== null && deploymentId === pointerId
    // Serving: pointer + ready + production = current. A pointer
    // that is not ready cannot be claimed serving (contract), and
    // every other deployment is not-serving only when a pointer was
    // established; otherwise unknown.
    const serving: DeploymentObservation['serving'] =
      isPointer && environment.kind === 'production' && state === 'ready'
        ? 'current'
        : pointerId !== null && environment.kind === 'production'
          ? 'not-serving'
          : 'unknown'
    if (isPointer && serving !== 'current') {
      currentEvidenceIncomplete = true
      notes.push(
        `Current production pointer ${deploymentId} is not a ready production deployment in this payload — serving unknown.`,
      )
    }
    return {
      scope,
      sessionId,
      deploymentId,
      environment,
      state,
      sourceRevision: { sha: revision.sha, branch: revision.branch },
      serving,
      // Why it serves (deployment vs rollback vs promotion) is not
      // established by the pointer alone — never inferred.
      servingReason: 'unknown',
      supersededByDeploymentId: null,
      lineage: null,
      url: safeVercelUrl(d),
      createdAt: isoOf(d.createdAt ?? d.created),
      updatedAt: isoOf(d.updatedAt),
      observedAt,
    }
  }

  const observations: DeploymentObservation[] = []
  const seen = new Set<string>()
  for (const entry of rawList.slice(0, 20)) {
    if (!isRecord(entry)) {
      historyTruncated = true
      notes.push('A malformed deployment entry was skipped — list incomplete.')
      continue
    }
    // Out-of-scope entries (another project) are excluded, counted
    // via the incomplete flag, never used as evidence here.
    const entryProject = str(entry.projectId)
    if (entryProject && entryProject !== projectId) {
      historyTruncated = true
      notes.push('A deployment from another project was excluded — not evidence for the bound project.')
      continue
    }
    const observation = toObservation(entry)
    if (!observation) {
      historyTruncated = true
      notes.push('A deployment without identity was skipped — list incomplete.')
      continue
    }
    const key = JSON.stringify(observation)
    if (seen.has(key)) continue
    seen.add(key)
    observations.push(observation)
  }
  if (rawList.length > 20) {
    historyTruncated = true
    notes.push('Deployment list exceeded the observation cap — list incomplete.')
  }
  // The pointer deployment may fall outside the fetched page; the
  // project object itself is provider evidence for it, so include it
  // (its target is production by construction of the pointer).
  if (pointer && pointerId && !observations.some((o) => o.deploymentId === pointerId)) {
    const observation = toObservation({ target: 'production', ...pointer })
    if (observation) observations.push(observation)
    else currentEvidenceIncomplete = true
  }
  if (observations.length === 0)
    notes.push('No deployments were observed for the bound project.')

  // Newest first for display; reduction in the PR #22 contract does
  // not depend on order.
  observations.sort((a, b) =>
    (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
  )

  return {
    provider: 'vercel',
    binding,
    projectId,
    projectName,
    accountId,
    scope,
    connection: { state: 'connected', sessionId, connectedAt },
    observations,
    currentProductionDeploymentId: pointerId,
    productionPointer: pointerId ? 'provider-established' : 'unknown',
    incomplete: historyTruncated || currentEvidenceIncomplete,
    historyTruncated,
    currentEvidenceIncomplete,
    notes: [...new Set(notes)].slice(0, 12),
    observedAt,
  }
}

/** Strict shape check for a bridge bundle before the workspace
 * renders it as evidence. Malformed or internally inconsistent =
 * no evidence, never reinterpreted. */
export function validateVercelBundle(
  value: unknown,
): VercelObservationBundle | null {
  if (!isRecord(value) || value.provider !== 'vercel') return null
  const binding = value.binding
  if (!isRecord(binding)) return null
  const project = parseVercelBinding(binding.project)
  const team =
    binding.team === null ? null : parseVercelBinding(binding.team)
  if (!project || (binding.team !== null && !team)) return null
  if (!str(value.projectId) || !str(value.projectName)) return null
  if (value.accountId !== null && !str(value.accountId)) return null
  const scope = value.scope
  if (!isRecord(scope)) return null
  const expectedScope = vercelScope(
    { project, team },
    value.projectId as string,
  )
  if (
    scope.provider !== 'vercel' ||
    scope.project !== expectedScope.project ||
    scope.target !== expectedScope.target
  )
    return null
  const connection = value.connection
  if (!isRecord(connection)) return null
  if (
    connection.state !== 'connected' ||
    !str(connection.sessionId) ||
    typeof connection.connectedAt !== 'string' ||
    Number.isNaN(Date.parse(connection.connectedAt))
  )
    return null
  if (
    typeof value.observedAt !== 'string' ||
    Number.isNaN(Date.parse(value.observedAt)) ||
    Date.parse(value.observedAt) < Date.parse(connection.connectedAt as string)
  )
    return null
  if (!Array.isArray(value.observations) || value.observations.length > 21)
    return null
  for (const observation of value.observations) {
    if (!isDeploymentObservation(observation)) return null
    if (!scopesMatch(observation.scope, expectedScope)) return null
    if (observation.sessionId !== connection.sessionId) return null
    if (observation.observedAt !== value.observedAt) return null
    // External links from this connector are inspector/deployment
    // URLs only — never arbitrary provider-supplied destinations.
    if (observation.url !== null) {
      try {
        const url = new URL(observation.url)
        if (url.protocol !== 'https:' || url.username || url.password)
          return null
      } catch {
        return null
      }
    }
  }
  const pointerId = value.currentProductionDeploymentId
  if (pointerId !== null && !str(pointerId)) return null
  if (
    value.productionPointer !==
    (pointerId ? 'provider-established' : 'unknown')
  )
    return null
  const current = (value.observations as DeploymentObservation[]).filter(
    (o) => o.serving === 'current',
  )
  // A current claim exists only as the established pointer, and an
  // established pointer that is ready/production must be present.
  if (current.some((o) => o.deploymentId !== pointerId)) return null
  if (current.length > 1) return null
  if (!pointerId && current.length > 0) return null
  if (
    typeof value.incomplete !== 'boolean' ||
    typeof value.historyTruncated !== 'boolean' ||
    typeof value.currentEvidenceIncomplete !== 'boolean' ||
    value.incomplete !==
      (value.historyTruncated || value.currentEvidenceIncomplete)
  )
    return null
  if (
    !Array.isArray(value.notes) ||
    value.notes.length > 12 ||
    !value.notes.every((n) => typeof n === 'string' && n.length <= 400)
  )
    return null
  return value as unknown as VercelObservationBundle
}

/** Disconnect/revocation/failed refresh transition (Dot PR #23 P2):
 * a connected bundle becomes stale history; anything else is
 * unchanged. Pure so the workspace failure paths are testable. */
export function markVercelStale(
  connection: DeploymentConnection,
): DeploymentConnection {
  return connection.state === 'connected'
    ? { ...connection, state: 'disconnected' }
    : connection
}

/** Milliseconds until a connected bundle's observations leave the
 * PR #22 freshness TTL, or null when no expiry timer is needed
 * (not connected / already stale). The workspace arms a timer for
 * this delay so the verdict re-renders at expiry even when idle,
 * instead of waiting for an incidental render (Dot PR #23 P2). */
export function vercelExpiryDelayMs(
  bundle: VercelObservationBundle | null,
  connection: DeploymentConnection,
  nowMs: number,
  freshnessMs: number,
): number | null {
  if (!bundle || connection.state !== 'connected') return null
  const observed = Date.parse(bundle.observedAt)
  if (Number.isNaN(observed)) return null
  const delay = observed + freshnessMs - nowMs
  return delay > 0 ? delay + 1 : 0
}

// Release metadata (M2 final slice): a recorded release binds the exact
// evidence that passed the gate at record time — commit, ctx, evidence
// label, preview-probe status, timestamp. No deploy connector exists:
// recording a release is local metadata, never a hosted deployment.
// Legacy/sample rows (no metadata) stay honestly labeled Simulated.
// A recorded label is a historical claim from record time — imported
// records are unverified provenance, never re-observed evidence.

import {
  matchResultToRepo,
  type DiffSummary,
  resultId,
  type EvidenceLabel,
  type ExpectedRunBinding,
  type RepoState,
} from './bridge-evidence'
import { previewEvidence, type PreviewProbe } from './preview-probe'
import type { ImportedResult } from './result-import'

/** Sanitized preview status only: the raw loopback URL is a local-only
 * detail of the Testing session and is never stored or exported. */
export type ReleasePreview = {
  label: 'Preview reachable' | 'Preview offline' | 'Not probed'
  status: number | null
  checkedAt: string | null
  repoHead: string | null
}

export type ReleaseMetadata = {
  /** Discriminator: only rows with this are evidence-backed records. */
  source: 'evidence'
  /** Stable record identity, independent of version allocation. */
  id: string
  project: string
  branch: string
  /** Handoff ctx the recorded run answered; null = manual, no result. */
  ctxId: string | null
  /** Exact exported run the recorded result answered; null = manual/legacy. */
  runId?: string | null
  commit: { sha: string; branch: string | null } | null
  agent: string | null
  resultStatus: string | null
  evidenceLabel: EvidenceLabel
  /** True when the strict bridge gate governed this release. */
  repoMatchRequired: boolean
  preview: ReleasePreview
  recordedAt: string
}

export type Release = {
  version: string
  env: string
  date: string
  metadata?: ReleaseMetadata
}

export const isRecordedRelease = (
  release: Release,
): release is Release & { metadata: ReleaseMetadata } =>
  release.metadata?.source === 'evidence'

/** Label shown per release row: recorded rows carry their gate-time
 * evidence label (a historical claim); legacy/sample rows are
 * Simulated, never upgraded. */
export const releaseLabel = (release: Release): string =>
  isRecordedRelease(release) ? release.metadata.evidenceLabel : 'Simulated'

/** Currency is derived from the recorded identity, never a bare
 * published flag: a Staging record stays historical when the selector
 * moves to Production, and branch/spec (ctx) drift does the same.
 * Legacy/simulated rows are history only. Latest matching record wins. */
export function currentRecordedRelease(
  releases: Release[],
  identity: { env: string; branch: string; ctxId: string; runId?: string | null; commitSha?: string | null },
): (Release & { metadata: ReleaseMetadata }) | null {
  for (const release of releases) {
    if (!isRecordedRelease(release)) continue
    if (release.env !== identity.env) continue
    if (release.metadata.branch !== identity.branch) continue
    // Manual records (ctxId null) bind no spec run; they cannot prove
    // the current spec was released.
    if (release.metadata.ctxId !== identity.ctxId) continue
    // Same-spec renewal supersedes: an active newer run (or a different
    // accepted revision) makes the prior record historical.
    // Exact nullable equality: undefined = legacy caller, no constraint;
    // explicit null (uncommitted accepted result) must match exactly.
    if (identity.runId !== undefined && (release.metadata.runId ?? null) !== identity.runId) continue
    if (identity.commitSha !== undefined && (release.metadata.commit?.sha ?? null) !== identity.commitSha) continue
    return release
  }
  return null
}

const recordId = (seed: string) => {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `rel-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

/** Collision-safe version: one past the highest v0.4.N already in
 * history (imported/edited rows included), never length-derived. */
export function nextReleaseVersion(releases: Release[]): string {
  let max = 0
  for (const r of releases) {
    const m = /^v0\.4\.(\d+)$/.exec(r.version)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `v0.4.${max + 1}`
}

export function createReleaseRecord(input: {
  version: string
  env: string
  project: string
  branch: string
  result: ImportedResult | null
  evidenceLabel: EvidenceLabel
  repoMatchRequired: boolean
  previewProbe: PreviewProbe | null
  repoHead: string | null
  now?: Date
}): Release {
  const now = input.now ?? new Date()
  // Label derives from the eligible captured result: no result (e.g.
  // expired run dropped at click) can only claim Simulated, whatever
  // the bridge label said — own records must pass own validation.
  const evidenceLabel: EvidenceLabel = !input.result
    ? 'Simulated'
    : input.evidenceLabel === 'Repo matched'
      ? 'Repo matched'
      : 'Agent reported'
  const probe = input.previewProbe
  const previewLabel = previewEvidence({
    probe,
    repoHead: input.repoHead,
    evidenceLabel,
  }).label
  const preview: ReleasePreview = {
    label: previewLabel,
    // A downgraded/stale probe must not keep showing its old HTTP status.
    status: previewLabel === 'Not probed' ? null : probe?.status ?? null,
    checkedAt: previewLabel === 'Not probed' ? null : probe?.checkedAt ?? null,
    repoHead: previewLabel === 'Not probed' ? null : probe?.repoHead ?? null,
  }
  const recordedAt = now.toISOString()
  return {
    version: input.version,
    env: input.env,
    date: recordedAt.slice(0, 10),
    metadata: {
      source: 'evidence',
      id: recordId(
        [input.project, input.version, input.result?.ctxId ?? '', recordedAt].join('|'),
      ),
      project: input.project,
      branch: input.branch,
      ctxId: input.result?.ctxId ?? null,
      runId: input.result?.schemaVersion === 3 ? input.result.run.runId : null,
      commit: input.result?.commit
        ? { sha: input.result.commit.sha, branch: input.result.commit.branch ?? null }
        : null,
      agent: input.result?.agent.name ?? null,
      resultStatus: input.result?.status ?? null,
      evidenceLabel,
      repoMatchRequired: input.result ? input.repoMatchRequired : false,
      preview,
      recordedAt,
    },
  }
}

/** Identity captured at the user's Publish click. Completion records
 * exactly this — or aborts on drift — never whatever mutable state
 * happens to be current when the timer fires. */
/** Owner token for one Workspace mount (one project). Project switch
 * remounts Workspace; unmount invalidates the token so a delayed
 * publish continuation can never persist release/approval state for
 * the old project after the switch. */
export type PublishOwner = { project: string; cancelled: boolean }
export const createPublishOwner = (project: string): PublishOwner => ({
  project,
  cancelled: false,
})
export const invalidatePublishOwner = (owner: PublishOwner) => {
  owner.cancelled = true
}
/** Effect lifecycle for the owner token. StrictMode dev runs
 * setup/cleanup/setup on the same mount: each setup installs a FRESH
 * owner (never resurrects the cancelled one), cleanup invalidates
 * only its own setup's owner — a request captured under a previous
 * setup stays cancelled, Publish after replay uses the fresh owner. */
export function setupPublishOwner(
  holder: { current: PublishOwner },
  project: string,
): () => void {
  const owner = createPublishOwner(project)
  holder.current = owner
  return () => invalidatePublishOwner(owner)
}

export type PublishRequest = {
  owner?: PublishOwner
  project: string
  env: string
  branch: string
  ctxId: string
  result: ImportedResult | null
  resultId: string | null
  evidenceLabel: EvidenceLabel
  repoMatchRequired: boolean
  previewProbe: PreviewProbe | null
  deployReady: boolean
  /** Active exported run at click time (null = none). Exporting a newer
   * run during the publish await supersedes the captured result and
   * must abort the record, even for the same spec ctx. */
  activeRunId?: string | null
  /** Binding recorded at export/pin time; the fresh repo observation
   * must match it (base + repository), not just the result's claims. */
  expectedBinding?: ExpectedRunBinding
}

export const capturePublishRequest = (input: {
  owner?: PublishOwner
  project: string
  env: string
  branch: string
  ctxId: string
  result: ImportedResult | null
  evidenceLabel: EvidenceLabel
  repoMatchRequired: boolean
  previewProbe: PreviewProbe | null
  deployReady: boolean
  activeRunId?: string | null
  expectedBinding?: ExpectedRunBinding
}): PublishRequest => ({
  ...input,
  evidenceLabel: !input.result
    ? 'Simulated'
    : input.evidenceLabel === 'Repo matched'
      ? 'Repo matched'
      : 'Agent reported',
  repoMatchRequired: input.result ? input.repoMatchRequired : false,
  resultId: input.result ? resultId(input.result) : null,
})

/** Completion decision for the real record flow:
 * - identity drift (project/env/branch/ctx/run changed since click) aborts;
 * - gate must have been ready at click;
 * - strict records require a FRESH repo observation matching the
 *   captured run — a cached label is never enough. */
export function decideRecordRelease(input: {
  request: PublishRequest
  current: { project: string; env: string; branch: string; ctxId: string; resultId: string | null; deployReady: boolean; repoMatchRequired: boolean; activeRunId?: string | null }
  freshRepo: RepoState | null
  /** Fresh observed run diff for the captured result (PR #17 S1b).
   * Strict records fail closed when it is unavailable (null): the
   * reported changed files must re-verify at record time, not only
   * when the pin was earned. */
  freshDiff: DiffSummary | null
}): { ok: true; evidenceLabel: EvidenceLabel } | { ok: false; reason: string } {
  const { request, current } = input
  if (request.owner && (request.owner.cancelled || request.owner.project !== request.project))
    return { ok: false, reason: 'publish owner unmounted (project switched)' }
  if (!request.deployReady)
    return { ok: false, reason: 'release gate was not ready at publish click' }
  // Re-read after any await: current full gate + strict mode must still
  // hold immediately before persisting (manual->strict drift aborts).
  if (!current.deployReady)
    return { ok: false, reason: 'release gate is no longer ready' }
  if (current.repoMatchRequired !== request.repoMatchRequired)
    return { ok: false, reason: 'evidence mode changed since publish click' }
  if (
    current.project !== request.project ||
    current.env !== request.env ||
    current.branch !== request.branch ||
    current.ctxId !== request.ctxId ||
    current.resultId !== request.resultId ||
    (request.activeRunId !== undefined &&
      current.activeRunId !== request.activeRunId)
  )
    return {
      ok: false,
      reason: 'project, environment, branch, or run changed since publish click',
    }
  if (request.repoMatchRequired) {
    if (!input.freshRepo || !request.result)
      return {
        ok: false,
        reason: 'strict release needs a fresh bridge observation of the captured run',
      }
    const freshMatch = matchResultToRepo(
      request.result,
      input.freshRepo,
      request.expectedBinding,
      input.freshDiff,
    )
    if (!freshMatch.matched)
      return {
        ok: false,
        reason: 'fresh repo observation no longer matches the captured run',
      }
    // Strict release requires COMPLETE path verification (Dot PR #17
    // P2): a truncated diff checked by visible subset + count only
    // may hold a partial match, but it is not re-verified evidence
    // and must not record a strict Repo matched release.
    if (freshMatch.pathVerification !== 'complete')
      return {
        ok: false,
        reason: `strict release held: reported changed files were verified by ${freshMatch.pathVerification} only, not completely against the observed run diff`,
      }
    return { ok: true, evidenceLabel: 'Repo matched' }
  }
  return { ok: true, evidenceLabel: request.evidenceLabel }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isIso = (v: unknown): v is string =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) && v.includes('T')
const isSha = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v)

/** Full field + cross-field validation for stored/imported metadata.
 * A Repo matched claim without commit/ctx, a Simulated claim carrying
 * a run, or a preview label without its status/timestamp is rejected —
 * partial metadata must not mint an evidence-backed record. */
export function validateReleaseMetadata(value: unknown): boolean { // runId optional for legacy records
  if (!isRecord(value) || value.source !== 'evidence') return false
  if (
    typeof value.id !== 'string' || !value.id ||
    typeof value.project !== 'string' || !value.project ||
    typeof value.branch !== 'string' || !value.branch ||
    typeof value.repoMatchRequired !== 'boolean' ||
    !isIso(value.recordedAt)
  )
    return false
  if (value.runId !== undefined && value.runId !== null && (typeof value.runId !== 'string' || !value.runId)) return false
  const label = value.evidenceLabel
  if (!['Simulated', 'Agent reported', 'Repo matched'].includes(label as string))
    return false
  const ctxOk = typeof value.ctxId === 'string' && /^ctx-[0-9a-f]{8}$/.test(value.ctxId)
  const commitOk =
    isRecord(value.commit) &&
    isSha(value.commit.sha) &&
    (value.commit.branch === null || typeof value.commit.branch === 'string')
  if (label === 'Repo matched') {
    if (!ctxOk || !commitOk || value.repoMatchRequired !== true) return false
    if (typeof value.agent !== 'string' || !value.agent) return false
    if (value.resultStatus !== 'completed') return false
  } else if (label === 'Agent reported') {
    if (!ctxOk || typeof value.agent !== 'string' || !value.agent) return false
    if (!(value.commit === null || commitOk)) return false
    if (typeof value.resultStatus !== 'string' || !value.resultStatus) return false
  } else {
    // Simulated = manual record: no run identity may be claimed.
    if (value.ctxId !== null || value.commit !== null) return false
    if (value.runId !== undefined && value.runId !== null) return false
    if (value.agent !== null || value.resultStatus !== null) return false
    if (value.repoMatchRequired !== false) return false
  }
  const p = value.preview
  if (!isRecord(p) || 'url' in p) return false
  if (p.label === 'Preview reachable') {
    if (typeof p.status !== 'number' || p.status < 200 || p.status >= 300)
      return false
    if (!isIso(p.checkedAt) || !isSha(p.repoHead)) return false
  } else if (p.label === 'Preview offline') {
    if (!(p.status === null || (typeof p.status === 'number' && (p.status < 200 || p.status >= 300))))
      return false
    if (!isIso(p.checkedAt)) return false
    if (!(p.repoHead === null || isSha(p.repoHead))) return false
  } else if (p.label === 'Not probed') {
    if (p.status !== null || p.checkedAt !== null || p.repoHead !== null)
      return false
  } else return false
  return true
}

export const RELEASE_EXPORT_SCHEMA = 'bikinpakeai-release-metadata.v1'

/** Exportable JSON: recorded releases with full metadata (no preview
 * URL — sanitized status only); sample/legacy rows listed separately
 * and labeled Simulated, never mixed in. Recorded labels are
 * historical claims from record time, not current observations. */
export function exportReleaseMetadata(project: string, releases: Release[]) {
  return {
    schema: RELEASE_EXPORT_SCHEMA,
    project,
    exportedAt: new Date().toISOString(),
    note: 'Local release records only — no deployment provider is connected. Evidence labels are historical claims from record time, not re-observed.',
    releases: releases.filter(isRecordedRelease).map((r) => ({
      version: r.version,
      env: r.env,
      ...r.metadata,
    })),
    simulated: releases
      .filter((r) => !isRecordedRelease(r))
      .map((r) => ({ ...r, label: 'Simulated' as const })),
  }
}

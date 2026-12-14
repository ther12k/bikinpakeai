// Release metadata (M2 final slice): a recorded release binds the exact
// evidence that passed the gate at record time — commit, ctx, evidence
// label, preview-probe status, timestamp. No deploy connector exists:
// recording a release is local metadata, never a hosted deployment.
// Legacy/sample rows (no metadata) stay honestly labeled Simulated.

import type { EvidenceLabel } from './bridge-evidence'
import { previewEvidence, type PreviewProbe } from './preview-probe'
import type { ImportedResult } from './result-import'

export type ReleasePreview = {
  label: 'Preview reachable' | 'Preview offline' | 'Not probed'
  url: string | null
  status: number | null
  checkedAt: string | null
  repoHead: string | null
}

export type ReleaseMetadata = {
  /** Discriminator: only rows with this are evidence-backed records. */
  source: 'evidence'
  project: string
  branch: string
  /** Handoff ctx the recorded run answered; null = manual, no result. */
  ctxId: string | null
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
 * evidence label; legacy/sample rows are Simulated, never upgraded. */
export const releaseLabel = (release: Release): string =>
  isRecordedRelease(release) ? release.metadata.evidenceLabel : 'Simulated'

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
  const probe = input.previewProbe
  const preview: ReleasePreview = {
    label: previewEvidence({
      probe,
      repoHead: input.repoHead,
      evidenceLabel: input.evidenceLabel,
    }).label,
    url: probe?.finalUrl ?? null,
    status: probe?.status ?? null,
    checkedAt: probe?.checkedAt ?? null,
    repoHead: probe?.repoHead ?? null,
  }
  return {
    version: input.version,
    env: input.env,
    date: 'Just now',
    metadata: {
      source: 'evidence',
      project: input.project,
      branch: input.branch,
      ctxId: input.result?.ctxId ?? null,
      commit: input.result?.commit
        ? { sha: input.result.commit.sha, branch: input.result.commit.branch ?? null }
        : null,
      agent: input.result?.agent.name ?? null,
      resultStatus: input.result?.status ?? null,
      evidenceLabel: input.evidenceLabel,
      repoMatchRequired: input.repoMatchRequired,
      preview,
      recordedAt: now.toISOString(),
    },
  }
}

/** Gate guard at record time: strict mode records only on a current
 * Repo matched label — the same rule deployReadiness enforces, checked
 * again when the record is written so a mid-publish disconnect or HEAD
 * move cannot mint a strict release on downgraded evidence. */
export const canRecordRelease = (input: {
  repoMatchRequired: boolean
  evidenceLabel: EvidenceLabel
}): boolean =>
  !input.repoMatchRequired || input.evidenceLabel === 'Repo matched'

export const RELEASE_EXPORT_SCHEMA = 'bikinpakeai-release-metadata.v1'

/** Exportable JSON: recorded releases with full metadata; sample/legacy
 * rows are listed separately and labeled Simulated, never mixed in. */
export function exportReleaseMetadata(project: string, releases: Release[]) {
  return {
    schema: RELEASE_EXPORT_SCHEMA,
    project,
    exportedAt: new Date().toISOString(),
    note: 'Local release records only — no deployment provider is connected.',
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

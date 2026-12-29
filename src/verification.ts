// Locally verified runner evidence (M3 PR #19).
//
// A verification record is minted ONLY by the bridge process that ran
// an operator-allowlisted argv command (no shell) in the bound repo.
// It is session evidence: never persisted, never imported, never in
// snapshots/exports — an agent-written or manually imported result
// can therefore never earn "Locally verified". The label additionally
// requires the record to still bind the exact run/head/digests of
// the accepted result and the currently observed clean repository;
// any drift downgrades it immediately.

import { isCommitSha, isDigest, isRunId, sameCommit, type ExportedRunRecord } from './run-contract'
import type { ImportedResult } from './result-import'
import type { RepoState } from './bridge-evidence'

export type VerifyCommand = { id: string; argv: string[] }

export type VerificationOutcome = 'passed' | 'failed' | 'interrupted' | 'unknown'

export type VerificationRecord = {
  commandId: string
  argv: string[]
  outcome: VerificationOutcome
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  cancelled: boolean
  /** Repository state changed while the command ran. */
  drift: boolean
  /** Process-group cleanup could not be verified; the bridge
   * refuses further verification runs until restarted. */
  cleanupUnverified: boolean
  truncated: boolean
  durationMs: number
  startedAt: string
  finishedAt: string
  repoId: string
  branch: string
  head: string
  runId: string
  ctxId: string
  specDigest: string
  handoffDigest: string
  /** Capped output tail (bridge-enforced), for display only. */
  output: string
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Strict shape check of a bridge verification response. Anything
 * malformed is treated as no evidence, never partially trusted. */
export function validateVerificationRecord(
  v: unknown,
): VerificationRecord | null {
  if (!isRecord(v)) return null
  const {
    commandId, argv, outcome, exitCode, signal, timedOut, cancelled,
    drift, cleanupUnverified, truncated, durationMs, startedAt, finishedAt, repoId,
    branch, head, runId, ctxId, specDigest, handoffDigest, output,
  } = v
  if (typeof commandId !== 'string' || !/^[0-9a-f]{16}$/.test(commandId))
    return null
  if (
    !Array.isArray(argv) || argv.length === 0 || argv.length > 32 ||
    !argv.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 512 && !a.includes('\0'))
  )
    return null
  if (!['passed', 'failed', 'interrupted', 'unknown'].includes(outcome as string))
    return null
  if (!(exitCode === null || (Number.isInteger(exitCode) && (exitCode as number) >= 0 && (exitCode as number) <= 255)))
    return null
  if (!(signal === null || (typeof signal === 'string' && signal.length <= 32)))
    return null
  for (const flag of [timedOut, cancelled, drift, cleanupUnverified, truncated])
    if (typeof flag !== 'boolean') return null
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)
    return null
  for (const ts of [startedAt, finishedAt])
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) return null
  if (typeof repoId !== 'string' || !/^[0-9a-f]{16}$/.test(repoId)) return null
  if (typeof branch !== 'string' || branch.length === 0 || branch.length > 256)
    return null
  if (!isCommitSha(head) || (head as string).length !== 40) return null
  if (!isRunId(runId)) return null
  if (typeof ctxId !== 'string' || ctxId.length === 0 || ctxId.length > 128)
    return null
  if (!isDigest(specDigest) || !isDigest(handoffDigest)) return null
  if (typeof output !== 'string' || output.length > 16_384) return null
  // Outcome coherence: passed means exactly exit 0, no signal, no
  // timeout/cancel/drift. A forged incoherent record is no evidence.
  if (
    outcome === 'passed' &&
    (exitCode !== 0 || signal !== null || timedOut || cancelled || drift || cleanupUnverified)
  )
    return null
  return v as unknown as VerificationRecord
}

export type LocalVerification = {
  verified: boolean
  /** Why not, when a record exists but does not currently verify. */
  reason: string | null
}

/** "Locally verified" is earned only while every binding still
 * holds: passed outcome, exact run/digests of the accepted v3
 * result and the active export, and the bridge currently observing
 * the same repository, clean, at the verified head. */
export function locallyVerified(input: {
  record: VerificationRecord | null
  repo: RepoState | null
  result: ImportedResult | null
  activeRun: ExportedRunRecord | null
  currentCtxId?: string
}): LocalVerification {
  const { record, repo, result, activeRun, currentCtxId } = input
  if (!record) return { verified: false, reason: null }
  const no = (reason: string): LocalVerification => ({ verified: false, reason })
  if (record.outcome !== 'passed')
    return no(`verification ${record.outcome}`)
  if (!result || result.schemaVersion !== 3)
    return no('no accepted v3 result for this verification')
  if (record.runId !== result.run.runId)
    return no('verification is for a different run')
  if (
    record.specDigest !== result.run.specDigest ||
    record.handoffDigest !== result.run.handoffDigest
  )
    return no('verification digests do not match the accepted result')
  if (record.ctxId !== result.ctxId)
    return no('verification is for a different spec')
  if (currentCtxId && record.ctxId !== currentCtxId)
    return no('spec changed since verification')
  if (!activeRun || activeRun.runId !== record.runId)
    return no('verification run is not the active exported run')
  if (
    activeRun.specDigest !== record.specDigest ||
    activeRun.handoffDigest !== record.handoffDigest
  )
    return no('verification digests do not match the active export')
  // Repository-bound qualification (Astra slice 2 P2): the verified
  // checkout must be the repository recorded at export. Another
  // checkout at the same commit (same HEAD, same digests) is a
  // different repository and never qualifies; an export that recorded
  // no repository identity cannot be checked, so it cannot qualify
  // either — re-export while the bridge is connected to record it.
  if (!activeRun.repositoryId)
    return no(
      'exported run recorded no repository identity — locally verified requires re-export while the bridge is connected',
    )
  if (record.repoId !== activeRun.repositoryId)
    return no(
      'verified repository is not the repository recorded at export (wrong checkout)',
    )
  if (!result.commit || !sameCommit(result.commit.sha, record.head))
    return no('verified head is not the reported commit')
  if (!repo) return no('bridge disconnected — verification is stale')
  if (repo.repoId !== record.repoId)
    return no('connected repository differs from the verified repository')
  if (repo.repoId !== activeRun.repositoryId)
    return no(
      'connected repository is not the repository recorded at export (wrong checkout)',
    )
  if (repo.head !== record.head)
    return no('HEAD moved since verification')
  if (repo.dirty)
    return no('working tree changed since verification')
  return { verified: true, reason: null }
}

/** Why selected-command verification cannot qualify right now, before
 * anything runs: the live checkout must be the repository recorded at
 * export. Null = no repository block (other gates still apply). */
export function verificationRepoBlock(input: {
  repo: RepoState | null
  activeRun: ExportedRunRecord | null
}): string | null {
  if (!input.repo || !input.activeRun) return null
  if (!input.activeRun.repositoryId)
    return 'The exported run recorded no repository identity, so local verification cannot qualify. Re-export the handoff while the bridge is connected to the intended repository, then import that run result.'
  if (input.repo.repoId !== input.activeRun.repositoryId)
    return 'Connected repository is not the repository recorded at export (wrong checkout, even at the same commit) — local verification is not qualified here. Connect the bridge to the exported repository.'
  return null
}

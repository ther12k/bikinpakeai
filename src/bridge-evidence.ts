// Evidence labels + connection pinning (M2 PR #9, docs/EVIDENCE-MODEL.md).
// Pure logic: the bridge observes repo state, this module decides what
// label the imported result may carry. "Repo matched" is an observation
// pinned to a repo/branch/HEAD/tree at a moment — disconnect, HEAD move,
// branch switch, or a changed dirty set downgrades to "Agent reported".

import type { ImportedResult } from './result-import'
import {
  isDigest,
  isNullableCommit,
  isRunId,
  type RunProvenance,
} from './run-contract'

export type { RunProvenance }

export type RepoChangedFile = { path: string; status: string }

export type DiffFile = {
  path: string
  additions: number | null
  deletions: number | null
  binary: boolean
}

/** Bridge-observed git diff summary (numstat, capped file list). */
export type DiffSummary = {
  files: DiffFile[]
  totalFiles: number
  additions: number
  deletions: number
  truncated: boolean
}

/** Metadata for the one allowlisted result file at the repo root. */
export type ResultFileMeta = {
  name: string
  exists: boolean
  size: number
  mtimeMs: number
  sha256: string | null
  tooLarge: boolean
  refused?: string
}

export type RepoState = {
  /** Repository root directory name (not the full path). */
  repoName: string
  /** Canonical root fingerprint reported by the bridge. */
  repoId: string
  branch: string
  head: string
  dirty: boolean
  changedFiles: RepoChangedFile[]
  /** Observed working-tree diff vs HEAD (slice 2 bridges). */
  diff?: DiffSummary
  /** Watched result file metadata (slice 2 bridges). */
  resultFile?: ResultFileMeta
  resultVersion?: number
  observedAt: string
}

export type EvidenceLabel = 'Simulated' | 'Agent reported' | 'Repo matched'

export type EvidencePin = {
  project: string
  ctxId: string
  /** Immutable identity of the exact result/run this pin matched. */
  resultId: string
  repoId: string
  branch: string
  head: string
  /** Sorted dirty paths at match time; [] means clean tree. */
  changedPaths: string[]
  observedAt: string
  /** Run-contract provenance of the matched result. Optional so pins
   * written before PR #16 stay readable; new pins always set it. */
  provenance?: RunProvenance
  /** v3 run binding the pin matched (absent for legacy v1 — missing
   * identity is shown as missing, never fabricated). */
  runId?: string
  baseCommit?: string | null
  headCommit?: string | null
  specDigest?: string
  handoffDigest?: string
}

const sortedPaths = (files: RepoChangedFile[]) =>
  files.map((f) => f.path).sort()

/** Short SHAs from agents match a full HEAD only as a >=7-char prefix. */
export const commitMatchesHead = (sha: string, head: string) =>
  sha.length >= 7 &&
  /^[0-9a-f]+$/i.test(sha) &&
  head.toLowerCase().startsWith(sha.toLowerCase())

/** Same commit, allowing one side to be a >=7-char prefix of the other. */
const sameCommit = (a: string, b: string) =>
  commitMatchesHead(a, b) || commitMatchesHead(b, a)

export function matchResultToRepo(
  result: ImportedResult,
  repo: RepoState,
): { matched: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (result.schemaVersion === 3) {
    // Run binding must be complete and well-formed before any repo
    // observation can raise the label. (validateResult enforces this
    // at import; re-checking here keeps cast/restored state honest.)
    const run = result.run
    if (!run || !isRunId(run.runId))
      reasons.push('v3 result has no valid run.runId — nothing to bind')
    if (!run || !isDigest(run.specDigest) || !isDigest(run.handoffDigest))
      reasons.push('v3 result is missing spec/handoff digests — nothing to bind')
    if (!run || !isNullableCommit(run.baseCommit))
      reasons.push(
        'v3 result run.baseCommit must be explicit (null for a new repo, or the base sha)',
      )
    if (!run || !isNullableCommit(run.headCommit))
      reasons.push('v3 result run.headCommit must be explicit (null if uncommitted)')
    else if (run.headCommit !== null && !commitMatchesHead(run.headCommit, repo.head))
      reasons.push(
        `reported headCommit ${run.headCommit.slice(0, 7)} != observed HEAD ${repo.head.slice(0, 7)}`,
      )
    // base == head with claimed changes on a clean tree is contradictory:
    // no commit advanced and no working-tree change explains the files.
    // (base == head with a dirty tree is ordinary uncommitted work; the
    // dirty-tree rule below still blocks Repo matched for it.)
    if (
      run &&
      isNullableCommit(run.baseCommit) &&
      run.baseCommit !== null &&
      isNullableCommit(run.headCommit) &&
      run.headCommit !== null &&
      sameCommit(run.baseCommit, run.headCommit) &&
      result.changedFiles.length > 0 &&
      !repo.dirty
    )
      reasons.push(
        'baseCommit equals headCommit but the result claims changed files on a clean tree — contradictory run binding',
      )
  }
  if (!result.commit) {
    reasons.push('result reports no commit — nothing to match against HEAD')
    return { matched: false, reasons }
  }
  if (!commitMatchesHead(result.commit.sha, repo.head))
    reasons.push(
      `reported commit ${result.commit.sha.slice(0, 7)} != observed HEAD ${repo.head.slice(0, 7)}`,
    )
  if (result.commit.branch && result.commit.branch !== repo.branch)
    reasons.push(
      `reported branch ${result.commit.branch} != observed branch ${repo.branch}`,
    )
  // Slice 1 has no verifiable tree identity (path lists do not bind
  // file contents), so Repo matched is only earned on a clean tree at
  // the reported commit. A dirty tree can be observed and shown, but
  // it never raises the label.
  if (repo.dirty)
    reasons.push(
      'working tree is dirty — Repo matched requires a clean tree at the reported commit',
    )
  return { matched: reasons.length === 0, reasons }
}

/** Fingerprint of one exact result/run; a new result for the same ctx
 * (re-run, different commit/agent/time) gets a different id and can
 * never inherit an older run's pin. */
export function resultId(result: ImportedResult): string {
  const text = JSON.stringify([
    result.ctxId,
    result.agent.name,
    result.status,
    result.commit?.sha ?? null,
    result.commit?.branch ?? null,
    result.changedFiles.map((f) => `${f.change}:${f.path}`).sort(),
    result.importedAt,
    // v3: the run binding is part of the identity — the same content
    // under a different runId/digests is a different run and can never
    // inherit this run's pin. Legacy input is unchanged so pins and
    // strict records written before PR #16 keep matching.
    ...(result.schemaVersion === 3
      ? [
          result.run.runId,
          result.run.specDigest,
          result.run.handoffDigest,
          result.run.baseCommit,
          result.run.headCommit,
        ]
      : []),
  ])
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `run-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export const createPin = (
  project: string,
  result: ImportedResult,
  repo: RepoState,
): EvidencePin => ({
  project,
  ctxId: result.ctxId,
  resultId: resultId(result),
  repoId: repo.repoId,
  branch: repo.branch,
  head: repo.head,
  changedPaths: sortedPaths(repo.changedFiles),
  observedAt: repo.observedAt,
  ...(result.schemaVersion === 3
    ? {
        provenance: 'run-v3' as const,
        runId: result.run.runId,
        baseCommit: result.run.baseCommit,
        headCommit: result.run.headCommit,
        specDigest: result.run.specDigest,
        handoffDigest: result.run.handoffDigest,
      }
    : { provenance: 'legacy-v1' as const }),
})

/** A pin is current only while the connected repo still matches it. */
export const pinIsCurrent = (pin: EvidencePin, repo: RepoState | null) =>
  Boolean(repo) &&
  pin.repoId === repo!.repoId &&
  pin.branch === repo!.branch &&
  pin.head === repo!.head &&
  JSON.stringify(pin.changedPaths) ===
    JSON.stringify(sortedPaths(repo!.changedFiles))

export function evidenceLabel(input: {
  result: ImportedResult | null
  repo: RepoState | null
  pin: EvidencePin | null
}): { label: EvidenceLabel; stale: boolean } {
  if (!input.result) return { label: 'Simulated', stale: false }
  if (
    input.pin &&
    input.pin.resultId === resultId(input.result) &&
    pinIsCurrent(input.pin, input.repo)
  )
    return { label: 'Repo matched', stale: false }
  // Had a match for this exact run but the pin no longer describes the
  // repo (disconnect / HEAD move / dirty tree): downgrade, say stale.
  const stale = Boolean(
    input.pin && input.pin.resultId === resultId(input.result),
  )
  return { label: 'Agent reported', stale }
}

/** Strict evidence mode is explicit state, separate from the pin: it is
 * entered when the bridge connects for a project/run and only the
 * user's explicit return-to-manual clears it. Disconnecting before any
 * match (dirty tree, HEAD mismatch) therefore stays strict. */
export type StrictEvidence = { project: string; resultId: string | null } | null

export const strictRequired = (
  strict: StrictEvidence,
  project: string,
  result: ImportedResult | null,
) =>
  Boolean(strict) &&
  strict!.project === project &&
  (strict!.resultId === null ||
    (result !== null && strict!.resultId === resultId(result)))

/** While the bridge is connected the gate is strict for whatever run is
 * current — a result imported mid-connection is gated immediately, not
 * at the next poll/observation. After disconnect, the explicit strict
 * record governs. */
export const evidenceGateRequired = (input: {
  connected: boolean
  strict: StrictEvidence
  project: string
  result: ImportedResult | null
}) =>
  input.connected ||
  strictRequired(input.strict, input.project, input.result)

/** Importing a result while the bridge is active binds strict mode to
 * that run immediately — disconnecting before the next observation
 * cannot revert the gate to manual. */
export const bindStrictOnImport = (input: {
  strict: StrictEvidence
  connected: boolean
  project: string
  result: ImportedResult | null
}): StrictEvidence =>
  input.connected && input.result
    ? { project: input.project, resultId: resultId(input.result) }
    : input.strict

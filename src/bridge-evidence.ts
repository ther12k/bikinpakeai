// Evidence labels + connection pinning (M2 PR #9, docs/EVIDENCE-MODEL.md).
// Pure logic: the bridge observes repo state, this module decides what
// label the imported result may carry. "Repo matched" is an observation
// pinned to a repo/branch/HEAD/tree at a moment — disconnect, HEAD move,
// branch switch, or a changed dirty set downgrades to "Agent reported".

import type { ImportedResult } from './result-import'

export type RepoChangedFile = { path: string; status: string }

export type RepoState = {
  /** Repository root directory name (not the full path). */
  repoName: string
  /** Canonical root fingerprint reported by the bridge. */
  repoId: string
  branch: string
  head: string
  dirty: boolean
  changedFiles: RepoChangedFile[]
  observedAt: string
}

export type EvidenceLabel = 'Simulated' | 'Agent reported' | 'Repo matched'

export type EvidencePin = {
  project: string
  ctxId: string
  repoId: string
  branch: string
  head: string
  /** Sorted dirty paths at match time; [] means clean tree. */
  changedPaths: string[]
  observedAt: string
}

const sortedPaths = (files: RepoChangedFile[]) =>
  files.map((f) => f.path).sort()

/** Short SHAs from agents match a full HEAD only as a >=7-char prefix. */
export const commitMatchesHead = (sha: string, head: string) =>
  sha.length >= 7 &&
  /^[0-9a-f]+$/i.test(sha) &&
  head.toLowerCase().startsWith(sha.toLowerCase())

export function matchResultToRepo(
  result: ImportedResult,
  repo: RepoState,
): { matched: boolean; reasons: string[] } {
  const reasons: string[] = []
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
  if (repo.dirty) {
    const observed = sortedPaths(repo.changedFiles)
    const reported = result.changedFiles.map((f) => f.path).sort()
    if (JSON.stringify(observed) !== JSON.stringify(reported))
      reasons.push(
        'working tree is dirty and its changed files differ from the reported set',
      )
  }
  return { matched: reasons.length === 0, reasons }
}

export const createPin = (
  project: string,
  result: ImportedResult,
  repo: RepoState,
): EvidencePin => ({
  project,
  ctxId: result.ctxId,
  repoId: repo.repoId,
  branch: repo.branch,
  head: repo.head,
  changedPaths: sortedPaths(repo.changedFiles),
  observedAt: repo.observedAt,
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
    input.pin.ctxId === input.result.ctxId &&
    pinIsCurrent(input.pin, input.repo)
  )
    return { label: 'Repo matched', stale: false }
  // Had a match for this run but the pin no longer describes the repo
  // (disconnect / HEAD move / dirty set change): downgrade, say stale.
  const stale = Boolean(input.pin && input.pin.ctxId === input.result.ctxId)
  return { label: 'Agent reported', stale }
}

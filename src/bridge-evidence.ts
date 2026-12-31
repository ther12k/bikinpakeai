// Evidence labels + connection pinning (M2 PR #9, docs/EVIDENCE-MODEL.md).
// Pure logic: the bridge observes repo state, this module decides what
// label the imported result may carry. "Repo matched" is an observation
// pinned to a repo/branch/HEAD/tree at a moment — disconnect, HEAD move,
// branch switch, or a changed dirty set downgrades to "Agent reported".

import {
  isResultExpired,
  type ImportedResult,
  type ResultScope,
} from './result-import'
import {
  commitMatchesHead,
  isDigest,
  isNullableCommit,
  isRunId,
  sameCommit,
  type ExportedRunHistory,
  type ExportedRunRecord,
  type RunProvenance,
} from './run-contract'

export { commitMatchesHead }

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
  /** Display list (`files`) was capped; says nothing about `paths`. */
  truncated: boolean
  /** Complete observed path set, computed by the bridge BEFORE the
   * display cap (Dot PR #17 P2): present only when the bridge could
   * return every path, so a truncated display list can still be
   * verified exactly. Absent = only the visible subset + total count
   * are provable (count-only verification, never full). */
  paths?: string[]
  /** Resolved commit this diff describes (commit-diff observations). */
  commit?: string
  /** Resolved base commit; null for empty-tree and single-commit. */
  baseCommit?: string | null
  /** How the diff range was formed: v3 `base..head`, v3 null base
   * from the empty tree, or the legacy single-commit diff. Exact
   * null-base identity matters — a single-commit diff must never
   * stand in for an empty-tree (null base) run diff. */
  baseKind?: 'range' | 'empty-tree' | 'single-commit'
}

/** How completely the reported changed-file set was verified against
 * the observed diff. Only 'complete' earns a pin or a strict release;
 * 'count-only' (truncated, no complete path set) may match partially
 * but is held at both gates. */
export type PathVerification =
  | 'complete'
  | 'count-only'
  | 'unchecked'
  | 'unavailable'
  | 'mismatch'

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
  /** Operator-authorized capabilities (PR #18/#19). Absent on older
   * bridges = read-only; pairing never grants handoff write or the
   * verification runner. verifyCommands are the exact argv commands
   * the operator allowlisted at bridge startup. */
  capabilities?: {
    handoffWrite: boolean
    verify?: boolean
    /** Runner is trusted-code-only: host privileges, not sandboxed. */
    verifyTrustedCodeOnly?: boolean
    verifyCommands?: { id: string; argv: string[] }[]
    /** GitHub read-only observation (PR #20): operator-bound
     * repository; the token never reaches the workspace. */
    githubReadonly?: boolean
    githubRepo?: string | null
    /** Vercel read-only deployment observation (PR #23):
     * operator-bound project (+ team; null team = personal
     * account); the token never reaches the workspace. */
    vercelReadonly?: boolean
    vercelProject?: string | null
    vercelTeam?: string | null
    /** Spec assistant (bridge custody): operator-bound account
     * label + fixed model; the provider key never reaches the
     * workspace and there is no add-key UI. */
    specAssistant?: boolean
    specAssistantAccount?: string | null
    specAssistantModel?: string | null
  }
  /** Existing handoff files at the repo root, for write preview. */
  handoffFiles?: ResultFileMeta[]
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
  /** Repository identity recorded at export, when the pin was earned
   * against a known export record (null = not observed at export).
   * Absent on pins written before it was persisted. */
  repositoryId?: string | null
  /** How much of the run binding was actually enforceable when this
   * pin was earned. Absent on older pins = unknown, shown as partial. */
  binding?: RunBindingCompleteness
  /** Pin format version. 2 = earned only on a complete reported-file
   * verification, with schemaVersion/pathVerification recorded.
   * Absent = pin written before PR #17's recheck rules. */
  pinVersion?: 2
  /** Result schema the pin matched (3 = run-v3, 1 = legacy-v1);
   * recorded alongside provenance so the two can be cross-checked
   * on snapshot import instead of trusting either alone. */
  schemaVersion?: 1 | 3
  /** Path verification behind this pin. New pins are earned only
   * with 'complete'; a later count-only/unavailable recheck
   * downgrades the stored value (and binding) instead of leaving a
   * stale full claim. Absent on pins written before PR #17: such a
   * pin stays readable (compat) but is historical/partial at label
   * time — even if it stores binding 'full' — until a recheck
   * proves the exact reported path set and records 'complete'. */
  pathVerification?: PathVerification
}

/** 'full' only when runId, recorded base, and recorded repository were
 * all known and matched. Anything less is 'partial' and must be
 * labeled as such — never presented as a full run binding. */
export type RunBindingCompleteness = 'full' | 'partial'

/**
 * What a repo observation must match before it can raise evidence to
 * Repo matched, taken from the persisted export record (preferred) or
 * an existing pin. `undefined` fields are unknown and unenforceable
 * (the match is then partial); explicit null base/repository values
 * are known: a null base must be echoed as null, while a null
 * repository means no repository identity was recorded at export, so
 * the observed repository cannot be checked against the export.
 */
export type ExpectedRunBinding = {
  runId?: string
  baseCommit?: string | null
  repositoryId?: string | null
  /** Repository an existing pin observed. Continuity constraint only:
   * matching it never upgrades a partial binding to full, because it
   * is not the repository recorded at export. */
  pinRepoId?: string
}

export const expectedBindingFromRecord = (
  record: ExportedRunRecord,
): ExpectedRunBinding => ({
  runId: record.runId,
  baseCommit: record.baseCommit,
  repositoryId: record.repositoryId ?? null,
})

export const expectedBindingFromPin = (
  pin: EvidencePin,
): ExpectedRunBinding => ({
  ...(pin.runId ? { runId: pin.runId } : {}),
  ...(pin.baseCommit !== undefined ? { baseCommit: pin.baseCommit } : {}),
  // Only the repository recorded at export counts toward a full
  // binding; the pin's observed repo is a continuity check (pinRepoId).
  repositoryId: pin.repositoryId ?? null,
  pinRepoId: pin.repoId,
})

const sortedPaths = (files: RepoChangedFile[]) =>
  files.map((f) => f.path).sort()

export type RepoMatch = {
  matched: boolean
  /** Why Repo matched was NOT earned. */
  reasons: string[]
  /** How much of the run binding this match actually enforces. */
  binding: RunBindingCompleteness
  /** What could not be checked (empty only for a full binding). */
  bindingNotes: string[]
  /** Reported-file verification completeness (see PathVerification). */
  pathVerification: PathVerification
}

/**
 * Can this repo observation raise the result to Repo matched?
 * `expected` is the binding recorded at export (or on an existing
 * pin): when the recorded base/repository/run are known they must
 * match before the label rises (Dot PR #16 P2). When they are unknown
 * the match can still be earned on observed HEAD/tree, but it is a
 * partial binding and is labeled as such, never as full.
 */
/** Result transport files are never source changes; the bridge
 * excludes them from observed diffs, so a result listing one does not
 * count as a reported source change either. */
const RESULT_TRANSPORT_FILES = new Set([
  'bikinpakeai-result.v3.json',
  'bikinpakeai-result.v1.json',
])

/** Reported source paths (transport files excluded), deduped+sorted. */
export const reportedPaths = (result: ImportedResult): string[] =>
  [
    ...new Set(
      result.changedFiles
        .map((f) => f.path)
        .filter((p) => !RESULT_TRANSPORT_FILES.has(p)),
    ),
  ].sort()

/**
 * Verify the full reported changed-file set against an observed diff.
 * A truncated display list is NOT count-only when the bridge returned
 * the complete path set computed before its display cap (`paths`):
 * that set is compared exactly. Without it, the visible subset must
 * still be contained in the reported set and the counts must agree —
 * a same-count mismatch in the visible entries blocks (Dot PR #17
 * P2) — but the result is only 'count-only': it earns no pin and a
 * strict release is held. Diff identity, when recorded, must describe
 * exactly this result's head commit and base (explicit null base =
 * empty-tree diff, never a single-commit diff).
 */
export function verifyReportedPaths(
  result: ImportedResult,
  observedDiff: DiffSummary | null | undefined,
): { pathVerification: PathVerification; reasons: string[]; bindingNotes: string[] } {
  const reasons: string[] = []
  const bindingNotes: string[] = []
  if (observedDiff === undefined) {
    bindingNotes.push(
      'observed run diff not checked — reported changed files are unverified',
    )
    return { pathVerification: 'unchecked', reasons, bindingNotes }
  }
  if (observedDiff === null) {
    reasons.push(
      'observed run diff unavailable — reported changed files cannot be verified against the repository',
    )
    return { pathVerification: 'unavailable', reasons, bindingNotes }
  }
  const diff = observedDiff
  // Exact diff identity (freshness/identity, Dot PR #17 P3): a diff
  // for another commit, another base, or the wrong range kind does
  // not verify this result, however well its paths happen to match.
  if (diff.commit !== undefined) {
    if (!result.commit || !sameCommit(diff.commit, result.commit.sha))
      reasons.push(
        `observed diff describes commit ${diff.commit.slice(0, 7)}, not the reported commit ${result.commit?.sha.slice(0, 7) ?? 'none'}`,
      )
  }
  if (diff.baseKind !== undefined) {
    const baseConsistent =
      diff.baseKind === 'range'
        ? typeof diff.baseCommit === 'string'
        : diff.baseCommit === null
    if (!baseConsistent)
      reasons.push('observed diff base identity is inconsistent')
    else if (result.schemaVersion === 3) {
      if (diff.baseKind === 'single-commit')
        reasons.push(
          'observed diff is a single-commit diff, not the v3 base..head run diff',
        )
      else if (diff.baseKind === 'empty-tree' && result.run.baseCommit !== null)
        reasons.push(
          'observed diff used the empty tree (null base) but the result reports a baseCommit',
        )
      else if (
        diff.baseKind === 'range' &&
        (result.run.baseCommit === null ||
          !sameCommit(diff.baseCommit!, result.run.baseCommit))
      )
        reasons.push(
          `observed diff base ${diff.baseCommit!.slice(0, 7)} != reported baseCommit ${result.run.baseCommit?.slice(0, 7) ?? 'null'}`,
        )
    } else if (diff.baseKind !== 'single-commit')
      reasons.push(
        'observed diff is a run-range diff, not the legacy single-commit diff',
      )
  }
  const reported = reportedPaths(result)
  const visible = [...new Set(diff.files.map((f) => f.path))].sort()
  const inconsistent = (why: string) =>
    reasons.push(`observed run diff is inconsistent — ${why}`)
  if (
    !Number.isInteger(diff.totalFiles) ||
    diff.totalFiles < 0 ||
    visible.length !== diff.files.length ||
    diff.files.length > diff.totalFiles ||
    (!diff.truncated && diff.files.length !== diff.totalFiles) ||
    (diff.truncated && diff.files.length >= diff.totalFiles)
  )
    inconsistent(
      `visible list ${diff.files.length} file(s), total ${diff.totalFiles}, truncated=${diff.truncated}`,
    )
  const compareExact = (observed: string[]) => {
    const onlyReported = reported.filter((p) => !observed.includes(p))
    const onlyObserved = observed.filter((p) => !reported.includes(p))
    if (onlyReported.length || onlyObserved.length)
      reasons.push(
        `reported changed files differ from observed run diff${
          onlyReported.length
            ? ` — only reported: ${onlyReported.join(', ')}`
            : ''
        }${
          onlyObserved.length
            ? ` — only observed: ${onlyObserved.join(', ')}`
            : ''
        }`,
      )
  }
  let pathVerification: PathVerification
  if (diff.paths !== undefined) {
    // Complete set from before the display cap: compare exactly,
    // even when the display list is truncated.
    const complete = [...new Set(diff.paths)].sort()
    if (complete.length !== diff.paths.length || complete.length !== diff.totalFiles)
      inconsistent(
        `complete path set has ${diff.paths.length} entr(ies) for ${diff.totalFiles} observed file(s)`,
      )
    else if (visible.some((p) => !complete.includes(p)))
      inconsistent('visible paths are not a subset of the complete path set')
    else compareExact(complete)
    pathVerification = reasons.length ? 'mismatch' : 'complete'
  } else if (!diff.truncated) {
    compareExact(visible)
    pathVerification = reasons.length ? 'mismatch' : 'complete'
  } else {
    // Count-only fallback (old bridge / path set over its cap): the
    // visible subset is still provable and must be reported; hidden
    // paths are not, so this can never be complete verification.
    const visibleNotReported = visible.filter((p) => !reported.includes(p))
    if (diff.totalFiles !== reported.length)
      reasons.push(
        `reported ${reported.length} changed file(s) != observed run diff ${diff.totalFiles} file(s) (list truncated)`,
      )
    if (visibleNotReported.length)
      reasons.push(
        `reported changed files differ from observed run diff — only observed (visible): ${visibleNotReported.join(', ')} (list truncated)`,
      )
    if (reasons.length) pathVerification = 'mismatch'
    else {
      pathVerification = 'count-only'
      bindingNotes.push(
        'observed run diff list truncated with no complete path set — reported changed files checked by visible subset + count only, not fully verified',
      )
    }
  }
  if (reasons.length && pathVerification !== 'mismatch')
    pathVerification = 'mismatch'
  return { pathVerification, reasons, bindingNotes }
}

export function matchResultToRepo(
  result: ImportedResult,
  repo: RepoState,
  expected?: ExpectedRunBinding,
  /** Bridge-observed diff for this run: base..head for v3 (empty tree
   * when base is null), the single commit diff for legacy v1.
   * `undefined` = caller did not fetch it (match stays partial and
   * the reported file list is unverified); `null` = caller tried and
   * it is unavailable, which fails closed — Repo matched must not be
   * earned on an unverifiable reported file list (PR #17 S1b). */
  observedDiff?: DiffSummary | null,
): RepoMatch {
  const reasons: string[] = []
  const bindingNotes: string[] = []
  if (result.schemaVersion !== 3) {
    bindingNotes.push(
      'legacy v1 result — no run binding to check against the export',
    )
    if (expected?.runId)
      reasons.push(
        'legacy v1 result has no run binding and cannot satisfy the active exported run',
      )
  } else {
    if (!expected?.runId)
      bindingNotes.push(
        'exported run record unknown — runId not checked against an export',
      )
    else if (result.run?.runId !== expected.runId)
      reasons.push(
        'result answers a different run than the last exported run — superseded history cannot earn Repo matched for the active run',
      )
    if (expected?.baseCommit === undefined)
      bindingNotes.push(
        'baseCommit not checked against an export record (record unknown)',
      )
    else if (
      result.run &&
      isNullableCommit(result.run.baseCommit) &&
      result.run.baseCommit !== expected.baseCommit
    )
      reasons.push(
        `reported baseCommit ${result.run.baseCommit ?? 'null'} != base recorded at export ${expected.baseCommit ?? 'null'}`,
      )
  }
  if (!expected?.repositoryId)
    bindingNotes.push(
      'repository identity was not recorded at export — Repo matched binds the observed HEAD/tree, not the exported repository',
    )
  else if (repo.repoId !== expected.repositoryId)
    reasons.push(
      'observed repository is not the repository recorded at export',
    )
  if (expected?.pinRepoId && repo.repoId !== expected.pinRepoId)
    reasons.push(
      'observed repository differs from the pinned repository — a repository switch does not restore Repo matched',
    )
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
    // Defensive cross-field check (Gemini PR #16 P3): validateResult
    // enforces headCommit == commit.sha at import, but cast/restored
    // state reaching here must not earn Repo matched on a result
    // whose run binding and commit describe different revisions.
    if (run && isNullableCommit(run.headCommit)) {
      if (run.headCommit === null && result.commit !== null)
        reasons.push(
          'run.headCommit is null but commit is present — contradictory run binding',
        )
      else if (
        run.headCommit !== null &&
        result.commit &&
        !sameCommit(run.headCommit, result.commit.sha)
      )
        reasons.push(
          `run.headCommit ${run.headCommit.slice(0, 7)} != commit.sha ${result.commit.sha.slice(0, 7)} — contradictory run binding`,
        )
    }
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
  // Reported-vs-observed changed files (PR #17 S1b): a result whose
  // file list does not describe the observed run diff must not earn
  // Repo matched, however correct its commit/run binding is.
  const pathCheck = verifyReportedPaths(result, observedDiff)
  reasons.push(...pathCheck.reasons)
  bindingNotes.push(...pathCheck.bindingNotes)
  const binding: RunBindingCompleteness =
    bindingNotes.length === 0 ? 'full' : 'partial'
  if (!result.commit) {
    reasons.push('result reports no commit — nothing to match against HEAD')
    return { matched: false, reasons, binding, bindingNotes, pathVerification: pathCheck.pathVerification }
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
  return { matched: reasons.length === 0, reasons, binding, bindingNotes, pathVerification: pathCheck.pathVerification }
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

/** Pin one matched observation. Callers earn the pin through
 * reconcilePin/matchResultToRepo with the same `expected` binding;
 * the pin records provenance, result schema version, binding
 * completeness, and path verification so the label stays honest
 * after a disconnect/reload, when the export record may no longer
 * be at hand. Full binding requires COMPLETE path verification —
 * a truncated display list with the bridge's complete path set
 * qualifies; count-only/unchecked never does. */
export const createPin = (
  project: string,
  result: ImportedResult,
  repo: RepoState,
  expected?: ExpectedRunBinding,
  observedDiff?: DiffSummary | null,
): EvidencePin => {
  const pathVerification = verifyReportedPaths(result, observedDiff)
    .pathVerification
  return {
    project,
    ctxId: result.ctxId,
    resultId: resultId(result),
    repoId: repo.repoId,
    branch: repo.branch,
    head: repo.head,
    changedPaths: sortedPaths(repo.changedFiles),
    observedAt: repo.observedAt,
    pinVersion: 2,
    schemaVersion: result.schemaVersion,
    pathVerification,
    binding:
      result.schemaVersion === 3 &&
      expected?.runId === result.run.runId &&
      expected.baseCommit !== undefined &&
      Boolean(expected.repositoryId) &&
      pathVerification === 'complete'
        ? 'full'
        : 'partial',
    ...(expected && 'repositoryId' in expected
      ? { repositoryId: expected.repositoryId ?? null }
      : {}),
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
  }
}

/**
 * Reconcile the stored pin with a fresh recheck of the imported
 * result (Dot PR #17 P2). A pin is EARNED only when the match holds
 * AND the full reported file set was completely verified. A recheck
 * that proves the reported files mismatch the observed diff REVOKES
 * this result's pin (evidence falls back to Agent reported; it is
 * not merely stale, because the same commit/base can never verify).
 * A recheck that can only verify by count, or not at all, DOWNGRADES
 * an existing pin's stored claim to partial with the weaker
 * verification recorded. Other non-matches (dirty tree, HEAD move,
 * branch/repo switch) leave the pin stale-but-restorable, and a pin
 * belonging to a different result is never touched here.
 */
export function reconcilePin(input: {
  pin: EvidencePin | null
  project: string
  result: ImportedResult
  repo: RepoState
  expected?: ExpectedRunBinding
  observedDiff: DiffSummary | null
}): EvidencePin | null {
  const { pin, result } = input
  const ownPin = pin && pin.resultId === resultId(result) ? pin : null
  const match = matchResultToRepo(
    result,
    input.repo,
    input.expected,
    input.observedDiff,
  )
  if (match.pathVerification === 'mismatch')
    return ownPin ? null : pin
  if (match.matched && match.pathVerification === 'complete') {
    const candidate = createPin(
      input.project,
      result,
      input.repo,
      input.expected,
      input.observedDiff,
    )
    // No churn on every poll: an identical pin (bar observedAt)
    // is kept as-is instead of rewriting stored state.
    if (
      ownPin &&
      JSON.stringify({ ...candidate, observedAt: ownPin.observedAt }) ===
        JSON.stringify(ownPin)
    )
      return ownPin
    return candidate
  }
  if (
    ownPin &&
    (match.pathVerification === 'count-only' ||
      match.pathVerification === 'unavailable')
  )
    return {
      ...ownPin,
      pinVersion: 2,
      schemaVersion: result.schemaVersion,
      provenance: result.schemaVersion === 3 ? 'run-v3' : 'legacy-v1',
      pathVerification: match.pathVerification,
      binding: 'partial',
    }
  // Not earned (count-only/unchecked with no pin), or a stale-making
  // drift: keep whatever pin exists; evidenceLabel judges currency.
  return pin
}

/** Two repo observations describe the same evidence snapshot (same
 * repository, branch, HEAD, and dirty set). Used to bracket the
 * strict-release diff fetch: repo state before and after must agree,
 * or the diff was not observed against the recorded snapshot. */
export const sameRepoObservation = (a: RepoState, b: RepoState): boolean =>
  a.repoId === b.repoId &&
  a.branch === b.branch &&
  a.head === b.head &&
  a.dirty === b.dirty &&
  JSON.stringify(sortedPaths(a.changedFiles)) ===
    JSON.stringify(sortedPaths(b.changedFiles))

/**
 * A pin is current only while the connected repo still matches it AND
 * it still belongs to the active exported run. Exporting run B of the
 * same spec invalidates run A's pin at use time (Dot PR #16 P1): the
 * pin's runId/base/repository must match the active record, so a
 * legacy pin (no runId) or an older run's pin can never keep Repo
 * matched — or readiness — alive for the new run. A pin written before
 * repositoryId was persisted stays valid when its observed repoId
 * matches the record; missing identity is not fabricated, but the
 * observed identity is checked.
 */
export const pinIsCurrent = (
  pin: EvidencePin,
  repo: RepoState | null,
  activeRun?: ExportedRunRecord | null,
) =>
  Boolean(repo) &&
  pin.repoId === repo!.repoId &&
  pin.branch === repo!.branch &&
  pin.head === repo!.head &&
  JSON.stringify(pin.changedPaths) ===
    JSON.stringify(sortedPaths(repo!.changedFiles)) &&
  (!activeRun ||
    (pin.ctxId === activeRun.ctxId &&
      pin.runId === activeRun.runId &&
      pin.baseCommit === activeRun.baseCommit &&
      (!activeRun.repositoryId || pin.repoId === activeRun.repositoryId) &&
      (pin.repositoryId === undefined ||
        pin.repositoryId === null ||
        !activeRun.repositoryId ||
        pin.repositoryId === activeRun.repositoryId)))

export type EvidenceAssessment = {
  label: EvidenceLabel
  stale: boolean
  /** Binding completeness behind a Repo matched label; null otherwise. */
  binding: RunBindingCompleteness | null
  /** Honest qualifier for display, e.g. why a match is only partial. */
  bindingNote: string | null
}

/**
 * Current evidence label at use time. `currentCtxId` + `activeRun`
 * expire a superseded/legacy/spec-stale result even if it once earned
 * a pin: exporting a newer run downgrades the old result to Agent
 * reported history immediately, without waiting for a re-import check.
 */
export function evidenceLabel(input: {
  result: ImportedResult | null
  repo: RepoState | null
  pin: EvidencePin | null
  currentCtxId?: string
  currentSpecDigest?: string
  resultScope?: ResultScope
  exportedRun?: ExportedRunHistory | null
  activeRun?: ExportedRunRecord | null
}): EvidenceAssessment {
  if (!input.result)
    return { label: 'Simulated', stale: false, binding: null, bindingNote: null }
  const ctxId = input.currentCtxId ?? input.activeRun?.ctxId ?? input.result.ctxId
  const expired = isResultExpired(input.result, ctxId, input.exportedRun ?? input.activeRun, input.currentSpecDigest, input.resultScope)
  if (
    !expired &&
    input.pin &&
    input.pin.resultId === resultId(input.result) &&
    pinIsCurrent(input.pin, input.repo, input.activeRun)
  ) {
    // Full only when every part is proven: with an active record, run
    // + base are checked by pinIsCurrent and the recorded repository
    // must be known and matched (a stored pin claim never overrides a
    // record that says the repository was unknown). Without a record,
    // the completeness stored when the pin was earned governs.
    // Full requires COMPLETE path verification recorded on the pin
    // (Dot PR #17 P2). A pin stored before path verification was
    // recorded (no pathVerification field) may carry binding 'full',
    // but that claim predates reported-file checking: on reload,
    // before any recheck diff arrives, it must not present as full
    // or claim the reported files were verified. It stays readable
    // as historical/partial until reconcilePin re-verifies the exact
    // reported path set and records 'complete'. The export record
    // alone cannot upgrade it either.
    const pathVerified = input.pin.pathVerification === 'complete'
    const full = input.activeRun
      ? Boolean(
          input.activeRun.repositoryId &&
            input.pin.runId === input.activeRun.runId &&
            input.pin.repoId === input.activeRun.repositoryId &&
            input.pin.binding === 'full' &&
            pathVerified,
        )
      : input.pin.binding === 'full' && pathVerified
    return {
      label: 'Repo matched',
      stale: false,
      binding: full ? 'full' : 'partial',
      bindingNote: full
        ? 'full run binding (run, base, and repository checked against the export record; reported changed files verified against the observed run diff)'
        : input.pin.provenance === 'legacy-v1'
          ? 'partial binding — legacy v1 result, no run binding; Repo matched binds the observed HEAD/tree only'
          : input.pin.pathVerification === undefined
            ? 'partial/historical binding — this pin predates reported-file verification and has not been re-verified against the observed run diff yet, so Repo matched binds the observed HEAD/tree only'
            : 'partial run binding — repository identity was not recorded at export and/or the observed run diff was not fully verified, so Repo matched binds the observed HEAD/tree only',
    }
  }
  // Had a match for this exact run but the pin no longer describes the
  // repo (disconnect / HEAD move / dirty tree), or the result itself
  // is superseded history: downgrade, say stale.
  const stale =
    expired ||
    Boolean(input.pin && input.pin.resultId === resultId(input.result))
  return { label: 'Agent reported', stale, binding: null, bindingNote: null }
}

/** Stable identity of one v3 execution: spec ctx + run + digests.
 * Deliberately excludes importedAt (a re-import of the identical JSON
 * is the same execution, Astra P1.3) and every agent-claimed field
 * (status, commit, headCommit, changed files, verification): editing
 * the result file cannot mint a new execution identity and relax a
 * strict gate bound to this run. Null for legacy v1, which carries no
 * run binding to stabilize. */
const hashExecutionIdentity = (
  ctxId: string,
  runId: string,
  specDigest: string,
  handoffDigest: string,
): string => {
  const text = JSON.stringify([ctxId, runId, specDigest, handoffDigest])
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `exec-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function stableExecutionId(result: ImportedResult | null): string | null {
  if (!result || result.schemaVersion !== 3) return null
  return hashExecutionIdentity(
    result.ctxId,
    result.run.runId,
    result.run.specDigest,
    result.run.handoffDigest,
  )
}

/** Execution identity of a locally recorded export, before any result
 * answers it. */
export const exportedExecutionId = (run: ExportedRunRecord): string =>
  hashExecutionIdentity(run.ctxId, run.runId, run.specDigest, run.handoffDigest)

/** Strict evidence mode is explicit state, separate from the pin: it is
 * entered when the bridge connects for a project/run and only the
 * user's explicit return-to-manual clears it. Disconnecting before any
 * match (dirty tree, HEAD mismatch) therefore stays strict.
 * `executionId` binds the gate to the stable v3 execution (see
 * stableExecutionId); `resultId` is kept for legacy v1 binding and
 * display. Records written before executionId existed have it absent:
 * such a record cannot prove a v3 result is a different execution
 * (its resultId embedded the old importedAt), so it fails closed for
 * v3 results until reconnect rewrites it or the user returns to
 * manual. An explicit null executionId means the bound result was
 * legacy v1 (or none yet, when resultId is also null). */
export type StrictEvidence = {
  project: string
  resultId: string | null
  executionId?: string | null
  priorExecutionIds?: readonly string[]
} | null

/** The strict record for the currently accepted result (or none). */
export const strictRecordFor = (
  project: string,
  result: ImportedResult | null,
): StrictEvidence => ({
  project,
  resultId: result ? resultId(result) : null,
  executionId: stableExecutionId(result),
})

/** Pending strict binding anchored to an outstanding export: resultId
 * not yet known, execution identity known. Unlike the unrestricted
 * wildcard (no identifiable export), this permits a later genuinely
 * new offline export's anchored transition (Astra PR #55 round 5 P2)
 * while keeping the outstanding run itself strict. */
export const pendingStrictRecordFor = (
  project: string,
  run: ExportedRunRecord,
): StrictEvidence => ({
  project,
  resultId: null,
  executionId: exportedExecutionId(run),
})

export const strictRequired = (
  strict: StrictEvidence,
  project: string,
  result: ImportedResult | null,
  /** Locally recorded export for the current spec, when one exists.
   * A transition away from the bound execution is permitted only when
   * the new result answers this operator-authorized export exactly
   * (ctx + runId + digests): a merely different imported claim — no
   * export record, or a result that does not answer it — cannot relax
   * strict mode (Dot PR #55 P1). Omit = no export anchor. */
  activeRun?: ExportedRunRecord | null,
): boolean => {
  if (!strict || strict.project !== project) return false
  // Entered before any result: binds whatever result arrives.
  if (strict.resultId === null && !strict.executionId) return true
  // Latched: losing/resetting the accepted result (e.g. after a plan
  // edit) is not an authorized transition — strict
  // stays until explicit manual return or a result answering a
  // locally authorized new export (Dot PR #55 round 2 P1).
  if (!result) return true
  const executionId = stableExecutionId(result)
  if (executionId && (executionId === strict.executionId || strict.priorExecutionIds?.includes(executionId)))
    return true
  if (strict.resultId !== null && strict.resultId === resultId(result))
    return true
  if (strict.executionId === undefined && result.schemaVersion === 3)
    // Legacy record (pre-executionId): fail closed, see above. Even an
    // export-anchored result cannot be proven a different execution
    // than the one this record bound.
    return true
  // Different execution/claim: permitted only as an operator-exported
  // new run. Anything else stays strict until explicit manual mode.
  return !answersExportedRun(result, activeRun)
}

/** The result answers the locally recorded export exactly (ctx +
 * runId + spec/handoff digests + base) — an operator-authorized execution,
 * not merely a claimed identity. */
export const answersExportedRun = (
  result: ImportedResult | null,
  activeRun?: ExportedRunRecord | null,
): boolean =>
  Boolean(
    result &&
      result.schemaVersion === 3 &&
      activeRun &&
      result.ctxId === activeRun.ctxId &&
      result.run.runId === activeRun.runId &&
      result.run.specDigest === activeRun.specDigest &&
      result.run.handoffDigest === activeRun.handoffDigest &&
      result.run.baseCommit === activeRun.baseCommit,
  )

/**
 * Next strict record when the bridge observes / a result is imported
 * while connected. The bound execution may only be replaced by the
 * same execution or an operator-exported new run: importing a legacy
 * v1, expired, or otherwise unanchored different claim while connected
 * must NOT overwrite (and thereby relax) the strict v3 binding —
 * disconnecting and re-importing the original v3 result would then
 * qualify in manual mode without explicit consent (Astra PR #55 P1).
 * `outstandingRun` is the locally recorded export whether or not it
 * currently answers the spec (temporary spec drift makes activeRun
 * null, but the export is still outstanding): expired history must
 * never become the binding while such an export exists — not on
 * first connection, and not by consuming a pending wildcard during
 * spec drift (Astra PR #55 round 3 P1). The binding then stays the
 * pending wildcard until a result answering the export binds its
 * execution, a new export is made, or the user returns to manual.
 */
function nextStrictBinding(input: {
  strict: StrictEvidence
  project: string
  result: ImportedResult | null
  activeRun?: ExportedRunRecord | null
  outstandingRun?: ExportedRunRecord | null
}): StrictEvidence {
  const { strict, project, result, activeRun } = input
  const outstanding = activeRun ?? input.outstandingRun ?? null
  const expiredHistory =
    Boolean(outstanding) &&
    Boolean(result) &&
    !answersExportedRun(result, outstanding)
  if (!strict || strict.project !== project)
    // Known outstanding export with no answering result (incl. absent
    // result on first connection): pending anchored, never the
    // unrestricted wildcard (Dot PR #55 round 6 P2).
    return outstanding && !answersExportedRun(result, outstanding)
      ? pendingStrictRecordFor(project, outstanding)
      : strictRecordFor(project, result)
  if (strict.resultId === null && !strict.executionId) {
    if (expiredHistory) return pendingStrictRecordFor(project, outstanding!)
    if (!result && outstanding)
      return pendingStrictRecordFor(project, outstanding)
    return strictRecordFor(project, result)
  }
  // Reconnection with a superseded concrete binding (Astra PR #55
  // round 4 P1): run B was exported offline while A stayed attached;
  // re-entering bridge mode with B outstanding must anchor strict to
  // B (pending wildcard), not retain A — otherwise B later reads as
  // a different authorized execution although it was already
  // outstanding at reconnect. A genuinely new export made after the
  // final disconnect still permits its anchored transition, because
  // no observation rewrites the binding in between.
  if (
    outstanding &&
    strict.executionId !== exportedExecutionId(outstanding) &&
    !answersExportedRun(result, outstanding)
  )
    return pendingStrictRecordFor(project, outstanding)
  if (!result) return strict
  const sameExecution =
    (strict.executionId &&
      stableExecutionId(result) === strict.executionId) ||
    (strict.resultId !== null && strict.resultId === resultId(result))
  if (sameExecution) return strictRecordFor(project, result)
  if (answersExportedRun(result, outstanding))
    return strictRecordFor(project, result)
  return strict
}

export function nextStrictRecord(input: Parameters<typeof nextStrictBinding>[0]): StrictEvidence {
  const binding = nextStrictBinding(input)
  const { strict, project } = input
  if (!binding || !strict || strict.project !== project || binding === strict) return binding
  const prior = new Set(strict.priorExecutionIds)
  if (strict.executionId) prior.add(strict.executionId)
  if (binding.executionId) prior.delete(binding.executionId)
  return prior.size ? { ...binding, priorExecutionIds: [...prior] } : binding
}

/** While the bridge is connected the gate is strict for whatever run is
 * current — a result imported mid-connection is gated immediately, not
 * at the next poll/observation. After disconnect, the explicit strict
 * record governs. */
export const evidenceGateRequired = (input: {
  connected: boolean
  strict: StrictEvidence
  project: string
  result: ImportedResult | null
  activeRun?: ExportedRunRecord | null
}) =>
  input.connected ||
  strictRequired(input.strict, input.project, input.result, input.activeRun)

/** An accepted result or newly active export binds while connected,
 * even if no result has arrived for that export yet. */
export const bindStrictOnContextChange = (input: {
  strict: StrictEvidence
  connected: boolean
  project: string
  result: ImportedResult | null
  activeRun?: ExportedRunRecord | null
  outstandingRun?: ExportedRunRecord | null
}): StrictEvidence =>
  input.connected && (input.result || input.activeRun)
    ? nextStrictRecord(input)
    : input.strict

/** Exporting a handoff while the bridge is connected binds strict
 * mode to that export immediately — disconnecting before the next
 * bridge poll must not leave the previous binding in place and let
 * the connected export read as an authorized offline transition
 * (Astra PR #55 final P1). Offline export is a no-op: a genuinely
 * new offline export keeps its anchored transition. Result may be
 * null (pending export) or superseded history. */
export const bindStrictOnExport = (input: {
  strict: StrictEvidence
  connected: boolean
  project: string
  result: ImportedResult | null
  run: ExportedRunRecord
  historical?: boolean
}): StrictEvidence => {
  const { strict, connected, project, result, run, historical } = input
  if (!connected) return strict
  if (historical && strict?.project === project) {
    const executionId = exportedExecutionId(run)
    return strict.executionId === executionId || strict.priorExecutionIds?.includes(executionId)
      ? strict
      : { ...strict, priorExecutionIds: [...(strict.priorExecutionIds ?? []), executionId] }
  }
  return nextStrictRecord({ strict, project, result, activeRun: run, outstandingRun: run })
}

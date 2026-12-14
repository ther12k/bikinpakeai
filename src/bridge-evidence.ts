// Evidence labels + connection pinning (M2 PR #9, docs/EVIDENCE-MODEL.md).
// Pure logic: the bridge observes repo state, this module decides what
// label the imported result may carry. "Repo matched" is an observation
// pinned to a repo/branch/HEAD/tree at a moment — disconnect, HEAD move,
// branch switch, or a changed dirty set downgrades to "Agent reported".

import {
  isResultExpired,
  type ImportedResult,
} from './result-import'
import {
  commitMatchesHead,
  isDigest,
  isNullableCommit,
  isRunId,
  sameCommit,
  sameNullableCommit,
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
  /** Repository identity recorded at export, when the pin was earned
   * against a known export record (null = not observed at export).
   * Absent on pins written before it was persisted. */
  repositoryId?: string | null
  /** How much of the run binding was actually enforceable when this
   * pin was earned. Absent on older pins = unknown, shown as partial. */
  binding?: RunBindingCompleteness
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
      !sameNullableCommit(result.run.baseCommit, expected.baseCommit)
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
  // Repo matched, however correct its commit/run binding is. Before
  // this check the comparison was display-only, so a deliberately
  // mismatched result still matched.
  if (observedDiff === undefined)
    bindingNotes.push(
      'observed run diff not checked — reported changed files are unverified',
    )
  else if (observedDiff === null)
    reasons.push(
      'observed run diff unavailable — reported changed files cannot be verified against the repository',
    )
  else {
    const reported = [
      ...new Set(
        result.changedFiles
          .map((f) => f.path)
          .filter((p) => !RESULT_TRANSPORT_FILES.has(p)),
      ),
    ].sort()
    if (observedDiff.truncated) {
      // The visible list is capped; only the total count is provable.
      if (observedDiff.totalFiles !== reported.length)
        reasons.push(
          `reported ${reported.length} changed file(s) != observed run diff ${observedDiff.totalFiles} file(s) (list truncated)`,
        )
      else
        bindingNotes.push(
          'observed run diff list truncated — reported changed files checked by count only',
        )
    } else {
      const observed = [
        ...new Set(observedDiff.files.map((f) => f.path)),
      ].sort()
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
  }
  const binding: RunBindingCompleteness =
    bindingNotes.length === 0 ? 'full' : 'partial'
  if (!result.commit) {
    reasons.push('result reports no commit — nothing to match against HEAD')
    return { matched: false, reasons, binding, bindingNotes }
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
  return { matched: reasons.length === 0, reasons, binding, bindingNotes }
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
 * matchResultToRepo with the same `expected` binding; the pin records
 * how complete that binding was so the label stays honest after a
 * disconnect/reload, when the export record may no longer be at hand. */
export const createPin = (
  project: string,
  result: ImportedResult,
  repo: RepoState,
  expected?: ExpectedRunBinding,
  /** The observed run diff the match was earned against (PR #17
   * S1b). A pin earned without it — or against a truncated diff
   * checked by count only — is partial, never full. */
  observedDiff?: DiffSummary | null,
): EvidencePin => ({
  project,
  ctxId: result.ctxId,
  resultId: resultId(result),
  repoId: repo.repoId,
  branch: repo.branch,
  head: repo.head,
  changedPaths: sortedPaths(repo.changedFiles),
  observedAt: repo.observedAt,
  binding:
    result.schemaVersion === 3 &&
    expected?.runId === result.run.runId &&
    expected.baseCommit !== undefined &&
    Boolean(expected.repositoryId) &&
    Boolean(observedDiff) &&
    !observedDiff!.truncated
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
})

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
      pin.baseCommit !== undefined &&
      sameNullableCommit(pin.baseCommit, activeRun.baseCommit) &&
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
  activeRun?: ExportedRunRecord | null
}): EvidenceAssessment {
  if (!input.result)
    return { label: 'Simulated', stale: false, binding: null, bindingNote: null }
  const ctxId = input.currentCtxId ?? input.activeRun?.ctxId ?? input.result.ctxId
  const expired = isResultExpired(input.result, ctxId, input.activeRun)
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
    const full = input.activeRun
      ? Boolean(
          input.activeRun.repositoryId &&
            input.pin.runId === input.activeRun.runId &&
            input.pin.repoId === input.activeRun.repositoryId &&
            // A pin earned without a verified observed diff (PR #17
            // S1b) stays partial; the export record alone cannot
            // upgrade it. Pins stored before PR #17 carry their
            // earned 'full' claim and are grandfathered as recorded.
            input.pin.binding === 'full',
        )
      : input.pin.binding === 'full'
    return {
      label: 'Repo matched',
      stale: false,
      binding: full ? 'full' : 'partial',
      bindingNote: full
        ? 'full run binding (run, base, and repository checked against the export record; reported changed files verified against the observed run diff)'
        : input.pin.provenance === 'legacy-v1'
          ? 'partial binding — legacy v1 result, no run binding; Repo matched binds the observed HEAD/tree only'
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

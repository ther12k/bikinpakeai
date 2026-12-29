import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderGit2, Link2, Unlink } from 'lucide-react'
import {
  evidenceLabel,
  matchResultToRepo,
  bindStrictOnContextChange,
  evidenceGateRequired,
  expectedBindingFromPin,
  expectedBindingFromRecord,
  reconcilePin,
  resultId,
  nextStrictRecord,
  sameRepoObservation,
  type DiffSummary,
  type EvidencePin,
  type ExpectedRunBinding,
  type RepoState,
  type StrictEvidence,
} from '../bridge-evidence'
import { sameCommit, type ExportedRunHistory, type ExportedRunRecord } from '../run-contract'
import { currentResult, type AppliedResult, type ImportedResult, type ResultScope } from '../result-import'
import type { Validation } from '../handoff-contract'
import {
  compareChangedFiles,
  resultFileKey,
  revalidatePending,
  sameResultContent,
  type PendingResult,
} from '../result-watch'
import {
  locallyVerified,
  verificationRepoBlock,
  validateVerificationRecord,
  type LocalVerification,
  type VerificationRecord,
} from '../verification'
import { useStored } from '../model'
import type { PreviewProbe } from '../preview-probe'
import { projectKey } from '../storage-keys'
import {
  githubEvidence,
  validateGithubObservation,
  type GithubObservation,
} from '../github-observation'
import {
  markVercelStale,
  validateVercelBundle,
  vercelExpiryDelayMs,
  type VercelObservationBundle,
} from '../vercel-observation'
import {
  isSpecAssistantErrorCode,
  type SpecTransport,
} from '../spec-assistant'
import {
  DEPLOYMENT_FRESHNESS_MS,
  type DeploymentConnection,
} from '../deployment-evidence'

export type BridgeHandoffWriteOutcome =
  | { ok: true }
  | { ok: false; outcome: 'not-written' | 'unknown'; error: string }

const unconfirmedWrite = (detail?: string): BridgeHandoffWriteOutcome => ({
  ok: false,
  outcome: 'unknown',
  error: `Write outcome unknown${detail ? ` (${detail})` : ''}. Inspect the repository, then confirm a fresh repository write before using release evidence for this spec.`,
})

export type BridgeConnection = {
  repo: RepoState | null
  pin: EvidencePin | null
  label: ReturnType<typeof evidenceLabel>
  /** Binding a repo observation must match (export record preferred,
   * else the existing pin); undefined when neither is known. */
  expectedBinding: ExpectedRunBinding | undefined
  /** True while connected or after a match: release gate stays strict
   * across disconnect until explicit manual mode. */
  repoMatchRequired: boolean
  returnToManual: () => void
  isConnected: () => boolean
  /** Bridge-detected result awaiting review; never auto-applied. */
  pendingResult: PendingResult | null
  acceptPendingResult: () => void
  dismissPendingResult: () => void
  /** Bridge-observed diff of the pending/imported result's run
   * (base..head for v3, single commit for legacy). */
  commitDiff: {
    commit: string
    diff: DiffSummary
    forSha: string
    forBase: string | null | undefined
    /** Repo observation the diff was fetched against; a pin is only
     * reconciled while the current observation still agrees. */
    repoId: string
    repoHead: string
  } | null
  /** Fresh observed run diff for a result (release gate); null when
   * unavailable — strict release fails closed on null. */
  fetchObservedDiff: (result: ImportedResult) => Promise<DiffSummary | null>
  /** Strict-release snapshot: repo observation bracketed around the
   * diff fetch (repo -> diff -> repo, both observations must agree),
   * so the diff is provably observed against the recorded snapshot.
   * Null on any drift/unavailability — strict release fails closed. */
  fetchStrictSnapshot: (
    result: ImportedResult,
  ) => Promise<{ repo: RepoState; diff: DiffSummary } | null>
  commitDiffError: string
  /** Last bridge preview probe (session only, cleared on disconnect). */
  previewProbe: PreviewProbe | null
  probePreview: (url: string) => Promise<void>
  /** Explicit handoff write (PR #18): only when the bridge operator
   * enabled the capability; expectedExisting carries the digests
   * the user previewed, so an unseen change conflicts (409). */
  writeHandoff: (input: {
    markdown: string
    json: string
    expectedExisting: Record<string, string | null>
    expectedRepoId: string
    expectedHead: string
  }, expected: Pick<ExportedRunRecord, 'runId' | 'handoffDigest'>) => Promise<BridgeHandoffWriteOutcome>
  /** Locally verified runner (PR #19): session-only record minted
   * by the bridge; never persisted/imported. verified only while
   * run/head/digest/repo bindings all still hold. */
  verification: VerificationRecord | null
  localVerification: LocalVerification
  /** Repository-identity block on verification qualification (wrong
   * checkout / no exported identity); null when not blocked. */
  verificationBlockedReason: string | null
  verificationRunning: boolean
  runVerification: (commandId: string) => Promise<void>
  /** GitHub read-only observation (PR #20): session-only, minted by
   * the bridge; never persisted. Current only while the exact
   * commit/remote/freshness binding holds. */
  githubObservation: GithubObservation | null
  githubRunning: boolean
  observeGithub: () => Promise<void>
  /** Vercel read-only deployment observation (PR #23): session-only
   * bundle minted by the bridge; never persisted/exported. After
   * disconnect/revocation the bundle stays visible as stale history
   * (connection disconnected), never as current evidence. */
  vercelObservation: VercelObservationBundle | null
  vercelConnection: DeploymentConnection
  vercelRunning: boolean
  observeVercel: () => Promise<void>
  cancelVerification: () => Promise<void>
  /** Spec assistant transport (bridge custody): sends only the
   * exact previewed context to the paired bridge; the workspace
   * never sees a key/account/model choice. */
  proposeSpec: SpecTransport
  /** Register the exact preview with the bridge; it prints a
   * one-time approval code in its terminal (never returned here). */
  /** Retire an abandoned preview approval (frees its slot). */
  retireSpecPreview: (requestId: string) => Promise<void>
  registerSpecPreview: (input: {
    requestId: string
    contextJson: string
  }) => Promise<{ ok: boolean; contextDigest?: string; error?: string }>
  connect: (baseUrl: string, code: string) => Promise<void>
  disconnect: () => Promise<void>
  refresh: () => Promise<RepoState | null>
  error: string
  busy: boolean
}

const POLL_MS = 5000

/** A bridge diff response verifies a result only when its resolved
 * identity is exact: same head commit, and base exactly as requested
 * — explicit null base must come back as the empty-tree diff, a base
 * sha as that range, legacy as the single-commit diff (Dot PR #17
 * P3). Anything else is treated as unavailable, never as evidence. */
function diffIdentityOk(
  body: { commit?: unknown; base?: unknown; diff?: DiffSummary } | null,
  sha: string,
  base: string | null | undefined,
): body is { commit: string; base: string | null; diff: DiffSummary } {
  if (!body?.diff || typeof body.commit !== 'string') return false
  if (!sameCommit(body.commit, sha)) return false
  const diff = body.diff
  if (diff.commit !== undefined && diff.commit !== body.commit) return false
  if (base === undefined)
    return (
      body.base === null &&
      (diff.baseKind === undefined || diff.baseKind === 'single-commit')
    )
  if (base === null)
    return (
      body.base === null &&
      (diff.baseKind === undefined || diff.baseKind === 'empty-tree') &&
      (diff.baseCommit === undefined || diff.baseCommit === null)
    )
  return (
    typeof body.base === 'string' &&
    sameCommit(body.base, base) &&
    (diff.baseKind === undefined || diff.baseKind === 'range') &&
    (diff.baseCommit === undefined ||
      (typeof diff.baseCommit === 'string' &&
        sameCommit(diff.baseCommit, base)))
  )
}

/** Bridge session lives at App level so evidence survives stage switches.
 * Token is memory-only: never stored, never in snapshots/exports. */
export function useBridgeConnection(
  project: string,
  storedResult: ImportedResult | null,
  options?: {
    /** Same validation as manual import (ctx/project/task matching). */
    validateResult?: (text: string) => Validation<AppliedResult>
    onAcceptResult?: (applied: AppliedResult) => void
    /** Changes when the spec changes; pending review revalidates. */
    validationKey?: string
    /** Current spec ctx; expires a result/pin from another spec. */
    currentCtxId?: string
    currentSpecDigest?: string
    resultScope?: ResultScope
    /** Active exported run for the current spec. Exporting a newer run
     * downgrades the previous result/pin at use time (Dot PR #16 P1)
     * and binds repo matching to the recorded base/repository (P2). */
    activeRun?: ExportedRunRecord | null
    /** Locally recorded export even when temporarily inactive (spec
     * drift): strict binding must not bind expired history while an
     * export is outstanding. */
    exportedRun?: ExportedRunHistory | null
  },
): BridgeConnection {
  const importedResult = currentResult(
    storedResult,
    options?.currentCtxId ?? storedResult?.ctxId ?? '',
    options?.exportedRun,
    options?.currentSpecDigest,
    options?.resultScope,
  )
  const [repo, setRepo] = useState<RepoState | null>(null)
  // Strict mode + pin persist per project (PR #10): the release gate
  // must survive reload and the v1->v2 store migration. No token here.
  const [pin, setPin] = useStored<EvidencePin | null>(
    projectKey('evidence-pin', project),
    null,
  )
  const [strict, setStrict] = useStored<StrictEvidence>(
    projectKey('evidence-strict', project),
    null,
  )
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const session = useRef<{ baseUrl: string; token: string; gen: number } | null>(null)
  const generation = useRef(0)
  useLayoutEffect(() => () => {
    session.current = null
    generation.current++
  }, [project])
  const probeSeq = useRef(0)
  const [pendingResult, setPendingResult] = useState<PendingResult | null>(null)
  const [commitDiff, setCommitDiff] = useState<BridgeConnection['commitDiff']>(null)
  const [commitDiffError, setCommitDiffError] = useState('')
  const [commitDiffErrorFor, setCommitDiffErrorFor] = useState<{
    sha: string
    base: string | null | undefined
  } | null>(null)
  const [previewProbe, setPreviewProbe] = useState<PreviewProbe | null>(null)
  const [verification, setVerification] =
    useState<VerificationRecord | null>(null)
  const [verificationRunning, setVerificationRunning] = useState(false)
  const verifySeq = useRef(0)
  const [githubObservation, setGithubObservation] =
    useState<GithubObservation | null>(null)
  const [githubRunning, setGithubRunning] = useState(false)
  const githubSeq = useRef(0)
  const [vercelObservation, setVercelObservation] =
    useState<VercelObservationBundle | null>(null)
  const [vercelConnection, setVercelConnection] =
    useState<DeploymentConnection>({
      state: 'unknown',
      sessionId: null,
      connectedAt: null,
    })
  const [vercelRunning, setVercelRunning] = useState(false)
  const vercelSeq = useRef(0)
  // Disconnect/revocation/failure: prior observations become stale
  // history (PR #22 freshness), never current evidence.
  const invalidateVercel = useCallback(() => {
    vercelSeq.current++
    setVercelRunning(false)
    setVercelConnection((prev) => markVercelStale(prev))
  }, [])
  // Idle expiry (Dot PR #23 P2): arm a timer so the deployment
  // verdict re-renders as stale when the freshness TTL passes,
  // even with no other interaction.
  useEffect(() => {
    const delay = vercelExpiryDelayMs(
      vercelObservation,
      vercelConnection,
      Date.now(),
      DEPLOYMENT_FRESHNESS_MS,
    )
    if (delay === null) return
    const armedFor = vercelObservation
    const timer = setTimeout(() => {
      // Guard against superseding bundles: only the session this
      // timer was armed for may be marked stale by it.
      setVercelConnection((prev) =>
        armedFor && prev.sessionId === armedFor.connection.sessionId
          ? markVercelStale(prev)
          : prev,
      )
    }, delay)
    return () => clearTimeout(timer)
  }, [vercelObservation, vercelConnection])
  // Dismissed file identities are session-scoped: after reload the
  // same unaccepted result is offered for review again, never applied.
  const dismissed = useRef(new Set<string>())
  const fetchedKey = useRef('')
  const callbacks = useRef(options)
  callbacks.current = options
  const pinRef = useRef(pin)
  pinRef.current = pin
  const importedRef = useRef(importedResult)
  importedRef.current = importedResult
  // The export record is the authority for base/repository/run; an
  // existing pin is the fallback only for the exact result it pinned
  // (old snapshot without a record) — a pin for another run must not
  // bind, or block, a different result.
  const expectedBindingFor = useCallback((): ExpectedRunBinding | undefined => {
    const activeRun = callbacks.current?.activeRun
    if (activeRun) return expectedBindingFromRecord(activeRun)
    const pin = pinRef.current
    const result = importedRef.current
    if (pin && result && pin.resultId === resultId(result))
      return expectedBindingFromPin(pin)
    return undefined
  }, [])

  const observe = useCallback(
    (state: RepoState) => {
      setRepo(state)
      // A fresh observation that matches earns (or restores) the pin;
      // a non-matching observation leaves the old pin stale, which
      // evidenceLabel reports as a downgrade. Matching is checked
      // against the active exported run: a superseded result cannot
      // re-earn a pin, and a different repository/base cannot match.
      // Entering bridge mode is explicit strict mode for this
      // project/run, whether or not a match is earned yet.
      setStrict((strict) =>
        nextStrictRecord({
          strict,
          project,
          result: importedResult,
          activeRun: callbacks.current?.activeRun ?? null,
          outstandingRun: callbacks.current?.exportedRun ?? null,
        }),
      )
      // Pin earning waits for the observed run diff (PR #17 S1b):
      // repo state alone no longer raises Repo matched, so a result
      // whose reported changed files mismatch the observed diff can
      // never be pinned. The pin effect below runs when the diff
      // for the imported result arrives.
    },
    [importedResult, project],
  )

  const refresh = useCallback(async (): Promise<RepoState | null> => {
    const active = session.current
    if (!active) return null
    try {
      const res = await fetch(`${active.baseUrl}/api/repo/state`, {
        headers: { authorization: `Bearer ${active.token}` },
      })
      const body = await res.json().catch(() => null)
      // Late response from a dead session must not restore repo/pin.
      if (session.current?.gen !== active.gen) return null
      if (!res.ok || !body?.repo) throw new Error(`bridge state ${res.status}`)
      observe(body.repo as RepoState)
      return body.repo as RepoState
    } catch {
      if (session.current?.gen !== active.gen) return null
      // Bridge went away: visible disconnected state, pin goes stale.
      session.current = null
      probeSeq.current++
      setBusy(false)
      setRepo(null)
      setPendingResult(null)
      setCommitDiff(null)
      setPreviewProbe(null)
      verifySeq.current++
      setVerification(null)
      setVerificationRunning(false)
      githubSeq.current++
      setGithubObservation(null)
      setGithubRunning(false)
      invalidateVercel()
      fetchedKey.current = ''
      setError('Bridge disconnected — evidence gate stays strict until you reconnect or return to manual mode.')
      return null
    }
  }, [observe, invalidateVercel])

  useEffect(() => {
    if (!repo) return
    const timer = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(timer)
  }, [repo, refresh])

  // A result accepted/imported while connected earns its pin only
  // on a COMPLETE verification of the full reported file set
  // against the observed run diff for its exact commit/base, fetched
  // against the current repo observation (Dot PR #17 P2). A recheck
  // proving a path mismatch revokes the pin; a count-only or
  // unavailable recheck downgrades its stored claim. A newer
  // exported run re-runs this against the new binding, so the old
  // result cannot keep (or re-earn) its pin for the new run.
  const activeRun = options?.activeRun ?? null
  const activeRunId = activeRun?.runId ?? null
  useEffect(() => {
    if (!repo || !importedResult?.commit) return
    const forBase =
      importedResult.schemaVersion === 3
        ? importedResult.run.baseCommit
        : undefined
    const diffReady =
      commitDiff &&
      commitDiff.forSha === importedResult.commit.sha &&
      commitDiff.forBase === forBase &&
      commitDiff.repoId === repo.repoId &&
      commitDiff.repoHead === repo.head
    const errorForResult =
      commitDiffError &&
      commitDiffErrorFor?.sha === importedResult.commit.sha &&
      commitDiffErrorFor?.base === forBase
    if (!diffReady && !errorForResult) return
    const next = reconcilePin({
      pin: pinRef.current,
      project,
      result: importedResult,
      repo,
      expected: expectedBindingFor(),
      observedDiff: diffReady ? commitDiff.diff : null,
    })
    if (JSON.stringify(next) !== JSON.stringify(pinRef.current))
      setPin(next)
  }, [
    repo,
    project,
    importedResult,
    commitDiff,
    commitDiffError,
    commitDiffErrorFor,
    activeRunId,
    expectedBindingFor,
  ])

  // Bind on commit, before a disconnect can follow a spec switch, even
  // when the newly active export has no result and no poll has run.
  const connected = Boolean(repo)
  useLayoutEffect(() => {
    if (!connected || (!importedResult && !activeRun)) return
    setStrict((strict) =>
      bindStrictOnContextChange({
        strict,
        connected,
        project,
        result: importedResult,
        activeRun,
        outstandingRun: callbacks.current?.exportedRun ?? null,
      }),
    )
  }, [connected, project, importedResult, activeRun, setStrict])

  const connect = useCallback(
    async (baseUrl: string, code: string) => {
      const gen = ++generation.current
      // A new pairing is a new session (PR #21): session evidence
      // from any previous pairing — verification record, GitHub
      // observation, preview probe, commit diff, pending result —
      // is invalidated up front and must be re-earned against this
      // session's observations. Re-pairing (even to the same repo
      // at the same HEAD) never resurrects stale evidence.
      session.current = null
      probeSeq.current++
      setRepo(null)
      setPendingResult(null)
      setCommitDiff(null)
      setCommitDiffError('')
      setCommitDiffErrorFor(null)
      setPreviewProbe(null)
      verifySeq.current++
      setVerification(null)
      setVerificationRunning(false)
      githubSeq.current++
      setGithubObservation(null)
      setGithubRunning(false)
      invalidateVercel()
      fetchedKey.current = ''
      setBusy(true)
      setError('')
      try {
        if (window.location.protocol === 'file:')
          throw new Error(
            'Pairing from a file:// artifact is refused (opaque origin). Serve the workspace on loopback first — see docs/LOCAL-BRIDGE.md.',
          )
        const base = baseUrl.replace(/\/$/, '')
        const res = await fetch(`${base}/api/pair`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: code.trim() }),
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error ?? `pairing failed (${res.status})`)
        if (gen !== generation.current) return
        session.current = { baseUrl: base, token: body.token, gen }
        observe(body.repo as RepoState)
      } catch (e) {
        if (gen === generation.current)
          setError(e instanceof Error ? e.message : 'Could not reach the bridge.')
      } finally {
        if (gen === generation.current) setBusy(false)
      }
    },
    [observe, invalidateVercel],
  )

  const disconnect = useCallback(async () => {
    const active = session.current
    // Invalidate locally first: in-flight refreshes become stale and
    // cannot restore Repo matched after disconnect.
    session.current = null
    generation.current++
    probeSeq.current++
    setBusy(false)
    setRepo(null)
    setPendingResult(null)
    setCommitDiff(null)
    setPreviewProbe(null)
    verifySeq.current++
    setVerification(null)
    setVerificationRunning(false)
    githubSeq.current++
    setGithubObservation(null)
    setGithubRunning(false)
    invalidateVercel()
    fetchedKey.current = ''
    setError('')
    if (active)
      await fetch(`${active.baseUrl}/api/disconnect`, {
        method: 'POST',
        headers: { authorization: `Bearer ${active.token}` },
      }).catch(() => {})
  }, [invalidateVercel])


  // Result watching: when the bridge reports a new result-file
  // identity, fetch its bytes once and validate exactly like manual
  // import. Valid or not, it waits for explicit review/acceptance.
  const resultMeta = repo?.resultFile
  const resultKey = resultMeta?.exists ? resultFileKey(resultMeta) : ''
  useEffect(() => {
    // Removal or replacement with a dismissed identity invalidates the
    // previous preview and any in-flight fetch for it — before any
    // early return can leave it actionable.
    if (!repo || !resultMeta?.exists || !resultKey || dismissed.current.has(resultKey)) {
      setPendingResult(null)
      fetchedKey.current = ''
      return
    }
    const fetchKey = `${project}:${options?.validationKey ?? ''}:${resultKey}`
    if (fetchedKey.current === fetchKey) return
    // Identity/context changed: the previous preview is no longer
    // actionable while the new one revalidates.
    setPendingResult(null)
    fetchedKey.current = fetchKey
    if (resultMeta.refused || resultMeta.tooLarge) {
      setPendingResult({
        key: resultKey,
        meta: resultMeta,
        applied: null,
        errors: [
          resultMeta.refused ??
            'Result file exceeds 2 MB — trim verification output.',
        ],
      })
      return
    }
    const active = session.current
    if (!active) return
    void (async () => {
      try {
        const res = await fetch(`${active.baseUrl}/api/result`, {
          headers: { authorization: `Bearer ${active.token}` },
        })
        const body = await res.json().catch(() => null)
        // Late response from a dead session / superseded file: ignore.
        if (session.current?.gen !== active.gen) return
        if (fetchedKey.current !== fetchKey) return
        if (!res.ok || typeof body?.content !== 'string') {
          setPendingResult({
            key: resultKey, meta: resultMeta, applied: null,
            errors: [body?.error ?? `bridge result fetch failed (${res.status})`],
          })
          return
        }
        // Content changed between state poll and fetch: wait for the
        // next poll to report the new identity instead of reviewing
        // bytes that do not match the reported hash.
        if (body.resultFile?.sha256 && body.resultFile.sha256 !== resultKey) {
          fetchedKey.current = ''
          return
        }
        const validate = callbacks.current?.validateResult
        if (!validate) return
        const applied = validate(body.content)
        if (
          applied.ok &&
          importedResult &&
          sameResultContent(applied.value.result, importedResult)
        ) {
          setPendingResult(null) // already the accepted run
          return
        }
        setPendingResult({
          key: resultKey,
          meta: resultMeta,
          applied: applied.ok ? applied.value : null,
          errors: applied.ok ? [] : applied.errors,
          text: body.content,
        })
      } catch {
        if (session.current?.gen !== active.gen) return
        fetchedKey.current = '' // retry on next poll
      }
    })()
    // importedResult read for already-accepted suppression; a new
    // accepted run with the same file identity clears via accept path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, resultMeta, resultKey, project, options?.validationKey])

  // Observed commit diff for the run under review (or accepted run).
  // A pending run owns the diff slot: no commit means no diff, never
  // the accepted run's older observed diff compared to new files.
  const diffResult = pendingResult
    ? (pendingResult.applied?.result ?? null)
    : importedResult
  const diffSha = diffResult?.commit?.sha ?? null
  // v3: observed diff is the run range base..head ('none' = explicit
  // null base, diff from the empty tree). Legacy: single commit.
  const diffBase =
    diffResult?.schemaVersion === 3 ? diffResult.run.baseCommit : undefined
  const repoId = repo?.repoId ?? null
  const repoHead = repo?.head ?? null
  useEffect(() => {
    // Clear previous run/SHA evidence before loading the new one.
    // Keyed by repo identity + HEAD (not the poll object): the diff
    // for an exact commit/base is rechecked when the observation it
    // was fetched against changes, not cleared on every poll.
    setCommitDiff(null)
    setCommitDiffError('')
    setCommitDiffErrorFor(null)
    if (!repoId || !repoHead || !diffSha) return
    const active = session.current
    if (!active) return
    let cancelled = false
    const fail = (message: string) => {
      setCommitDiff(null)
      setCommitDiffError(message)
      setCommitDiffErrorFor({ sha: diffSha, base: diffBase })
    }
    void (async () => {
      try {
        const baseParam =
          diffBase === undefined
            ? ''
            : `&base=${encodeURIComponent(diffBase ?? 'none')}`
        const res = await fetch(
          `${active.baseUrl}/api/repo/commit-diff?sha=${encodeURIComponent(diffSha)}${baseParam}`,
          { headers: { authorization: `Bearer ${active.token}` } },
        )
        const body = await res.json().catch(() => null)
        if (cancelled || session.current?.gen !== active.gen) return
        if (!res.ok || !body?.diff) {
          fail('Reported commit was not found in the bound repository.')
          return
        }
        if (!diffIdentityOk(body, diffSha, diffBase)) {
          fail('Bridge diff identity did not match the reported commit/base — treated as unavailable.')
          return
        }
        setCommitDiffError('')
        setCommitDiffErrorFor(null)
        setCommitDiff({
          commit: body.commit,
          diff: body.diff,
          forSha: diffSha,
          forBase: diffBase,
          repoId,
          repoHead,
        })
      } catch {
        if (!cancelled && session.current?.gen === active.gen)
          fail('Could not fetch the observed commit diff from the bridge.')
      }
    })()
    return () => { cancelled = true }
  }, [repoId, repoHead, diffSha, diffBase])

  const probePreview = useCallback(async (url: string) => {
    const active = session.current
    if (!active) {
      setError('Connect the bridge before probing a preview.')
      return
    }
    // Hide the previous result as soon as a new probe starts; a
    // failure must not leave the old success/badge visible.
    const seq = ++probeSeq.current
    setPreviewProbe(null)
    setBusy(true)
    try {
      const res = await fetch(`${active.baseUrl}/api/preview/probe`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${active.token}`,
          'content-type': 'application/json',
        },
        // Explicit user action in Testing confirms this exact URL/port.
        body: JSON.stringify({ url, confirmed: true }),
      })
      const body = await res.json().catch(() => null)
      if (session.current?.gen !== active.gen || probeSeq.current !== seq) return
      if (!res.ok || !body?.probe)
        throw new Error(body?.error ?? `preview probe failed (${res.status})`)
      setPreviewProbe(body.probe as PreviewProbe)
      setError('')
    } catch (e) {
      if (session.current?.gen === active.gen && probeSeq.current === seq)
        setError(e instanceof Error ? e.message : 'Preview probe failed.')
    } finally {
      if (session.current?.gen === active.gen && probeSeq.current === seq) setBusy(false)
    }
  }, [])

  const writeHandoff = useCallback(
    async (input: {
      markdown: string
      json: string
      expectedExisting: Record<string, string | null>
      expectedRepoId: string
      expectedHead: string
    }, expected: Pick<ExportedRunRecord, 'runId' | 'handoffDigest'>): Promise<BridgeHandoffWriteOutcome> => {
      const active = session.current
      if (!active) return { ok: false, outcome: 'not-written', error: 'Connect the bridge before writing the handoff.' }
      setBusy(true)
      try {
        const res = await fetch(`${active.baseUrl}/api/handoff/write`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${active.token}`,
            'content-type': 'application/json',
          },
          // The confirm click in Development is the explicit action;
          // the bridge re-checks capability, content, and digests.
          body: JSON.stringify({ confirmed: true, ...input }),
        })
        const body = await res.json().catch(() => null)
        if (!res.ok) {
          const error = typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`
          return body?.outcome === 'not-written'
            ? { ok: false, outcome: 'not-written', error }
            : unconfirmedWrite(error)
        }
        if (body?.ok !== true || body.runId !== expected.runId || body.handoffDigest !== expected.handoffDigest)
          return unconfirmedWrite('the bridge did not confirm the requested run and digest')
        if (session.current?.gen === active.gen) {
          if (body?.repo) observe(body.repo as RepoState)
          setError('')
        }
        return { ok: true }
      } catch {
        return unconfirmedWrite('network error')
      } finally {
        if (session.current?.gen === active.gen) setBusy(false)
      }
    },
    [observe],
  )

  const runVerification = useCallback(
    async (commandId: string) => {
      const active = session.current
      const result = importedRef.current
      const activeRun = callbacks.current?.activeRun ?? null
      if (!active || !repo) {
        setError('Connect the bridge before running verification.')
        return
      }
      // Locally verified binds the accepted v3 run: no result, a
      // legacy result, or a superseded run cannot earn it.
      if (!result || result.schemaVersion !== 3 || !activeRun ||
          activeRun.runId !== result.run.runId) {
        setError('Local verification requires the accepted result of the active exported run.')
        return
      }
      if (repo.dirty) {
        setError('Working tree is dirty — locally verified requires a clean tree at the bound head.')
        return
      }
      // Repository-bound qualification: never run (let alone qualify)
      // in a checkout other than the one recorded at export.
      const repoBlock = verificationRepoBlock({ repo, activeRun })
      if (repoBlock) {
        setError(repoBlock)
        return
      }
      const seq = ++verifySeq.current
      setVerification(null)
      setVerificationRunning(true)
      setError('')
      try {
        const res = await fetch(`${active.baseUrl}/api/verify/run`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${active.token}`,
            'content-type': 'application/json',
          },
          // Explicit click confirms this allowlisted command; the
          // workspace sends only its id plus the run binding.
          body: JSON.stringify({
            confirmed: true,
            commandId,
            runId: result.run.runId,
            ctxId: result.ctxId,
            specDigest: result.run.specDigest,
            handoffDigest: result.run.handoffDigest,
            expectedRepoId: repo.repoId,
            expectedHead: repo.head,
          }),
        })
        const body = await res.json().catch(() => null)
        if (session.current?.gen !== active.gen || verifySeq.current !== seq)
          return
        if (!res.ok)
          throw new Error(body?.error ?? `verification failed (${res.status})`)
        const record = validateVerificationRecord(body?.verification)
        if (!record)
          throw new Error('Bridge returned a malformed verification record — treated as no evidence.')
        // The record must echo exactly what was requested; anything
        // else is not evidence for this run.
        if (
          record.commandId !== commandId ||
          record.runId !== result.run.runId ||
          record.ctxId !== result.ctxId ||
          record.specDigest !== result.run.specDigest ||
          record.handoffDigest !== result.run.handoffDigest ||
          record.repoId !== repo.repoId ||
          record.head !== repo.head
        )
          throw new Error('Verification record binding did not match the request — treated as no evidence.')
        setVerification(record)
        if (body?.repo) observe(body.repo as RepoState)
      } catch (e) {
        if (session.current?.gen === active.gen && verifySeq.current === seq)
          setError(e instanceof Error ? e.message : 'Verification failed.')
      } finally {
        if (session.current?.gen === active.gen && verifySeq.current === seq)
          setVerificationRunning(false)
      }
    },
    [repo, observe],
  )

  const cancelVerification = useCallback(async () => {
    const active = session.current
    if (!active) return
    await fetch(`${active.baseUrl}/api/verify/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${active.token}` },
    }).catch(() => {})
  }, [])

  const observeGithub = useCallback(async () => {
    const active = session.current
    if (!active || !repo) {
      setError('Connect the bridge before observing GitHub.')
      return
    }
    const seq = ++githubSeq.current
    setGithubObservation(null)
    setGithubRunning(true)
    setError('')
    try {
      const res = await fetch(`${active.baseUrl}/api/github/observe`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${active.token}`,
          'content-type': 'application/json',
        },
        // Explicit click; the workspace supplies no repo/commit/token.
        body: JSON.stringify({ confirmed: true }),
      })
      const body = await res.json().catch(() => null)
      if (session.current?.gen !== active.gen || githubSeq.current !== seq)
        return
      if (!res.ok)
        throw new Error(body?.error ?? `GitHub observation failed (${res.status})`)
      const observation = validateGithubObservation(body?.observation)
      if (!observation)
        throw new Error('Bridge returned a malformed GitHub observation — treated as no evidence.')
      // Must echo the operator binding + exact local HEAD requested.
      if (
        observation.repository.toLowerCase() !== (repo.capabilities?.githubRepo ?? '').toLowerCase() ||
        observation.commit.toLowerCase() !== repo.head.toLowerCase() ||
        observation.localHead.toLowerCase() !== repo.head.toLowerCase()
      )
        throw new Error('GitHub observation binding did not match the bound repo/HEAD — treated as no evidence.')
      setGithubObservation(observation)
      if (body?.repo) observe(body.repo as RepoState)
    } catch (e) {
      if (session.current?.gen === active.gen && githubSeq.current === seq)
        setError(e instanceof Error ? e.message : 'GitHub observation failed.')
    } finally {
      if (session.current?.gen === active.gen && githubSeq.current === seq)
        setGithubRunning(false)
    }
  }, [repo, observe])

  const observeVercel = useCallback(async () => {
    const active = session.current
    if (!active || !repo) {
      setError('Connect the bridge before observing Vercel.')
      return
    }
    const seq = ++vercelSeq.current
    setVercelRunning(true)
    setError('')
    try {
      const res = await fetch(`${active.baseUrl}/api/vercel/observe`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${active.token}`,
          'content-type': 'application/json',
        },
        // Explicit click; the workspace supplies no project/team/token.
        body: JSON.stringify({ confirmed: true }),
      })
      const body = await res.json().catch(() => null)
      if (session.current?.gen !== active.gen || vercelSeq.current !== seq)
        return
      if (!res.ok)
        throw new Error(body?.error ?? `Vercel observation failed (${res.status})`)
      const bundle = validateVercelBundle(body?.observation)
      if (!bundle)
        throw new Error('Bridge returned a malformed Vercel observation — treated as no evidence.')
      // Must echo the operator binding the bridge advertised.
      if (
        bundle.binding.project !== (repo.capabilities?.vercelProject ?? '') ||
        bundle.binding.team !== (repo.capabilities?.vercelTeam ?? null)
      )
        throw new Error('Vercel observation binding did not match the operator-bound project/team — treated as no evidence.')
      setVercelObservation(bundle)
      setVercelConnection(bundle.connection)
      if (body?.repo) observe(body.repo as RepoState)
    } catch (e) {
      // Every failed current-generation refresh — network rejection,
      // HTTP error (revocation/rate limit), malformed success, or
      // binding mismatch — invalidates prior evidence to stale
      // while preserving the error (Dot PR #23 P2). Stale-marking
      // must not bump the sequence, or this very error would be
      // suppressed as superseded.
      if (session.current?.gen === active.gen && vercelSeq.current === seq) {
        setVercelConnection((prev) => markVercelStale(prev))
        setError(e instanceof Error ? e.message : 'Vercel observation failed.')
      }
    } finally {
      if (session.current?.gen === active.gen && vercelSeq.current === seq)
        setVercelRunning(false)
    }
  }, [repo, observe])

  const registerSpecPreview = useCallback(
    async ({ requestId, contextJson }: { requestId: string; contextJson: string }) => {
      const active = session.current
      if (!active) return { ok: false, error: 'not-enabled' }
      try {
        const res = await fetch(`${active.baseUrl}/api/spec-assistant/preview`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${active.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ requestId, contextJson }),
        })
        const body = await res.json().catch(() => null)
        if (session.current?.gen !== active.gen) return { ok: false, error: 'cancelled' }
        if (!res.ok)
          return { ok: false, error: isSpecAssistantErrorCode(body?.code) ? body.code : 'network' }
        return { ok: true, contextDigest: body?.contextDigest as string | undefined }
      } catch {
        return { ok: false, error: 'network' }
      }
    },
    [],
  )

  const retireSpecPreview = useCallback(async (requestId: string) => {
    const active = session.current
    if (!active) return
    await fetch(`${active.baseUrl}/api/spec-assistant/cancel`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${active.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ requestId }),
    }).catch(() => {})
  }, [])

  const proposeSpec: SpecTransport = useCallback(
    async ({ requestId, contextJson, approvalCode, signal }) => {
      const active = session.current
      if (!active) return { ok: false, error: 'not-enabled' }
      // Cancel/close/edit must propagate to the bridge, not just
      // stop the browser wait (Dot PR #27 P2). Fire-and-forget with
      // a fresh request; already-accepted provider work may count.
      const onAbort = () => {
        void fetch(`${active.baseUrl}/api/spec-assistant/cancel`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${active.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ requestId }),
        }).catch(() => {})
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      try {
        const res = await fetch(`${active.baseUrl}/api/spec-assistant/propose`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${active.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ confirmed: true, requestId, contextJson, approvalCode }),
          signal,
        })
        const body = await res.json().catch(() => null)
        if (session.current?.gen !== active.gen)
          return { ok: false, error: 'cancelled' }
        if (!res.ok)
          return {
            ok: false,
            error: isSpecAssistantErrorCode(body?.code) ? body.code : 'network',
          }
        return { ok: true, proposals: body?.proposals }
      } catch {
        return {
          ok: false,
          error: signal.aborted ? 'cancelled' : 'network',
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    [],
  )

  const fetchObservedDiff = useCallback(
    async (result: ImportedResult): Promise<DiffSummary | null> => {
      const active = session.current
      if (!active || !result.commit) return null
      const baseParam =
        result.schemaVersion === 3
          ? `&base=${encodeURIComponent(result.run.baseCommit ?? 'none')}`
          : ''
      try {
        const res = await fetch(
          `${active.baseUrl}/api/repo/commit-diff?sha=${encodeURIComponent(result.commit.sha)}${baseParam}`,
          { headers: { authorization: `Bearer ${active.token}` } },
        )
        const body = await res.json().catch(() => null)
        if (session.current?.gen !== active.gen) return null
        if (!res.ok || !body?.diff) return null
        const base =
          result.schemaVersion === 3 ? result.run.baseCommit : undefined
        if (!diffIdentityOk(body, result.commit.sha, base)) return null
        return body.diff as DiffSummary
      } catch {
        return null
      }
    },
    [],
  )

  const fetchStrictSnapshot = useCallback(
    async (
      result: ImportedResult,
    ): Promise<{ repo: RepoState; diff: DiffSummary } | null> => {
      const before = await refresh()
      if (!before) return null
      const diff = await fetchObservedDiff(result)
      if (!diff) return null
      const after = await refresh()
      if (!after || !sameRepoObservation(before, after)) return null
      return { repo: after, diff }
    },
    [refresh, fetchObservedDiff],
  )

  const label = evidenceLabel({
    result: storedResult,
    repo,
    pin,
    currentCtxId: options?.currentCtxId,
    currentSpecDigest: options?.currentSpecDigest,
    resultScope: options?.resultScope,
    exportedRun: options?.exportedRun,
    activeRun: options?.activeRun ?? null,
  })
  return {
    repo,
    pin,
    label,
    expectedBinding: expectedBindingFor(),
    repoMatchRequired: evidenceGateRequired({ connected, strict, project, result: importedResult, activeRun }),
    // Explicit manual mode: the only way the stricter gate relaxes.
    returnToManual: () => { setPin(null); setStrict(null) },
    isConnected: () => Boolean(session.current),
    pendingResult,
    acceptPendingResult: () => {
      if (!pendingResult?.applied) return
      // Bound to the currently observed file identity: a removed or
      // replaced result file makes the preview unactionable.
      if (!repo?.resultFile?.exists || resultFileKey(repo.resultFile) !== pendingResult.key) {
        setPendingResult(null)
        fetchedKey.current = ''
        return
      }
      const validate = callbacks.current?.validateResult
      if (!validate) return
      // Fresh validation against current ctx/tasks/checklist: the
      // preview-time application must not overwrite intervening edits.
      const fresh = revalidatePending(pendingResult, validate)
      if (!fresh.ok) {
        setPendingResult({ ...pendingResult, applied: null, errors: fresh.errors })
        return
      }
      callbacks.current?.onAcceptResult?.(fresh.value)
      setPendingResult(null)
    },
    dismissPendingResult: () => {
      if (pendingResult) dismissed.current.add(pendingResult.key)
      setPendingResult(null)
    },
    commitDiff,
    commitDiffError,
    fetchObservedDiff,
    fetchStrictSnapshot,
    previewProbe,
    probePreview,
    verification,
    localVerification: locallyVerified({
      record: verification,
      repo,
      result: importedResult,
      activeRun: options?.activeRun ?? null,
      currentCtxId: options?.currentCtxId,
    }),
    verificationRunning,
    verificationBlockedReason: verificationRepoBlock({
      repo,
      activeRun: options?.activeRun ?? null,
    }),
    runVerification,
    githubObservation,
    githubRunning,
    observeGithub,
    vercelObservation,
    vercelConnection,
    vercelRunning,
    observeVercel,
    proposeSpec,
    registerSpecPreview,
    retireSpecPreview,
    cancelVerification,
    writeHandoff,
    connect,
    disconnect,
    refresh,
    error,
    busy,
  }
}

export function BridgePanel({
  bridge,
  importedResult,
  notify,
}: {
  bridge: BridgeConnection
  importedResult: ImportedResult | null
  notify: (text: string) => void
}) {
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:4317')
  const [code, setCode] = useState('')
  const { repo, label } = bridge
  const mismatch =
    repo && importedResult
      ? matchResultToRepo(
          importedResult,
          repo,
          bridge.expectedBinding,
          bridge.commitDiff &&
            bridge.commitDiff.forSha === importedResult.commit?.sha &&
            bridge.commitDiff.forBase ===
              (importedResult.schemaVersion === 3
                ? importedResult.run.baseCommit
                : undefined)
            ? bridge.commitDiff.diff
            : undefined,
        )
      : null
  return (
    <div className="bridge-panel">
      <div className="section-eyebrow section-gap">LOCAL BRIDGE ({[
        'READ-ONLY',
        repo?.capabilities?.handoffWrite ? 'HANDOFF WRITE' : null,
        repo?.capabilities?.verify ? 'VERIFICATION RUNNER' : null,
        repo?.capabilities?.githubReadonly ? 'GITHUB READ-ONLY' : null,
        repo?.capabilities?.vercelReadonly ? 'VERCEL READ-ONLY' : null,
      ].filter(Boolean).join(' + ')} · RESULT WATCHING)</div>
      {!repo ? (
        <>
          <p className="handoff-note">
            Run <code>bun bridge/bridge.ts --repo &lt;path&gt;</code> in your
            repository, then pair with the code it prints. Add{' '}
            <code>--allow-handoff-write</code> only if the workspace may
            write the handoff files into the repository root on your
            explicit confirmation. Add{' '}
            <code>--allow-verify-trusted-repo --verify-command '[&quot;bun&quot;,&quot;test&quot;,&quot;tests/&quot;]'</code>{' '}
            to allowlist exact verification commands (argv, no shell)
            for selected-command local verification evidence (other required checks are not established). Trusted repository code
            only: commands run with your user privileges, not
            sandboxed. Add{' '}
            <code>--github-repo owner/name</code> with{' '}
            <code>BIKINPAKEAI_GITHUB_TOKEN</code> set in the bridge
            environment for read-only GitHub commit/PR/CI observation
            (token stays in the bridge, never in this workspace). Add{' '}
            <code>--vercel-project &lt;idOrName&gt;</code> (plus{' '}
            <code>--vercel-team &lt;teamIdOrSlug&gt;</code> for team
            projects) with <code>BIKINPAKEAI_VERCEL_TOKEN</code> set in
            the bridge environment for read-only Vercel deployment
            observation (no deploy/promote/mutation; token stays in
            the bridge).
            Manual export/import and
            manual verification keep working without any of these.
          </p>
          <label className="bridge-field">
            Bridge URL
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              aria-label="Bridge URL"
            />
          </label>
          <label className="bridge-field">
            Pairing code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              aria-label="Pairing code"
              placeholder="6-digit code from bridge terminal"
            />
          </label>
          {(bridge.label.stale || bridge.repoMatchRequired) && (
            <>
              <p className="handoff-note" role="status">
                Evidence: <strong>Agent reported</strong>{bridge.label.stale ? ' — repo match stale' : ' — bridge mode, no repo match yet'}.
                Release stays gated on Repo matched until you reconnect or
                explicitly return to manual mode.
              </p>
              <button
                type="button"
                className="secondary-btn full-width"
                onClick={() => bridge.returnToManual()}
              >
                Return to manual mode (accept Agent reported)
              </button>
            </>
          )}
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={bridge.busy || !code.trim()}
            onClick={() =>
              void bridge.connect(baseUrl, code).then(() => setCode(''))
            }
          >
            <Link2 size={13} />
            Connect bridge
          </button>
        </>
      ) : (
        <>
          <p className="handoff-note" role="status">
            <FolderGit2 size={13} /> {repo.repoName} · {repo.branch} · HEAD{' '}
            {repo.head.slice(0, 7)} ·{' '}
            {repo.dirty
              ? `${repo.changedFiles.length} changed file(s)`
              : 'clean tree'}
          </p>
          {repo.changedFiles.slice(0, 8).map((f) => (
            <p className="handoff-note bridge-file" key={f.path}>
              {f.status} {f.path}
            </p>
          ))}
          {importedResult && (
            <p className="handoff-note" role="status">
              Evidence: <strong>{label.label}</strong>
              {label.label === 'Repo matched' && label.bindingNote &&
                ` — ${label.bindingNote}`}
              {label.stale &&
                ' — repo match stale or result superseded, reconnect/re-check or import the active run result to restore'}
              {mismatch && !mismatch.matched && !label.stale &&
                ` — ${mismatch.reasons.join('; ')}`}
            </p>
          )}

          {repo.resultFile && (
            <p className="handoff-note" role="status">
              Watching <code>{repo.resultFile.name}</code>:{' '}
              {repo.resultFile.exists
                ? repo.resultFile.refused
                  ? repo.resultFile.refused
                  : repo.resultFile.tooLarge
                    ? 'present but over the 2 MB cap'
                    : `present (${repo.resultFile.size} bytes, sha ${repo.resultFile.sha256?.slice(0, 8)})`
                : 'not present yet'}
            </p>
          )}
          {bridge.pendingResult && (
            <div className="handoff-note" role="alert">
              {bridge.pendingResult.applied ? (
                <>
                  <strong>New result available — review.</strong>{' '}
                  {bridge.pendingResult.applied.result.agent.name} ·{' '}
                  {bridge.pendingResult.applied.result.status} ·{' '}
                  {bridge.pendingResult.applied.result.ctxId}
                  {bridge.pendingResult.applied.result.commit
                    ? ` · commit ${bridge.pendingResult.applied.result.commit.sha.slice(0, 7)}`
                    : ' · no commit'}
                  {' — not applied yet; accepting replaces the current run.'}
                  <button
                    type="button"
                    className="secondary-btn full-width"
                    onClick={() => {
                      bridge.acceptPendingResult()
                      notify('Accepted bridge-detected result (Agent reported)')
                    }}
                  >
                    Accept result
                  </button>
                </>
              ) : (
                <>
                  <strong>Result file quarantined — nothing applied.</strong>{' '}
                  {bridge.pendingResult.errors.join(' ')}
                </>
              )}
              <button
                type="button"
                className="secondary-btn full-width"
                onClick={() => bridge.dismissPendingResult()}
              >
                Dismiss
              </button>
            </div>
          )}
          {repo.diff && repo.diff.totalFiles > 0 && (
            <>
              <p className="handoff-note" role="status">
                Observed working-tree diff: {repo.diff.totalFiles} file(s),{' '}
                +{repo.diff.additions} −{repo.diff.deletions}
                {repo.diff.truncated ? ' (list truncated)' : ''}
              </p>
              {repo.diff.files.slice(0, 8).map((f) => (
                <p className="handoff-note bridge-file" key={f.path}>
                  {f.path} {f.binary ? '(binary)' : `+${f.additions} −${f.deletions}`}
                </p>
              ))}
            </>
          )}
          {bridge.commitDiff && bridge.commitDiff.forSha === (bridge.pendingResult ? bridge.pendingResult.applied?.result.commit?.sha : importedResult?.commit?.sha) && (
            <>
              <p className="handoff-note" role="status">
                Observed run diff {bridge.commitDiff.commit.slice(0, 7)}:{' '}
                {bridge.commitDiff.diff.totalFiles} file(s),{' '}
                +{bridge.commitDiff.diff.additions} −{bridge.commitDiff.diff.deletions}
                {bridge.commitDiff.diff.truncated ? ' (list truncated)' : ''}
              </p>
              {bridge.commitDiff.diff.files.slice(0, 8).map((f) => (
                <p className="handoff-note bridge-file" key={f.path}>
                  {f.path} {f.binary ? '(binary)' : `+${f.additions} −${f.deletions}`}
                </p>
              ))}
              {(() => {
                const reported = (
                  bridge.pendingResult?.applied?.result ?? importedResult
                )?.changedFiles.map((f) => f.path) ?? []
                const completePaths = bridge.commitDiff.diff.paths
                const cmp = compareChangedFiles(
                  reported,
                  completePaths ??
                    bridge.commitDiff.diff.files.map((f) => f.path),
                )
                return cmp.onlyReported.length || cmp.onlyObserved.length ? (
                  <p className="handoff-note" role="status">
                    Reported vs observed differ:
                    {cmp.onlyReported.length
                      ? ` only reported: ${cmp.onlyReported.join(', ')}.`
                      : ''}
                    {cmp.onlyObserved.length
                      ? ` only observed: ${cmp.onlyObserved.join(', ')}.`
                      : ''}
                    {bridge.commitDiff.diff.truncated && !completePaths
                      ? ' Comparison incomplete: observed file list truncated with no complete path set (count-only; pin/strict release held).'
                      : ''}
                  </p>
                ) : (
                  <p className="handoff-note" role="status">
                    {bridge.commitDiff.diff.truncated && !completePaths
                      ? 'Visible reported/observed entries match by subset + count only; comparison incomplete: no complete path set (pin/strict release held).'
                      : 'Reported changed files match the observed run diff (complete path set verified).'}
                  </p>
                )
              })()}
            </>
          )}
          {bridge.commitDiffError && (
            <p className="handoff-note import-error" role="alert">
              {bridge.commitDiffError}
            </p>
          )}
          {repo.capabilities?.verify && (
            <>
              <p className="handoff-note" role="status">
                Local verification (operator-allowlisted, no shell,
                trusted code only — your privileges, not sandboxed):{' '}
                {bridge.localVerification.verified
                  ? <strong>Selected command locally verified</strong>
                  : bridge.verification
                    ? `not verified — ${bridge.localVerification.reason ?? bridge.verification.outcome}`
                    : 'not run yet'}
                {bridge.verification &&
                  ` · ${bridge.verification.argv.join(' ')} · exit ${bridge.verification.exitCode ?? '—'} · ${(bridge.verification.durationMs / 1000).toFixed(1)}s${bridge.verification.truncated ? ' · output truncated' : ''}`}
              </p>
              {bridge.verificationBlockedReason && (
                <p className="handoff-note import-error" role="alert">
                  {bridge.verificationBlockedReason}
                </p>
              )}
              {(repo.capabilities.verifyCommands ?? []).map((command) => (
                <button
                  key={command.id}
                  type="button"
                  className="secondary-btn full-width"
                  disabled={bridge.verificationRunning || repo.dirty || !importedResult || Boolean(bridge.verificationBlockedReason)}
                  onClick={() => void bridge.runVerification(command.id)}
                >
                  Run verification: {command.argv.join(' ')}
                </button>
              ))}
              {bridge.verificationRunning && (
                <button
                  type="button"
                  className="secondary-btn full-width"
                  onClick={() => void bridge.cancelVerification()}
                >
                  Cancel verification
                </button>
              )}
              {bridge.verification?.output && (
                <pre className="handoff-note bridge-file" aria-label="Verification output tail">
                  {bridge.verification.output.slice(-1200)}
                </pre>
              )}
            </>
          )}
          {repo.capabilities?.githubReadonly && (
            <>
              <p className="handoff-note" role="status">
                GitHub (read-only, operator-bound{' '}
                {repo.capabilities.githubRepo}):{' '}
                {(() => {
                  const ev = githubEvidence(bridge.githubObservation, repo.head)
                  const obs = bridge.githubObservation
                  if (!obs) return 'not observed yet'
                  return (
                    <>
                      <strong>{ev.label}</strong>
                      {ev.reason ? ` — ${ev.reason}` : ''} · commit{' '}
                      {obs.commit.slice(0, 7)} · CI {obs.ci.state}
                      {obs.ci.total > 0 &&
                        ` (${obs.ci.passed}/${obs.ci.total} passed)`}
                      {obs.ci.state === 'missing' &&
                        ' — no checks reported, not a pass'}
                      {obs.branches.length > 0 &&
                        ` · branch ${obs.branches.join(', ')}`}
                      {obs.ci.incomplete &&
                        ' · CI list incomplete (partial, not a pass)'}
                      {obs.pullRequests.length > 0 &&
                        ` · PR ${obs.pullRequests.map((pr) => `#${pr.number} ${pr.state}`).join(', ')}`}
                      {` · observed ${new Date(obs.observedAt).toLocaleTimeString()}`}
                      {' — remote provenance only, not locally verified or deployment proof'}
                    </>
                  )
                })()}
              </p>
              {bridge.githubObservation?.ci.checks.slice(0, 8).map((check) => (
                <p className="handoff-note bridge-file" key={check.name}>
                  {check.state} {check.name}
                </p>
              ))}
              <button
                type="button"
                className="secondary-btn full-width"
                disabled={bridge.githubRunning}
                onClick={() => void bridge.observeGithub()}
              >
                {bridge.githubRunning ? 'Observing GitHub…' : 'Observe GitHub (read-only)'}
              </button>
            </>
          )}
          {repo.capabilities?.vercelReadonly && (
            <>
              <p className="handoff-note" role="status">
                Vercel (read-only, operator-bound{' '}
                {repo.capabilities.vercelProject}
                {repo.capabilities.vercelTeam
                  ? ` in team ${repo.capabilities.vercelTeam}`
                  : ' in the token owner personal account'}
                ): {bridge.vercelObservation
                  ? `${bridge.vercelObservation.observations.length} deployment(s) observed · production pointer ${bridge.vercelObservation.productionPointer}${bridge.vercelObservation.incomplete ? ' · incomplete' : ''}${bridge.vercelConnection.state !== 'connected' ? ' · stale (disconnected/revoked — re-observe)' : ''} — see Deploy stage for revision correlation; ready is not health or serving`
                  : 'not observed yet'}
              </p>
              <button
                type="button"
                className="secondary-btn full-width"
                disabled={bridge.vercelRunning}
                onClick={() => void bridge.observeVercel()}
              >
                {bridge.vercelRunning ? 'Observing Vercel…' : 'Observe Vercel deployments (read-only)'}
              </button>
            </>
          )}
          <button
            type="button"
            className="secondary-btn full-width"
            onClick={() => void bridge.refresh()}
          >
            Refresh repo state
          </button>
          <button
            type="button"
            className="secondary-btn full-width"
            onClick={() =>
              void bridge.disconnect().then(() => notify('Bridge disconnected'))
            }
          >
            <Unlink size={13} />
            Disconnect bridge
          </button>
        </>
      )}
      {bridge.error && (
        <p className="handoff-note import-error" role="alert">
          {bridge.error}
        </p>
      )}
    </div>
  )
}

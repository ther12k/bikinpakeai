import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderGit2, Link2, Unlink } from 'lucide-react'
import {
  evidenceLabel,
  matchResultToRepo,
  createPin,
  bindStrictOnImport,
  evidenceGateRequired,
  resultId,
  type EvidencePin,
  type RepoState,
  type StrictEvidence,
} from '../bridge-evidence'
import type { ImportedResult } from '../result-import'
import { useStored } from '../model'
import { projectKey } from '../storage-keys'

export type BridgeConnection = {
  repo: RepoState | null
  pin: EvidencePin | null
  label: ReturnType<typeof evidenceLabel>
  /** True while connected or after a match: release gate stays strict
   * across disconnect until explicit manual mode. */
  repoMatchRequired: boolean
  returnToManual: () => void
  connect: (baseUrl: string, code: string) => Promise<void>
  disconnect: () => Promise<void>
  refresh: () => Promise<void>
  error: string
  busy: boolean
}

const POLL_MS = 5000

/** Bridge session lives at App level so evidence survives stage switches.
 * Token is memory-only: never stored, never in snapshots/exports. */
export function useBridgeConnection(
  project: string,
  importedResult: ImportedResult | null,
): BridgeConnection {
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

  const observe = useCallback(
    (state: RepoState) => {
      setRepo(state)
      // A fresh observation that matches earns (or restores) the pin;
      // a non-matching observation leaves the old pin stale, which
      // evidenceLabel reports as a downgrade.
      // Entering bridge mode is explicit strict mode for this
      // project/run, whether or not a match is earned yet.
      setStrict({
        project,
        resultId: importedResult ? resultId(importedResult) : null,
      })
      if (importedResult && matchResultToRepo(importedResult, state).matched)
        setPin(createPin(project, importedResult, state))
    },
    [importedResult, project],
  )

  const refresh = useCallback(async () => {
    const active = session.current
    if (!active) return
    try {
      const res = await fetch(`${active.baseUrl}/api/repo/state`, {
        headers: { authorization: `Bearer ${active.token}` },
      })
      const body = await res.json().catch(() => null)
      // Late response from a dead session must not restore repo/pin.
      if (session.current?.gen !== active.gen) return
      if (!res.ok || !body?.repo) throw new Error(`bridge state ${res.status}`)
      observe(body.repo as RepoState)
    } catch {
      if (session.current?.gen !== active.gen) return
      // Bridge went away: visible disconnected state, pin goes stale.
      session.current = null
      setRepo(null)
      setError('Bridge disconnected — evidence gate stays strict until you reconnect or return to manual mode.')
    }
  }, [observe])

  useEffect(() => {
    if (!repo) return
    const timer = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(timer)
  }, [repo, refresh])

  // Bind strict mode to a newly imported run immediately while the
  // bridge is active, not at the next observation/fetch.
  useEffect(() => {
    setStrict((strict) =>
      bindStrictOnImport({
        strict,
        connected: Boolean(repo),
        project,
        result: importedResult,
      }),
    )
  }, [repo, project, importedResult])

  const connect = useCallback(
    async (baseUrl: string, code: string) => {
      const gen = ++generation.current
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
    [observe],
  )

  const disconnect = useCallback(async () => {
    const active = session.current
    // Invalidate locally first: in-flight refreshes become stale and
    // cannot restore Repo matched after disconnect.
    session.current = null
    generation.current++
    setRepo(null)
    setError('')
    if (active)
      await fetch(`${active.baseUrl}/api/disconnect`, {
        method: 'POST',
        headers: { authorization: `Bearer ${active.token}` },
      }).catch(() => {})
  }, [])

  const label = evidenceLabel({ result: importedResult, repo, pin })
  return {
    repo,
    pin,
    label,
    repoMatchRequired: evidenceGateRequired({ connected: Boolean(repo), strict, project, result: importedResult }),
    // Explicit manual mode: the only way the stricter gate relaxes.
    returnToManual: () => { setPin(null); setStrict(null) },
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
      ? matchResultToRepo(importedResult, repo)
      : null
  return (
    <div className="bridge-panel">
      <div className="section-eyebrow section-gap">LOCAL BRIDGE (READ-ONLY)</div>
      {!repo ? (
        <>
          <p className="handoff-note">
            Run <code>bun bridge/bridge.ts --repo &lt;path&gt;</code> in your
            repository, then pair with the code it prints. Manual
            export/import keeps working without it.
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
              {label.stale &&
                ' — repo match stale, reconnect/re-check to restore'}
              {mismatch && !mismatch.matched && !label.stale &&
                ` — ${mismatch.reasons.join('; ')}`}
            </p>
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

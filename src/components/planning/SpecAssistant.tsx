import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ShieldCheck, Sparkles } from 'lucide-react'
import type { ProjectPlan } from '../../planning'
import {
  SPEC_ASSISTANT_ERRORS,
  SPEC_ASSISTANT_PROVIDER,
  SpecAssistantSession,
  type SpecSessionState,
  type SpecTransport,
} from '../../spec-assistant'

/**
 * Optional spec assistant panel — bridge/server custody only.
 *
 * The provider key lives only in the operator's bridge process,
 * bound to a specific account. There is deliberately NO add-key
 * option/UI and no browser-direct provider call: this panel sends
 * only the exact context the user previewed and confirmed to the
 * paired bridge endpoint. Without a paired, operator-enabled
 * bridge the assistant is unavailable and manual planning is the
 * fully supported default. Proposals never mutate the plan;
 * accepting one criterion goes through normal updatePlan.
 * See docs/BYOK-SPEC-ASSISTANT.md.
 */
export function SpecAssistant({
  plan,
  onChange,
  transport,
  registerPreview,
  retirePreview,
  enabled,
  account,
  model,
}: {
  plan: ProjectPlan
  onChange: (plan: ProjectPlan) => void
  transport: SpecTransport | null
  registerPreview:
    | ((input: { requestId: string; contextJson: string }) => Promise<{
        ok: boolean
        contextDigest?: string
        error?: string
      }>)
    | null
  retirePreview: ((requestId: string) => Promise<void>) | null
  enabled: boolean
  account: string | null
  model: string | null
}) {
  const [open, setOpen] = useState(false)
  const session = useRef<SpecAssistantSession | null>(null)
  if (!session.current) session.current = new SpecAssistantSession()
  const [, setTick] = useState(0)
  const refresh = () => setTick((t) => t + 1)
  const state: SpecSessionState = session.current.state
  const planRef = useRef(plan)
  planRef.current = plan

  const previewRequestId = useRef<string | null>(null)
  const retire = () => {
    const id = previewRequestId.current
    previewRequestId.current = null
    if (id && retirePreview) void retirePreview(id)
  }
  // Plan edits outside an accepted append discard preview/results,
  // abort in-flight sends, and retire the bridge approval slot
  // (accept moves the fingerprint first).
  useEffect(() => {
    const before = session.current?.state.phase
    session.current?.planChanged(plan)
    if (before === 'preview' && session.current?.state.phase !== 'preview') retire()
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan])

  // Bridge disconnect / capability loss discards transient state.
  useEffect(() => {
    if (!enabled) {
      session.current?.reset()
      refresh()
    }
  }, [enabled])

  useEffect(
    () => () => {
      retire()
      session.current?.reset()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const [approvalCode, setApprovalCode] = useState('')
  const [contextDigest, setContextDigest] = useState<string | null>(null)
  const [registerError, setRegisterError] = useState('')
  const review = () => {
    setApprovalCode('')
    setContextDigest(null)
    setRegisterError('')
    retire()
    // Local-only: building/showing the preview sends nothing to
    // the bridge. Registration is a separate explicit action.
    session.current?.review(planRef.current)
    refresh()
  }
  const register = async () => {
    const state = session.current?.state
    if (state?.phase !== 'preview' || !registerPreview) return
    setRegisterError('')
    previewRequestId.current = state.preview.requestId
    const registered = await registerPreview({
      requestId: state.preview.requestId,
      contextJson: state.preview.contextJson,
    })
    // Late registration for a superseded preview must not set
    // digest/error state for the current one — and must retire the
    // slot it just created: retire() during the in-flight register
    // could not know registration would land (Gemini PR #27 P3),
    // otherwise the approval slot leaks until its 5-minute expiry.
    if (previewRequestId.current !== state.preview.requestId) {
      if (registered.ok && retirePreview)
        void retirePreview(state.preview.requestId)
      return
    }
    if (!registered.ok) {
      setRegisterError(
        'Could not register this preview with the bridge. Nothing was sent.',
      )
      return
    }
    setContextDigest(registered.contextDigest ?? null)
  }
  const send = async () => {
    if (!transport) return
    const sending = session.current!.send(planRef.current, transport, approvalCode.trim())
    refresh()
    await sending
    setApprovalCode('')
    refresh()
  }
  const accept = (itemId: string) => {
    const next = session.current?.accept(itemId, planRef.current)
    refresh()
    if (next) onChange(next)
  }

  return (
    <section className="spec-assistant" aria-label="Spec assistant (optional)">
      <button
        type="button"
        className="spec-assistant-toggle"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            // Collapse = close: retire preview, cancel in-flight.
            retire()
            if (session.current?.state.phase === 'sending') session.current.cancel()
            else session.current?.reset()
            setApprovalCode('')
            setContextDigest(null)
            refresh()
          }
          setOpen(!open)
        }}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>Spec assistant (optional)</span>
        <span className="spec-assistant-hint">
          {enabled
            ? `Bridge custody · ${account ?? 'operator account'}`
            : 'Manual planning available'}
        </span>
        <ChevronDown size={13} aria-hidden="true" className={open ? 'rotated' : ''} />
      </button>
      {open && (
        <div className="spec-assistant-body">
          {!enabled ? (
            <p className="spec-assistant-copy">
              <ShieldCheck size={12} aria-hidden="true" /> The assistant
              runs only through the operator's bridge with server-side
              key custody for a specific account — there is
              intentionally no add-key option in this app, and the
              browser never sees the key. Pair a bridge started with{' '}
              <code>--spec-assistant-account</code> to enable it. Until
              then, planning manually here is the supported path — it
              is fully functional without any key.
            </p>
          ) : (
            <>
              <p className="spec-assistant-copy">
                <ShieldCheck size={12} aria-hidden="true" /> Reviews the
                exact context you preview below for specification gaps
                via {SPEC_ASSISTANT_PROVIDER}
                {model ? ` (${model})` : ''} under the operator account{' '}
                <strong>{account}</strong>. The key stays on the bridge;
                nothing is sent until you confirm, proposals never
                change your plan by themselves, and usage may cost the
                operator money.
              </p>
              {state.phase === 'idle' && (
                <div className="spec-assistant-actions">
                  <button type="button" className="secondary-btn small-btn" onClick={review}>
                    Review context
                  </button>
                  <span>Builds the exact preview locally; sends nothing.</span>
                </div>
              )}
              {state.phase === 'preview' && (
                <div className="spec-assistant-preview">
                  <p className="spec-assistant-note">
                    Exact context that will be sent ({state.preview.contextBytes} bytes).
                    Only this allowlisted projection leaves the workspace.
                  </p>
                  <pre className="spec-assistant-context">{state.preview.contextJson}</pre>
                  {!contextDigest && (
                    <div className="spec-assistant-actions">
                      <button type="button" className="secondary-btn small-btn" onClick={() => void register()}>
                        Register with bridge
                      </button>
                      <span>Sends exactly this preview to your paired bridge for approval; nothing goes to the provider yet.</span>
                    </div>
                  )}
                  <p className="spec-assistant-note">
                    After registering, the bridge terminal shows an approval link and a
                    one-time code for exactly this preview
                    {contextDigest ? ` (sha256:${contextDigest.slice(0, 12)})` : ''}.
                    Open the link to inspect and approve the exact
                    context on the bridge page, then enter the code
                    here — neither appears in this app.
                  </p>
                  {registerError && (
                    <p className="spec-assistant-error" role="alert">{registerError}</p>
                  )}
                  <div className="spec-assistant-actions">
                    <label>
                      Bridge approval code{' '}
                      <input
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={approvalCode}
                        onChange={(e) => setApprovalCode(e.target.value)}
                        placeholder="6-digit code"
                      />
                    </label>
                    <button
                      type="button"
                      className="primary-btn small-btn"
                      disabled={!/^\d{6}$/.test(approvalCode.trim()) || !contextDigest}
                      onClick={() => void send()}
                    >
                      Send this context via bridge
                    </button>
                    <button
                      type="button"
                      className="secondary-btn small-btn"
                      onClick={() => {
                        retire()
                        session.current?.reset()
                        refresh()
                      }}
                    >
                      Discard preview
                    </button>
                  </div>
                </div>
              )}
              {state.phase === 'sending' && (
                <div className="spec-assistant-actions" role="status">
                  <span>
                    Sending previewed context via bridge… Cancel asks the
                    bridge to stop; provider work already accepted may
                    still count.
                  </span>
                  <button
                    type="button"
                    className="secondary-btn small-btn"
                    onClick={() => {
                      session.current?.cancel()
                      refresh()
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {state.phase === 'error' && (
                <>
                  <p className="spec-assistant-error" role="alert">
                    {SPEC_ASSISTANT_ERRORS[state.error]}
                  </p>
                  <div className="spec-assistant-actions">
                    <button type="button" className="secondary-btn small-btn" onClick={review}>
                      Review context again
                    </button>
                  </div>
                </>
              )}
              {state.phase === 'results' && (
                <div className="spec-assistant-results">
                  {state.items.length === 0 ? (
                    <p className="spec-assistant-copy">
                      No gaps or criteria were suggested.
                    </p>
                  ) : (
                    <ul>
                      {state.items.map((item) => (
                        <li key={item.id}>
                          {item.finding && <p>{item.finding}</p>}
                          {item.criterion && (
                            <p className="spec-assistant-criterion">{item.criterion}</p>
                          )}
                          {item.status === 'pending' ? (
                            <div className="spec-assistant-item-actions">
                              <button
                                type="button"
                                className="secondary-btn small-btn"
                                onClick={() => accept(item.id)}
                              >
                                {item.criterion ? 'Add criterion' : 'Acknowledge finding'}
                              </button>
                              <button
                                type="button"
                                className="secondary-btn small-btn"
                                onClick={() => {
                                  session.current?.reject(item.id)
                                  refresh()
                                }}
                              >
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="spec-assistant-status">{item.status}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="spec-assistant-actions">
                    <button type="button" className="secondary-btn small-btn" onClick={review}>
                      Review context again
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}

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
  enabled,
  account,
  model,
}: {
  plan: ProjectPlan
  onChange: (plan: ProjectPlan) => void
  transport: SpecTransport | null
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

  // Plan edits outside an accepted append discard preview/results
  // and abort in-flight sends (accept moves the fingerprint first).
  useEffect(() => {
    session.current?.planChanged(plan)
    refresh()
  }, [plan])

  // Bridge disconnect / capability loss discards transient state.
  useEffect(() => {
    if (!enabled) {
      session.current?.reset()
      refresh()
    }
  }, [enabled])

  useEffect(() => () => session.current?.reset(), [])

  const review = () => {
    session.current?.review(planRef.current)
    refresh()
  }
  const send = async () => {
    if (!transport) return
    const sending = session.current!.send(planRef.current, transport)
    refresh()
    await sending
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
        onClick={() => setOpen(!open)}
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
                  <div className="spec-assistant-actions">
                    <button type="button" className="primary-btn small-btn" onClick={() => void send()}>
                      Send this context via bridge
                    </button>
                    <button
                      type="button"
                      className="secondary-btn small-btn"
                      onClick={() => {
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
                  <span>Sending previewed context via bridge…</span>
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

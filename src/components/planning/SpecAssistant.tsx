import { useEffect, useRef, useState } from 'react'
import { ChevronDown, KeyRound, Sparkles } from 'lucide-react'
import type { ProjectPlan } from '../../planning'
import {
  SPEC_ASSISTANT_ERRORS,
  SPEC_ASSISTANT_MODEL,
  SPEC_ASSISTANT_PROVIDER,
  SpecAssistantSession,
} from '../../spec-assistant'

type Props = {
  plan: ProjectPlan
  onChange: (plan: ProjectPlan) => void
  notify: (message: string) => void
}

/**
 * Optional BYOK spec assistant panel (PR #25). Collapsed by default;
 * manual planning is fully usable without a key. The key lives only
 * in the session object (memory, this mount): closing the panel,
 * leaving Planning, or reloading ends its lifetime. Nothing is sent
 * before the user reviews the exact context and explicitly sends it.
 * Accepting a criterion appends it via onChange — the normal
 * updatePlan path with its normal invalidation.
 */
export function SpecAssistant({ plan, onChange, notify }: Props) {
  const sessionRef = useRef<SpecAssistantSession | null>(null)
  if (!sessionRef.current) sessionRef.current = new SpecAssistantSession()
  const session = sessionRef.current
  const [, setVersion] = useState(0)
  const bump = () => setVersion((v) => v + 1)
  const [open, setOpen] = useState(false)
  const [keyInput, setKeyInput] = useState('')

  // Leaving Planning unmounts the panel: end the key's lifetime.
  useEffect(() => () => session.clearKey(), [session])

  // A manual plan edit (or import) discards preview/results and
  // aborts an in-flight request. An append accepted from the current
  // batch updates the session's expected draft first, so siblings
  // stay actionable.
  const fingerprint = JSON.stringify(plan)
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    const before = session.state.phase
    session.planChanged(plan)
    if (session.state.phase !== before) bump()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint])

  const toggle = () => {
    if (open) {
      // Closing the assistant ends the key's lifetime.
      session.clearKey()
      setKeyInput('')
    }
    setOpen(!open)
    bump()
  }

  const useKey = () => {
    if (session.setKey(keyInput)) {
      setKeyInput('')
      notify('Key set for this session only. Nothing has been sent.')
    } else {
      notify(SPEC_ASSISTANT_ERRORS['no-key'])
    }
    bump()
  }

  const send = async () => {
    const pending = session.send(plan)
    bump()
    await pending
    bump()
  }

  const accept = (itemId: string) => {
    const next = session.accept(itemId, plan)
    if (next) {
      onChange(next)
      notify('Criterion added. Approvals and evidence follow the normal plan-change rules.')
    }
    bump()
  }

  const state = session.state
  return (
    <section className="spec-assistant" aria-label="Spec assistant (optional)">
      <button
        type="button"
        className="spec-assistant-toggle"
        aria-expanded={open}
        onClick={toggle}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>Spec assistant (optional)</span>
        <span className="spec-assistant-hint">
          {session.hasKey ? 'Key set for this session' : 'Bring your own key'}
        </span>
        <ChevronDown size={13} aria-hidden="true" className={open ? 'rotated' : ''} />
      </button>
      {open && (
        <div className="spec-assistant-body">
          <p className="spec-assistant-copy">
            Optionally ask {SPEC_ASSISTANT_PROVIDER} ({SPEC_ASSISTANT_MODEL}) to
            review this plan for specification gaps and suggest acceptance
            criteria. Nothing is sent until you review the exact context and
            choose to send it. Suggestions never change your plan by
            themselves — you accept or reject each one. Manual planning works
            fully without a key.
          </p>
          {!session.hasKey ? (
            <div className="spec-assistant-keyrow">
              <label htmlFor="spec-assistant-key">
                <KeyRound size={12} aria-hidden="true" /> {SPEC_ASSISTANT_PROVIDER} API key
              </label>
              <input
                id="spec-assistant-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={keyInput}
                onChange={(event) => setKeyInput(event.target.value)}
                placeholder="Session only — never saved"
              />
              <button type="button" className="secondary-btn small-btn" onClick={useKey}>
                Use key
              </button>
              <p className="spec-assistant-note">
                The key is kept in this tab's memory only: never saved to
                storage, snapshots, exports, or handoffs, and cleared when
                you close this panel, leave Planning, or reload. Browser
                memory is not an OS keychain — same-origin scripts could
                access it. Entering a key does not test it or send anything.
              </p>
            </div>
          ) : (
            <div className="spec-assistant-actions">
              <span className="spec-assistant-note">Key set for this session.</span>
              {state.phase !== 'preview' && state.phase !== 'sending' && (
                <button
                  type="button"
                  className="secondary-btn small-btn"
                  onClick={() => {
                    session.review(plan)
                    bump()
                  }}
                >
                  Review context
                </button>
              )}
              <button
                type="button"
                className="secondary-btn small-btn"
                onClick={() => {
                  session.clearKey()
                  setKeyInput('')
                  bump()
                }}
              >
                Clear key
              </button>
            </div>
          )}

          {state.phase === 'preview' && (
            <div className="spec-assistant-preview">
              <p className="spec-assistant-copy">
                Exactly this context ({state.request.contextBytes} bytes) will
                be sent to {SPEC_ASSISTANT_PROVIDER} ({SPEC_ASSISTANT_MODEL}).
                No repository files, board data, approvals, handoffs, or
                environment values are included. Usage may cost money on
                your provider account; the provider also receives ordinary
                connection metadata, and <code>store: false</code> is not a
                zero-retention guarantee.
              </p>
              <pre className="spec-assistant-context" tabIndex={0}>
                {state.request.contextJson}
              </pre>
              <details>
                <summary>Exact request body ({state.request.bodyBytes} bytes, without headers)</summary>
                <pre className="spec-assistant-context" tabIndex={0}>
                  {state.request.bodyJson}
                </pre>
              </details>
              <div className="spec-assistant-actions">
                <button type="button" className="primary-btn small-btn" onClick={send}>
                  Send this context to {SPEC_ASSISTANT_PROVIDER}
                </button>
                <button
                  type="button"
                  className="secondary-btn small-btn"
                  onClick={() => {
                    session.review(plan)
                    bump()
                  }}
                >
                  Rebuild preview
                </button>
              </div>
            </div>
          )}

          {state.phase === 'sending' && (
            <div className="spec-assistant-actions" role="status">
              <span>Waiting for {SPEC_ASSISTANT_PROVIDER}…</span>
              <button
                type="button"
                className="secondary-btn small-btn"
                onClick={() => {
                  session.cancel()
                  bump()
                }}
              >
                Cancel
              </button>
            </div>
          )}

          {state.phase === 'error' && (
            <p className="spec-assistant-error" role="alert">
              {SPEC_ASSISTANT_ERRORS[state.error]} A new attempt requires a
              fresh review.
            </p>
          )}

          {state.phase === 'results' && (
            <div className="spec-assistant-results">
              {state.items.length === 0 && (
                <p className="spec-assistant-copy">
                  No gaps or criteria were suggested. That does not mean the
                  plan is complete.
                </p>
              )}
              {state.items.some((i) => i.kind === 'gap') && (
                <>
                  <h4>Specification gaps</h4>
                  <ul>
                    {state.items
                      .filter((i) => i.kind === 'gap')
                      .map((item) => (
                        <li key={item.id}>
                          <p>{item.finding}</p>
                          {item.criterion && (
                            <p className="spec-assistant-criterion">
                              Suggested criterion: {item.criterion}
                            </p>
                          )}
                          <ItemActions
                            status={item.status}
                            acceptLabel={item.criterion ? 'Add criterion' : 'Acknowledge finding'}
                            onAccept={() => accept(item.id)}
                            onReject={() => {
                              session.reject(item.id)
                              bump()
                            }}
                          />
                        </li>
                      ))}
                  </ul>
                </>
              )}
              {state.items.some((i) => i.kind === 'criterion') && (
                <>
                  <h4>Suggested acceptance criteria</h4>
                  <ul>
                    {state.items
                      .filter((i) => i.kind === 'criterion')
                      .map((item) => (
                        <li key={item.id}>
                          <p className="spec-assistant-criterion">{item.criterion}</p>
                          <ItemActions
                            status={item.status}
                            acceptLabel="Add criterion"
                            onAccept={() => accept(item.id)}
                            onReject={() => {
                              session.reject(item.id)
                              bump()
                            }}
                          />
                        </li>
                      ))}
                  </ul>
                </>
              )}
              <p className="spec-assistant-note">
                Adding a criterion does not declare a gap resolved; it goes
                through the normal plan-change rules (approvals cleared,
                downstream stages marked for review).
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function ItemActions({
  status,
  acceptLabel,
  onAccept,
  onReject,
}: {
  status: string
  acceptLabel: string
  onAccept: () => void
  onReject: () => void
}) {
  if (status !== 'pending')
    return <span className="spec-assistant-status">{status}</span>
  return (
    <span className="spec-assistant-item-actions">
      <button type="button" className="secondary-btn small-btn" onClick={onAccept}>
        {acceptLabel}
      </button>
      <button type="button" className="secondary-btn small-btn" onClick={onReject}>
        Reject
      </button>
    </span>
  )
}

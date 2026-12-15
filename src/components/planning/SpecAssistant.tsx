import { useState } from 'react'
import { ChevronDown, ShieldAlert, Sparkles } from 'lucide-react'

/**
 * Optional BYOK spec assistant panel (PR #25) — DEFERRED for real
 * keys (Dot review P2 at be12a07, 88/100).
 *
 * The consent/preview/validation/proposal logic in
 * src/spec-assistant.ts is built and tested, but inviting users to
 * paste a normal OpenAI API key into browser JavaScript conflicts
 * with OpenAI's API-key safety guidance: memory-only custody,
 * explicit consent, and honest warnings do not put the provider key
 * outside client code. So this panel deliberately offers NO key
 * field and NO send path. Real-key use stays unavailable until an
 * bridge/server-side custody is configured by the operator on
 * their own server for a specific account (Rizky decision: no
 * add-key option/UI at all). Manual planning is
 * fully available meanwhile; nothing is sent anywhere.
 * See docs/BYOK-SPEC-ASSISTANT.md.
 */
export function SpecAssistant() {
  const [open, setOpen] = useState(false)
  return (
    <section className="spec-assistant" aria-label="Spec assistant (optional, deferred)">
      <button
        type="button"
        className="spec-assistant-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>Spec assistant (optional)</span>
        <span className="spec-assistant-hint">Deferred — manual planning available</span>
        <ChevronDown size={13} aria-hidden="true" className={open ? 'rotated' : ''} />
      </button>
      {open && (
        <div className="spec-assistant-body">
          <p className="spec-assistant-copy">
            <ShieldAlert size={12} aria-hidden="true" /> A specification-gap
            assistant is designed and its safety logic is tested, but it is{' '}
            <strong>not available for real API keys yet</strong>. Putting a
            provider key into browser JavaScript conflicts with{' '}
            <a
              href="https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety"
              target="_blank"
              rel="noreferrer"
            >
              OpenAI's API-key safety guidance
            </a>
            , so this panel deliberately has no key field and sends nothing.
          </p>
          <p className="spec-assistant-copy">
            It will only be enabled when the operator configures
            bridge/server-side custody on their own server for a specific
            account — there is intentionally no add-key option in this app,
            and the browser will never see the key. Explicit context preview
            and per-change accept/reject remain as designed in{' '}
            <code>docs/BYOK-SPEC-ASSISTANT.md</code>. Until then, planning
            manually here is the supported path — it is fully functional
            without any key.
          </p>
        </div>
      )}
    </section>
  )
}

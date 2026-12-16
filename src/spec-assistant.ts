import type { ProjectPlan } from './planning'

/**
 * Optional spec assistant — bridge/server custody only
 * (docs/BYOK-SPEC-ASSISTANT.md).
 *
 * The provider key lives only in the operator's bridge process,
 * bound to a specific account configured out-of-band. There is no
 * add-key UI and no browser-direct provider transport in this
 * module (removed, not merely disabled): the workspace sends only
 * the exact user-previewed context to the paired bridge endpoint,
 * and the bridge alone attaches the key. Manual planning is the
 * default and remains fully functional without a bridge.
 *
 * Nothing is sent before the user reviews the exact context and
 * explicitly sends it; proposals never mutate the plan — accepting
 * one criterion appends it through the normal updatePlan path.
 */

export const SPEC_ASSISTANT_PROVIDER = 'OpenAI'
export const SPEC_ASSISTANT_MODEL = 'gpt-4.1-mini-2025-04-14'

export const MAX_CONTEXT_BYTES = 12 * 1024
export const MAX_RESPONSE_BYTES = 64 * 1024
export const MAX_CONTENT_BYTES = 8 * 1024
export const MAX_FINDING_BYTES = 480
export const MAX_CRITERION_BYTES = 320
export const MAX_ITEMS_PER_LIST = 4
export const MAX_CONTEXT_ITEMS = 200
export const REQUEST_TIMEOUT_MS = 30_000

const encoder = new TextEncoder()
export const utf8Bytes = (text: string) => encoder.encode(text).length

export type SpecAssistantErrorCode =
  | 'not-enabled'
  | 'too-large'
  | 'invalid-context'
  | 'busy'
  | 'duplicate'
  | 'budget'
  | 'unauthorized'
  | 'rate-limited'
  | 'rejected'
  | 'unavailable'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'stale'
  | 'invalid-response'

/** Fixed user copy. Raw provider bodies/errors are never surfaced. */
export const SPEC_ASSISTANT_ERRORS: Record<SpecAssistantErrorCode, string> = {
  'not-enabled':
    'The spec assistant is not enabled on this bridge. You can continue planning manually.',
  'too-large':
    "This draft can't be previewed for sending. You can continue planning manually.",
  'invalid-context':
    "This draft can't be previewed for sending. You can continue planning manually.",
  busy: 'A spec review is already running. Wait for it to finish.',
  duplicate: 'That review was already sent. Review the current draft to send again.',
  budget:
    'The bridge spec-review limit for this session is reached. Restart the bridge or continue planning manually.',
  unauthorized:
    'The bridge provider account did not accept the request. The operator should check the bridge configuration.',
  'rate-limited': 'The provider limited this request. Try again later.',
  rejected: 'The provider rejected the request. Nothing was changed.',
  unavailable: 'The provider is temporarily unavailable. Try again later.',
  network: 'Could not reach the bridge spec assistant. Nothing was changed.',
  timeout: 'The request timed out. Nothing was changed.',
  cancelled: 'Request canceled.',
  stale: 'The plan changed. Review the current draft before sending again.',
  'invalid-response': "The assistant didn't return usable suggestions. Nothing was changed.",
}

export const isSpecAssistantErrorCode = (
  value: unknown,
): value is SpecAssistantErrorCode =>
  typeof value === 'string' &&
  Object.prototype.hasOwnProperty.call(SPEC_ASSISTANT_ERRORS, value)

export type SpecContext = {
  overview: string
  requirements: { text: string }[]
  flows: { name: string; steps: string }[]
  criteria: string[]
}

/**
 * Allowlisted projection of the plan. IDs, priority, branch, note and
 * scope flags are omitted; no repository, board, approval, handoff or
 * environment data is ever attached.
 */
export function buildSpecContext(plan: ProjectPlan): SpecContext {
  return {
    overview: plan.overview,
    requirements: plan.requirements.map((r) => ({ text: r.text })),
    flows: plan.flows.map((f) => ({ name: f.name, steps: f.steps })),
    criteria: [...(plan.criteria ?? [])],
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))

/**
 * Strict validation of a previewed context string (bridge side):
 * exact projection shape only — unknown fields, wrong types, or
 * oversized lists fail closed. Returns the parsed context; the
 * bridge forwards the original string unchanged.
 */
const isWellFormed = (t: string) => {
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = t.charCodeAt(i + 1)
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

export function validateSpecContext(contextJson: unknown): SpecContext | null {
  if (typeof contextJson !== 'string' || !isWellFormed(contextJson)) return null
  if (utf8Bytes(contextJson) > MAX_CONTEXT_BYTES) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(contextJson)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !exactKeys(parsed, ['overview', 'requirements', 'flows', 'criteria']))
    return null
  const { overview, requirements, flows, criteria } = parsed
  if (typeof overview !== 'string') return null
  if (!Array.isArray(requirements) || requirements.length > MAX_CONTEXT_ITEMS) return null
  for (const item of requirements)
    if (!isRecord(item) || !exactKeys(item, ['text']) || typeof item.text !== 'string')
      return null
  if (!Array.isArray(flows) || flows.length > MAX_CONTEXT_ITEMS) return null
  for (const item of flows)
    if (
      !isRecord(item) ||
      !exactKeys(item, ['name', 'steps']) ||
      typeof item.name !== 'string' ||
      typeof item.steps !== 'string'
    )
      return null
  if (!Array.isArray(criteria) || criteria.length > MAX_CONTEXT_ITEMS) return null
  for (const item of criteria) if (typeof item !== 'string') return null
  // Canonical-form binding: duplicate keys, non-canonical escapes,
  // or ill-formed Unicode would make validated/approved/forwarded
  // bytes diverge. Only the exact JSON.stringify(...,2) form the
  // workspace preview produces is admitted.
  const strings: string[] = [overview, ...criteria]
  for (const item of requirements) strings.push((item as {text:string}).text)
  for (const item of flows) strings.push((item as {name:string}).name, (item as {steps:string}).steps)
  if (strings.some((t) => !isWellFormed(t))) return null
  if (JSON.stringify(parsed, null, 2) !== contextJson) return null
  return parsed as SpecContext
}

export const PROPOSAL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['gaps', 'criteria'],
  properties: {
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['finding', 'criterion'],
        properties: {
          finding: { type: 'string' },
          criterion: { type: ['string', 'null'] },
        },
      },
    },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['criterion'],
        properties: { criterion: { type: 'string' } },
      },
    },
  },
} as const

export type SpecPreview = {
  requestId: string
  contextJson: string
  contextBytes: number
}

export type SpecPreviewResult =
  | { ok: true; preview: SpecPreview }
  | { ok: false; error: SpecAssistantErrorCode }

export const isSpecRequestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$/.test(value)

export function newSpecRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return uuid
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * Build and freeze the exact preview. The preview renders
 * `contextJson`; the bridge forwards that string byte-for-byte as
 * the provider user message. No truncation: over-cap drafts block.
 */
export function buildSpecPreview(
  plan: ProjectPlan,
  requestId: string = newSpecRequestId(),
): SpecPreviewResult {
  if (!isSpecRequestId(requestId)) return { ok: false, error: 'invalid-context' }
  const contextJson = JSON.stringify(buildSpecContext(plan), null, 2)
  const contextBytes = utf8Bytes(contextJson)
  if (contextBytes > MAX_CONTEXT_BYTES) return { ok: false, error: 'too-large' }
  return { ok: true, preview: { requestId, contextJson, contextBytes } }
}

export const normalizeCriterion = (text: string) =>
  text.trim().replace(/\s+/g, ' ').toLowerCase()

export type SpecGap = { finding: string; criterion: string | null }
export type SpecProposals = { gaps: SpecGap[]; criteria: string[] }

function validPlainText(
  value: unknown,
  maxBytes: number,
  activeKey: string,
): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    utf8Bytes(value) <= maxBytes &&
    !(activeKey && value.includes(activeKey))
  )
}

/**
 * Strict validation of a proposals object. Any violation rejects
 * the whole result; nothing is repaired. Used by the bridge (with
 * the operator key, so a key echo is rejected) and re-run by the
 * client before display (bridge output is untrusted too).
 */
export function validateProposalObject(
  parsed: unknown,
  existingCriteria: readonly string[],
  activeKey = '',
): SpecProposals | null {
  if (!isRecord(parsed) || !exactKeys(parsed, ['gaps', 'criteria'])) return null
  const { gaps, criteria } = parsed
  if (!Array.isArray(gaps) || gaps.length > MAX_ITEMS_PER_LIST) return null
  if (!Array.isArray(criteria) || criteria.length > MAX_ITEMS_PER_LIST) return null

  const outGaps: SpecGap[] = []
  for (const gap of gaps) {
    if (!isRecord(gap) || !exactKeys(gap, ['finding', 'criterion'])) return null
    if (!validPlainText(gap.finding, MAX_FINDING_BYTES, activeKey)) return null
    if (
      gap.criterion !== null &&
      !validPlainText(gap.criterion, MAX_CRITERION_BYTES, activeKey)
    )
      return null
    outGaps.push({ finding: gap.finding, criterion: gap.criterion })
  }
  const outCriteria: string[] = []
  for (const item of criteria) {
    if (!isRecord(item) || !exactKeys(item, ['criterion'])) return null
    if (!validPlainText(item.criterion, MAX_CRITERION_BYTES, activeKey)) return null
    outCriteria.push(item.criterion)
  }
  const seen = new Set(existingCriteria.map(normalizeCriterion))
  for (const criterion of [
    ...outGaps.flatMap((g) => (g.criterion ? [g.criterion] : [])),
    ...outCriteria,
  ]) {
    const normalized = normalizeCriterion(criterion)
    if (seen.has(normalized)) return null
    seen.add(normalized)
  }
  return { gaps: outGaps, criteria: outCriteria }
}

/** Strict validation of the proposal JSON inside message.content. */
export function validateProposals(
  content: string,
  existingCriteria: readonly string[],
  activeKey = '',
): SpecProposals | null {
  if (utf8Bytes(content) > MAX_CONTENT_BYTES) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return null
  }
  return validateProposalObject(parsed, existingCriteria, activeKey)
}

/**
 * Append one accepted criterion. Returns null (no-op) when the
 * criterion already exists; otherwise a new plan with only
 * `criteria` changed, for the normal updatePlan path.
 */
export function appendCriterion(
  plan: ProjectPlan,
  criterion: string,
): ProjectPlan | null {
  const existing = plan.criteria ?? []
  if (existing.some((c) => normalizeCriterion(c) === normalizeCriterion(criterion)))
    return null
  return { ...plan, criteria: [...existing, criterion] }
}

export type ProposalItemStatus = 'pending' | 'accepted' | 'rejected' | 'acknowledged'
export type ProposalItem = {
  id: string
  kind: 'gap' | 'criterion'
  finding?: string
  criterion: string | null
  status: ProposalItemStatus
}

export type SpecSessionState =
  | { phase: 'idle' }
  | { phase: 'preview'; preview: SpecPreview }
  | { phase: 'sending' }
  | { phase: 'results'; items: ProposalItem[] }
  | { phase: 'error'; error: SpecAssistantErrorCode }

/** Transport to the paired bridge endpoint only. The workspace
 * supplies the frozen preview; it can never supply a key, account,
 * model, endpoint, or prompt. */
export type SpecTransport = (input: {
  requestId: string
  contextJson: string
  /** One-time code printed only in the bridge terminal, bound to
   * the exact preview digest/account/session (bridge-owned
   * approval; a client-asserted flag is not consent proof). */
  approvalCode: string
  signal: AbortSignal
}) => Promise<
  | { ok: true; proposals: unknown }
  | { ok: false; error: SpecAssistantErrorCode }
>

/**
 * Transient session controller: frozen preview, one-shot consent,
 * freshness. Nothing here is persisted and no key ever enters it.
 * A plan edit discards preview/results and aborts an in-flight
 * request; the one exception is an append accepted from the current
 * batch, whose siblings stay actionable (duplicates rechecked).
 */
export class SpecAssistantSession {
  #abort: AbortController | null = null
  #expectedFingerprint: string | null = null
  #requestSeq = 0
  state: SpecSessionState = { phase: 'idle' }

  /** Transient data never serializes beyond the phase. */
  toJSON() {
    return { phase: this.state.phase }
  }

  /** Build the frozen preview locally. Sends nothing. */
  review(plan: ProjectPlan, requestId?: string): SpecSessionState {
    const result = buildSpecPreview(plan, requestId)
    if (!result.ok) {
      this.state = { phase: 'error', error: result.error }
      return this.state
    }
    this.#expectedFingerprint = JSON.stringify(plan)
    this.state = { phase: 'preview', preview: result.preview }
    return this.state
  }

  /**
   * One-shot send: consent is consumed before transport, so a
   * double click or a retry after error/cancel cannot reuse the
   * preview. A new attempt requires a fresh review.
   */
  async send(
    plan: ProjectPlan,
    transport: SpecTransport,
    approvalCode: string,
  ): Promise<SpecSessionState> {
    if (this.state.phase !== 'preview') return this.state
    if (JSON.stringify(plan) !== this.#expectedFingerprint) {
      this.#discardTransient()
      this.state = { phase: 'error', error: 'stale' }
      return this.state
    }
    const { requestId, contextJson } = this.state.preview
    const seq = ++this.#requestSeq
    const abort = new AbortController()
    this.#abort = abort
    this.state = { phase: 'sending' }
    let result: Awaited<ReturnType<SpecTransport>>
    try {
      result = await transport({ requestId, contextJson, approvalCode, signal: abort.signal })
    } catch {
      result = { ok: false, error: abort.signal.aborted ? 'cancelled' : 'network' }
    }
    // Late response after cancel/edit/project switch: ignore.
    if (seq !== this.#requestSeq || this.state.phase !== 'sending')
      return this.state
    this.#abort = null
    if (!result.ok) {
      this.state = { phase: 'error', error: result.error }
      return this.state
    }
    // Client revalidation: bridge output is untrusted.
    const proposals = validateProposalObject(result.proposals, plan.criteria ?? [])
    if (!proposals) {
      this.state = { phase: 'error', error: 'invalid-response' }
      return this.state
    }
    const items: ProposalItem[] = [
      ...proposals.gaps.map((gap, i) => ({
        id: `gap-${i}`,
        kind: 'gap' as const,
        finding: gap.finding,
        criterion: gap.criterion,
        status: 'pending' as const,
      })),
      ...proposals.criteria.map((criterion, i) => ({
        id: `criterion-${i}`,
        kind: 'criterion' as const,
        criterion,
        status: 'pending' as const,
      })),
    ]
    this.state = { phase: 'results', items }
    return this.state
  }

  cancel() {
    if (this.state.phase !== 'sending') return
    this.#requestSeq++
    this.#abort?.abort()
    this.#abort = null
    this.state = { phase: 'error', error: 'cancelled' }
  }

  /** Discard everything transient (bridge disconnect / unmount). */
  reset() {
    this.#discardTransient()
    this.state = { phase: 'idle' }
  }

  /**
   * Called when the plan changes outside an accepted append from
   * this batch (manual edit, import, project switch remounts the
   * panel so a fresh session starts anyway).
   */
  planChanged(plan: ProjectPlan) {
    if (this.#expectedFingerprint === null) return
    if (JSON.stringify(plan) === this.#expectedFingerprint) return
    const wasSending = this.state.phase === 'sending'
    this.#discardTransient()
    this.state = wasSending
      ? { phase: 'error', error: 'stale' }
      : { phase: 'idle' }
  }

  /**
   * Accept one item. For an item with a criterion, returns the new
   * plan for the caller to pass through normal updatePlan; returns
   * null for advisory acknowledgment or when the criterion is
   * already present (no-op). Reject/acknowledge never touch the plan.
   */
  accept(itemId: string, plan: ProjectPlan): ProjectPlan | null {
    if (this.state.phase !== 'results') return null
    // Mutation-boundary freshness: do not rely on the panel effect
    // having cleared stale results first.
    if (JSON.stringify(plan) !== this.#expectedFingerprint) {
      this.#discardTransient()
      this.state = { phase: 'error', error: 'stale' }
      return null
    }
    const item = this.state.items.find((i) => i.id === itemId)
    if (!item || item.status !== 'pending') return null
    if (item.criterion === null) {
      item.status = 'acknowledged'
      return null
    }
    const next = appendCriterion(plan, item.criterion)
    if (!next) {
      item.status = 'acknowledged'
      return null
    }
    item.status = 'accepted'
    // Siblings stay actionable against the appended draft.
    this.#expectedFingerprint = JSON.stringify(next)
    return next
  }

  reject(itemId: string) {
    if (this.state.phase !== 'results') return
    const item = this.state.items.find((i) => i.id === itemId)
    if (item?.status === 'pending') item.status = 'rejected'
  }

  #discardTransient() {
    this.#requestSeq++
    this.#abort?.abort()
    this.#abort = null
    this.#expectedFingerprint = null
  }
}

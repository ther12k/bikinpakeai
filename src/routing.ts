// Canonical model routing (Rizky 2026-12-16): Plan -> Tasks detail is
// always our model (Sol primary, GLM fallback, labeled, never silent).
// Design -> Development -> Testing execution is the user's own harness
// + model, or Luna, and only after explicit user confirmation.
export const PLAN_TASKS_ROUTE = {
  primary: 'Sol',
  fallback: 'GLM',
  stages: ['Planning', 'Tasks'] as const,
} as const
export type PlanTasksModel = typeof PLAN_TASKS_ROUTE.primary | typeof PLAN_TASKS_ROUTE.fallback
export interface PlanTasksResolution {
  model: PlanTasksModel
  fallbackUsed: boolean
  label: string
}
/** Resolve Plan->Tasks model. Fallback is explicit in the label;
 * there is no silent swap path. */
export function resolvePlanTasksModel(solAvailable: boolean): PlanTasksResolution {
  return solAvailable
    ? { model: 'Sol', fallbackUsed: false, label: 'Sol (primary)' }
    : { model: 'GLM', fallbackUsed: true, label: 'GLM (fallback — Sol unavailable)' }
}
export const EXECUTION_STEPS = ['Design', 'Development', 'Testing'] as const
export type ExecutionStep = (typeof EXECUTION_STEPS)[number]
export interface ExecutionRequest {
  project: string
  runId: string
  sessionId: string
  harness: string
  model: string
  scope: string
  steps: ExecutionStep[]
  costRisk: string
}
export interface ExecutionConfirmation extends ExecutionRequest {
  fingerprint: string
  confirmedAt: string
}
/** Deterministic fingerprint of everything the user confirmed.
 * Any change to scope/harness/model/steps/project/run/session
 * changes it, which forces re-confirmation. */
export function executionFingerprint(req: ExecutionRequest): string {
  const canonical = JSON.stringify([
    req.project, req.runId, req.sessionId, req.harness, req.model,
    req.scope, [...req.steps].sort(), req.costRisk,
  ])
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0
  }
  return `exec-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}
export function confirmExecution(
  req: ExecutionRequest,
  now = new Date(),
): ExecutionConfirmation {
  if (!req.harness.trim() || !req.model.trim() || !req.scope.trim()) {
    throw new Error('harness, model and scope are required to confirm execution')
  }
  if (req.steps.length === 0) throw new Error('at least one execution step is required')
  return { ...req, steps: [...req.steps], fingerprint: executionFingerprint(req), confirmedAt: now.toISOString() }
}
/** True only when confirmation exists and still matches the exact
 * current request. A changed request is unconfirmed (re-confirm). */
export function isExecutionConfirmed(
  confirmation: ExecutionConfirmation | null,
  req: ExecutionRequest,
): boolean {
  return confirmation !== null && confirmation.fingerprint === executionFingerprint(req)
}
export type ExecutionDispatchConsent = {
  fingerprint: string
  read: () => { confirmation: ExecutionConfirmation | null; request: ExecutionRequest }
}

/** Match the click's confirmation to the live request, not to the
 * request captured while waiting for an evidence lock. */
export function executionConsentStillCurrent(consent: ExecutionDispatchConsent, project: string, runId: string): boolean {
  const { confirmation, request } = consent.read()
  return confirmation?.fingerprint === consent.fingerprint && request.project === project &&
    request.runId === runId && isExecutionConfirmed(confirmation, request)
}

/** Dispatch guard: runs `dispatch` only for a confirmed, unchanged
 * request. Cancel/decline (null) or a changed request dispatches
 * nothing and returns false — zero dispatch. */
export function dispatchConfirmed<T>(
  confirmation: ExecutionConfirmation | null,
  req: ExecutionRequest,
  dispatch: () => T,
): { dispatched: true; value: T } | { dispatched: false } {
  if (!isExecutionConfirmed(confirmation, req)) return { dispatched: false }
  return { dispatched: true, value: dispatch() }
}

/** run-<uuid> without assuming crypto.randomUUID (plain-HTTP LAN). */
export function newRunId(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c?.randomUUID) return `run-${c.randomUUID()}`
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `run-${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`
}
/** Normalize steps to canonical Design->Development->Testing order. */
export function normalizeSteps(steps: ExecutionStep[]): ExecutionStep[] {
  return EXECUTION_STEPS.filter((s) => steps.includes(s))
}

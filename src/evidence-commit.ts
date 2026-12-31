import { canonicalJson } from './run-contract'

export function preflightAttestationUpdate(input: {
  renderedEnvironment: string
  renderedPlan: unknown
  persistedEnvironment: string | null
  persistedPlan: unknown | null
  currentByEnvironment: Record<string, boolean[]>
  environment: string
  index: number
  checked: boolean
}): Record<string, boolean[]> | null {
  if (input.persistedEnvironment !== input.renderedEnvironment || input.persistedPlan === null || canonicalJson(input.persistedPlan) !== canonicalJson(input.renderedPlan)) return null
  const checks = [...(input.currentByEnvironment[input.environment] ?? [false, false, false, false, false])]
  checks[input.index] = input.checked
  return { ...input.currentByEnvironment, [input.environment]: checks }
}

export function resultIdentityStillCurrent(input: {
  appliedResult: unknown
  persistedRun: unknown
  renderedRun: unknown
  persistedCtx: string
  renderedExportCtx: string
  isValidForIdentity: (result: unknown, persistedRun: unknown) => boolean
}): boolean {
  // handoff-ctx is the last exported ctx marker, not the computed current
  // spec ctx. Compare persisted/rendered values only within that domain;
  // validate the applied result separately against current spec/run/scope.
  return canonicalJson(input.persistedRun) === canonicalJson(input.renderedRun) && input.persistedCtx === input.renderedExportCtx && input.isValidForIdentity(input.appliedResult, input.persistedRun)
}

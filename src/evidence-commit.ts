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
  isValidForIdentity: (result: unknown, persistedRun: unknown) => boolean
}): boolean {
  // Rendered snapshots can lag same-tab durable writes. The authoritative
  // decision is whether this result still validates against persisted identity.
  return input.isValidForIdentity(input.appliedResult, input.persistedRun)
}

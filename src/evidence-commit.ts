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
  renderedCtx: string
  isValidForIdentity: (result: unknown, ctx: string, run: unknown) => boolean
}): boolean {
  return canonicalJson(input.persistedRun) === canonicalJson(input.renderedRun) && input.persistedCtx === input.renderedCtx && input.isValidForIdentity(input.appliedResult, input.persistedCtx, input.persistedRun)
}

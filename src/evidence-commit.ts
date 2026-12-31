import { canonicalJson, selectExportedRun, type ExportedRunHistory, type ExportedRunRecord } from './run-contract'
import { resultRunBindingErrors, type ImportedResult } from './result-import'
import type { ResultV3 } from './handoff-contract'

export function preflightAttestationUpdate(input: {
  renderedEnvironment: string
  renderedPlan: unknown
  persistedEnvironment: string | null
  persistedPlan: unknown | null
  defaultCriteria?: unknown[]
  currentByEnvironment: Record<string, boolean[]>
  environment: string
  index: number
  checked: boolean
}): Record<string, boolean[]> | null {
  if (input.persistedEnvironment !== input.renderedEnvironment || input.persistedPlan === null) return null
  if (canonicalJson(normalizePlanIdentity(input.persistedPlan, { criteria: input.defaultCriteria })) !== canonicalJson(normalizePlanIdentity(input.renderedPlan, { criteria: input.defaultCriteria }))) return null
  const checks = [...(input.currentByEnvironment[input.environment] ?? [false, false, false, false, false])]
  checks[input.index] = input.checked
  return { ...input.currentByEnvironment, [input.environment]: checks }
}

export async function acceptAndNotify(accept: () => Promise<boolean>, notify: (message: string) => void): Promise<boolean> {
  const accepted = await accept()
  if (accepted) notify('Accepted bridge-detected result (Agent reported)')
  return accepted
}

export function normalizePlanIdentity(value: unknown, defaults: { criteria?: unknown[] } = {}): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const plan = value as Record<string, unknown>
  return { ...plan, criteria: plan.criteria ?? defaults.criteria ?? [] }
}

export type AcceptanceRevision = { workspace: string; result: string }

export function captureAcceptanceRevision(input: { workspace: unknown; result: unknown }): AcceptanceRevision {
  return { workspace: canonicalJson(input.workspace), result: canonicalJson(input.result) }
}

export function acceptanceRevisionStillCurrent(expected: AcceptanceRevision, actual: { workspace: unknown; result: unknown }): boolean {
  return expected.workspace === canonicalJson(actual.workspace) && expected.result === canonicalJson(actual.result)
}

export function resultIdentityStillCurrent(input: {
  appliedResult: ImportedResult
  persistedHistory: ExportedRunHistory | null
}): boolean {
  if (input.appliedResult.schemaVersion !== 3) return input.persistedHistory === null
  const applied = input.appliedResult as ImportedResult & { run: ResultV3['run'] }
  const selected = selectExportedRun(input.persistedHistory, applied.ctxId, applied.run.specDigest)
  if (selected.status !== 'active') return false
  const persisted = selected.run as ExportedRunRecord
  return applied.run.runId === persisted.runId && resultRunBindingErrors(applied.run, persisted).length === 0
}

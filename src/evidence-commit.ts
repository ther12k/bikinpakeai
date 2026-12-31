import { canonicalJson, selectExportedRun, type ExportedRunHistory, type ExportedRunRecord } from './run-contract'
import { resultRunBindingErrors, type ImportedResult } from './result-import'
import type { ResultV3 } from './handoff-contract'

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

// Result watching (M2 slice 2, docs/LOCAL-BRIDGE.md): pure decisions
// for a bridge-detected result file. A detected result is validated
// with the same rules as manual import and shown for review — it is
// never silently applied over an accepted run (EVIDENCE-MODEL.md).

import type { ResultFileMeta } from './bridge-evidence'
import type { AppliedResult, ImportedResult } from './result-import'

export type PendingResult = {
  /** Stable identity of the exact file content/state reviewed. */
  key: string
  meta: ResultFileMeta
  /** Validated + matched application, ready for user acceptance. */
  applied: AppliedResult | null
  /** Quarantine reasons when validation failed; nothing was applied. */
  errors: string[]
  /** Exact reviewed payload, revalidated synchronously on Accept so
   * intervening checklist/spec edits are never overwritten by the
   * preview-time application. */
  text?: string
}

/** Accept path: revalidate the reviewed bytes against CURRENT context
 * (spec ctx, task ids, checklist) and apply that fresh delta. */
export function revalidatePending(
  pending: PendingResult,
  validate: (text: string) => { ok: true; value: AppliedResult } | { ok: false; errors: string[] },
): { ok: true; value: AppliedResult } | { ok: false; errors: string[] } {
  if (!pending.text)
    return { ok: false, errors: ['Pending result payload is no longer available; wait for re-detection.'] }
  return validate(pending.text)
}

/** Identity for one observed result-file state. Content hash when the
 * bridge could read it; size+mtime for refused/oversize files so a
 * changed bad file is re-reported but an unchanged one is not. */
export const resultFileKey = (meta: ResultFileMeta): string =>
  meta.sha256 ?? `${meta.refused ?? (meta.tooLarge ? 'too-large' : 'absent')}:${meta.size}:${meta.mtimeMs}`

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** Same run content, ignoring when it was imported. Re-detecting the
 * already-accepted result file must not prompt for review again. */
export const sameResultContent = (
  a: ImportedResult,
  b: ImportedResult,
): boolean => {
  const strip = ({ importedAt: _ignored, ...rest }: ImportedResult) => rest
  return canonical(strip(a)) === canonical(strip(b))
}

export type ChangedFileComparison = {
  both: string[]
  onlyReported: string[]
  onlyObserved: string[]
}

/** Agent-reported changed files vs bridge-observed diff files. The two
 * sets may legitimately differ (generated files, result transport);
 * both are shown labeled rather than merged into one claim. */
export function compareChangedFiles(
  reported: string[],
  observed: string[],
): ChangedFileComparison {
  const reportedSet = new Set(reported)
  const observedSet = new Set(observed)
  return {
    both: [...reportedSet].filter((p) => observedSet.has(p)).sort(),
    onlyReported: [...reportedSet].filter((p) => !observedSet.has(p)).sort(),
    onlyObserved: [...observedSet].filter((p) => !reportedSet.has(p)).sort(),
  }
}

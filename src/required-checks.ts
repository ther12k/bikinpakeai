// Required-check matrix (Astra re-review P1.1): Testing readiness is
// established check by check, independently of whatever command list an
// agent happened to report. One passing command satisfies only the
// required check(s) it actually is — a unit-test command never
// establishes the build, the typecheck, or the UI tests. Missing or
// unestablished checks stay explicit; they are never omitted or
// upgraded by a neighbouring pass, by simulation, or by wording.

export type RequiredCheckId = 'build' | 'typecheck' | 'unit' | 'ui'

export type RequiredCheckDefinition = {
  id: RequiredCheckId
  label: string
  /** What a command must actually do to establish this check. */
  establishes: string
}

export const REQUIRED_CHECKS: RequiredCheckDefinition[] = [
  {
    id: 'build',
    label: 'Build',
    establishes: 'a production/build command (e.g. `bun run build`, `vite build`)',
  },
  {
    id: 'typecheck',
    label: 'Typecheck',
    establishes: 'a typechecker command (e.g. `tsc --noEmit`, `bun run typecheck`)',
  },
  {
    id: 'unit',
    label: 'Unit tests',
    establishes: 'a unit-test runner command (e.g. `bun test`, `node --test`, `vitest`)',
  },
  {
    id: 'ui',
    label: 'UI tests',
    establishes: 'a UI/browser test command (e.g. `bun run e2e`, `playwright test`)',
  },
]

export type VerificationRow = {
  command: string
  status: 'passed' | 'failed' | 'skipped'
}

/**
 * Classify one reported command into the required check(s) it
 * establishes. Conservative by design:
 * - compound commands (`a && b`) classify per segment;
 * - a generic `npm test` / `bun run check` establishes nothing — its
 *   scope is repo-defined and unknown here, so it is reported as
 *   unclassified rather than guessed into a check it may not cover;
 * - UI runners win over the generic word "test" (`playwright test`
 *   is UI, not unit), and a path mentioning build/ui inside a unit
 *   command does not mint those checks.
 */
export function classifyVerificationCommand(
  command: string,
): RequiredCheckId[] {
  const found = new Set<RequiredCheckId>()
  for (const segment of command.split(/&&|\|\||;/)) {
    const s = ` ${segment.trim().toLowerCase()} `
    if (!s.trim()) continue
    const script = s.match(
      /\b(?:bun|npm|pnpm|yarn|deno)\s+(?:run\s+)?([a-z0-9:_-]+)/,
    )?.[1]
    const isUi =
      /\b(playwright|cypress|selenium|webdriver|puppeteer)\b/.test(s) ||
      /\be2e\b/.test(s) ||
      /\btest:ui\b/.test(s) ||
      /\bui[-_ ]?tests?\b/.test(s) ||
      script === 'e2e' ||
      script === 'test:e2e' ||
      script === 'test:ui' ||
      script === 'ui'
    if (isUi) {
      found.add('ui')
      continue
    }
    const isTypecheck =
      /\btsc\b/.test(s) ||
      /\btype[-_]?check\b/.test(s) ||
      /\b(mypy|pyright)\b/.test(s) ||
      /\bcargo\s+check\b/.test(s) ||
      script === 'typecheck' ||
      script === 'type-check'
    if (isTypecheck) {
      found.add('typecheck')
      continue
    }
    const isBuild =
      /\b(vite|next|nuxt|webpack|rollup|esbuild|parcel)\s+build\b/.test(s) ||
      /\b(cargo|go|dotnet)\s+build\b/.test(s) ||
      /\b(mvn|gradle|gradlew)\b[^&;]*\b(package|build|assemble)\b/.test(s) ||
      /\bdocker\s+build\b/.test(s) ||
      script === 'build' ||
      (script?.startsWith('build:') ?? false) ||
      /^\s*(?:bun|deno)\s+build\b/.test(segment.trim().toLowerCase())
    if (isBuild) {
      found.add('build')
      continue
    }
    const isUnit =
      /\bbun\s+test\b/.test(s) ||
      /\bnode\s+--test\b/.test(s) ||
      /\b(vitest|jest|mocha|ava|pytest|phpunit|rspec)\b/.test(s) ||
      /\b(go|cargo)\s+test\b/.test(s) ||
      /\btest:unit\b/.test(s) ||
      /\bunit[-_ ]?tests?\b/.test(s) ||
      script === 'test:unit' ||
      script === 'unit'
    if (isUnit) found.add('unit')
  }
  return REQUIRED_CHECKS.map((c) => c.id).filter((id) => found.has(id))
}

export type RequiredCheckState =
  | 'agent-passed'
  | 'manually-attested'
  | 'failed'
  | 'skipped'
  | 'missing'

export type RequiredCheckResult = {
  id: RequiredCheckId
  label: string
  state: RequiredCheckState
  /** Reported commands classified into this check. */
  commands: string[]
  /** Evidence-specific explanation; never claims more than the row. */
  detail: string
}

export type RequiredCheckMatrix = {
  checks: RequiredCheckResult[]
  /** Required checks not established by agent report or manual attestation. */
  unestablished: RequiredCheckId[]
  /** Required checks with a failed reported command (blocks readiness). */
  failed: RequiredCheckId[]
  /** Reported rows that establish no required check. */
  unclassified: VerificationRow[]
  /** Same check reported both passed and failed, or a failed
   *  unclassified row alongside passes: contradictory evidence. */
  contradictory: boolean
  /** Every required check established and no failed evidence. */
  satisfied: boolean
  /** One-line evidence-specific summary for footers/preflight. */
  summary: string
}

/**
 * Build the matrix from agent-reported verification rows plus explicit
 * manual attestations (a separate source, labeled as such — never
 * merged into "agent reported"). Rules:
 * - a failed row for a check beats a passed row for the same check
 *   and cannot be overridden by manual attestation; import a newer
 *   result instead;
 * - a skipped row establishes nothing; manual attestation may still
 *   establish that check, labeled manual;
 * - a failed unclassified row blocks satisfaction (something the
 *   agent ran failed; readiness must not look away);
 * - simulation is not an input at all.
 */
export function requiredCheckMatrix(
  verification: VerificationRow[],
  manualAttestations: Partial<Record<RequiredCheckId, boolean>> = {},
): RequiredCheckMatrix {
  const rowsByCheck = new Map<RequiredCheckId, VerificationRow[]>(
    REQUIRED_CHECKS.map((c) => [c.id, []]),
  )
  const unclassified: VerificationRow[] = []
  for (const row of verification) {
    const ids = classifyVerificationCommand(row.command)
    if (!ids.length) unclassified.push(row)
    for (const id of ids) rowsByCheck.get(id)!.push(row)
  }
  let contradictory = unclassified.some((r) => r.status === 'failed')
  const checks = REQUIRED_CHECKS.map((def): RequiredCheckResult => {
    const rows = rowsByCheck.get(def.id)!
    const commands = rows.map((r) => r.command)
    const passed = rows.filter((r) => r.status === 'passed')
    const failed = rows.filter((r) => r.status === 'failed')
    const skipped = rows.filter((r) => r.status === 'skipped')
    if (passed.length && failed.length) contradictory = true
    if (failed.length)
      return {
        id: def.id,
        label: def.label,
        state: 'failed',
        commands,
        detail: `Agent reported failed: ${failed.map((r) => r.command).join('; ')}`,
      }
    if (passed.length)
      return {
        id: def.id,
        label: def.label,
        state: 'agent-passed',
        commands,
        detail: `Agent reported passed: ${passed.map((r) => r.command).join('; ')}`,
      }
    if (manualAttestations[def.id])
      return {
        id: def.id,
        label: def.label,
        state: 'manually-attested',
        commands,
        detail: skipped.length
          ? 'Manually attested by you (agent reported skipped) — not agent-reported'
          : 'Manually attested by you — not agent-reported',
      }
    if (skipped.length)
      return {
        id: def.id,
        label: def.label,
        state: 'skipped',
        commands,
        detail: `Agent reported skipped: ${skipped.map((r) => r.command).join('; ')} — not established`,
      }
    return {
      id: def.id,
      label: def.label,
      state: 'missing',
      commands,
      detail: `Missing — no reported ${def.establishes}`,
    }
  })
  const unestablished = checks
    .filter((c) => c.state !== 'agent-passed' && c.state !== 'manually-attested')
    .map((c) => c.id)
  const failed = checks.filter((c) => c.state === 'failed').map((c) => c.id)
  const satisfied =
    unestablished.length === 0 &&
    !unclassified.some((r) => r.status === 'failed')
  const labelOf = (id: RequiredCheckId) =>
    REQUIRED_CHECKS.find((c) => c.id === id)!.label
  const summary = satisfied
    ? checks.some((c) => c.state === 'manually-attested')
      ? 'Required checks established (build, typecheck, unit, UI; includes manual attestation)'
      : 'Required checks agent-reported passed (build, typecheck, unit, UI)'
    : failed.length
      ? `Required checks failed: ${failed.map(labelOf).join(', ')}`
      : `Required checks not established: ${unestablished.map(labelOf).join(', ')}`
  return { checks, unestablished, failed, unclassified, contradictory, satisfied, summary }
}

/** Manual attestation record, bound to the exact spec + result it was
 *  made against. A spec change or a newer imported result invalidates
 *  it — attestation never silently carries onto different evidence. */
export type ManualCheckAttestationRecord = {
  ctxId: string
  /** Identity of the imported result attested against, or null when
   *  attested in manual mode with no result imported. */
  resultKey: string | null
  checks: Partial<Record<RequiredCheckId, boolean>>
}

export const manualAttestationsFor = (
  record: ManualCheckAttestationRecord | null | undefined,
  ctxId: string,
  resultKey: string | null,
): Partial<Record<RequiredCheckId, boolean>> =>
  record && record.ctxId === ctxId && record.resultKey === resultKey
    ? record.checks
    : {}

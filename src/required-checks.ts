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
  output?: string
}

/**
 * Classify one reported command into the required check(s) it
 * establishes. Conservative by design:
 * - compound commands classify per segment only for `a && b` chains
 *   (short-circuit success establishes each segment); `||`, `;`, and
 *   pipe aggregates establish nothing, and neither do non-executing
 *   shapes (`tsc --version`, `--help`, `echo bun test`);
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
  // Aggregate shapes whose reported success does not establish each
  // component ran and passed establish nothing: `a || b` (either may
  // have failed), `a; b` (exit status is b's alone), and pipes
  // (`a | tee` reports tee's exit). Only `&&` chains establish every
  // segment, by short-circuit semantics.
  if (/\|\||;|\||[\n\r]/.test(command)) return []
  // Quoted text is not shell structure we can verify: `echo "planned
  // && bun test"` must not split into fake segments. A command whose
  // meaning depends on quoting establishes nothing here.
  if (/['"]/.test(command)) return []
  // Shell comments execute nothing after them: `bun run build # &&
  // bun test` runs only the build. Reject rather than parse.
  if (/(^|\s)#/.test(command)) return []
  const found = new Set<RequiredCheckId>()
  for (const segment of command.split(/&&/)) {
    const id = classifySegment(segment)
    if (id) found.add(id)
  }
  return REQUIRED_CHECKS.map((c) => c.id).filter((id) => found.has(id))
}

/**
 * One command segment, classified by its actual executable/subcommand
 * shape — never by tool names appearing in paths or arguments
 * (`node --test tests/playwright-config.test.mjs` is unit, not UI).
 * Non-executing shapes (`tsc --version`, `--help`, `echo bun test`)
 * establish nothing.
 */
function classifySegment(segment: string): RequiredCheckId | null {
  const tokens = segment
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
  // Skip leading env assignments (FOO=bar cmd ...).
  while (tokens.length && /^[a-z_][a-z0-9_]*=/.test(tokens[0])) tokens.shift()
  if (!tokens.length) return null
  if (
    tokens.some((t) =>
      [
        '--help', '-h', '--version', '-v', '--list', '--dry-run', '--dry',
        '--showconfig', '--printconfig', '--init', '--info', '--doctor',
        '--listfilesonly', '--listfiles', '--listtests', '--collect-only',
        '--watch', '-w', '--setup-only', '--fixtures', '--fixtures-per-test',
        '--collectonly', '--no-tests', '--passwithnotests',
        '--pass-with-no-tests', '--allow-empty', '--allowempty',
      ].includes(t),
    )
  )
    return null
  const base = (t: string) => t.split('/').pop() ?? t
  let exe = base(tokens[0])
  let args = tokens.slice(1)
  if (['echo', 'printf', 'true', 'false', 'which', 'whereis', 'type', 'command'].includes(exe))
    return null
  // Runner prefixes: npx/bunx/pnpm dlx/yarn dlx <exe> ...
  if (['npx', 'bunx'].includes(exe) && args.length) {
    exe = base(args[0])
    args = args.slice(1)
  } else if (
    ['pnpm', 'yarn'].includes(exe) &&
    args[0] === 'dlx' &&
    args.length > 1
  ) {
    exe = base(args[1])
    args = args.slice(2)
  }
  if (args[0] === 'help' || args[0] === 'version') return null
  // Explicitly disabled modes (`--noEmit=false`, `--strict false`)
  // are not the check they name.
  if (tokens.some((t) => /=false$/.test(t))) return null
  // Setup/discovery subcommands execute no verification, whatever
  // runner they name: `playwright install`, `cypress verify`,
  // `cargo install`, `pytest --collect-only` (flag above).
  if (
    [
      'install', 'verify', 'setup', 'init', 'doctor', 'info', 'list',
      'collect', 'download', 'cache', 'codegen', 'show-report',
      'merge-reports', 'uninstall', 'open', 'add', 'remove', 'update',
      'upgrade', 'fetch', 'clean', 'fmt', 'format', 'lint',
    ].includes(args[0] ?? '')
  )
    return null

  // Package-manager script invocation: (bun|npm|pnpm|yarn|deno) [run] <script>
  if (['bun', 'npm', 'pnpm', 'yarn', 'deno'].includes(exe)) {
    const script = args[0] === 'run' ? args[1] : args[0]
    if (!script) return null
    // Extra args can disable the script's check (`bun run typecheck
    // --noCheck`); script contents are unseen, so any passthrough
    // establishes nothing. Manual attestation covers filtered runs.
    const extra = args.slice(args[0] === 'run' ? 2 : 1)
    // `bun test <path>` path args still run tests; flags do not pass.
    if (
      extra.length &&
      !(exe === 'bun' && script === 'test' && extra.every((a) => !a.startsWith('-')))
    )
      return null
    // A setup/discovery suffix makes it not the check, whatever the
    // prefix claims: test:e2e:install, build:setup, test:unit:list.
    if (
      script
        .split(/[:\-_]/)
        .some((part) =>
          ['install', 'setup', 'verify', 'list', 'collect', 'download', 'init', 'doctor', 'open', 'codegen'].includes(part),
        )
    )
      return null
    // Bare `bun test` is the built-in runner; `bun run test` is an
    // arbitrary package script (generic, establishes nothing).
    if (exe === 'bun' && script === 'test' && args[0] !== 'run') return 'unit'
    if ((exe === 'bun' || exe === 'deno') && script === 'build') return 'build'
    if (script === 'build' || script.startsWith('build:')) return 'build'
    if (script === 'typecheck' || script === 'type-check') return 'typecheck'
    if (
      script === 'e2e' ||
      script === 'ui' ||
      script.startsWith('test:e2e') ||
      script.startsWith('test:ui')
    )
      return 'ui'
    if (script === 'unit' || script.startsWith('test:unit')) return 'unit'
    // Generic `npm test` / `bun run check`: scope unknown, establishes
    // nothing.
    return null
  }

  // UI runners establish UI only via their test-execution subcommand:
  // `playwright test`, `cypress run`. Install/verify/open do not.
  if (exe === 'playwright') return args[0] === 'test' ? 'ui' : null
  if (exe === 'cypress') return args[0] === 'run' ? 'ui' : null
  if (exe === 'tsc') {
    // Positive allowlist of typechecking options: disabled-check or
    // unknown modes (`--noCheck`, watch, emit-only configs we cannot
    // see) establish nothing; manual attestation covers the rest.
    const allowed = new Set([
      '--noemit', '--skiplibcheck', '--strict', '--project', '-p',
      '--build', '-b', '--incremental', '--pretty', '--composite',
      '--declaration', '--sourcemap', '--target', '--module',
      '--moduleresolution', '--lib', '--types', '--jsx', '--esmoduleinterop',
      '--forceconsistentcasinginfilenames', '--resolvejsonmodule',
      '--isolatedmodules', '--verbatimmodulesyntax', '--noUncheckedIndexedAccess'.toLowerCase(),
    ])
    const flags = args.filter((a) => a.startsWith('-'))
    return flags.every((f) => allowed.has(f.split('=')[0]))
      ? 'typecheck'
      : null
  }
  if (['mypy', 'pyright'].includes(exe)) return 'typecheck'
  if (exe === 'cargo' && args[0] === 'check') return 'typecheck'
  if (
    ['vite', 'next', 'nuxt', 'webpack', 'rollup', 'esbuild', 'parcel'].includes(exe) &&
    args[0] === 'build'
  )
    return 'build'
  if (['cargo', 'go', 'dotnet', 'docker'].includes(exe) && args[0] === 'build')
    return 'build'
  if (
    ['mvn', 'gradle', 'gradlew'].includes(exe) &&
    args.some((a) => ['package', 'build', 'assemble'].includes(a))
  )
    return 'build'
  if (exe === 'node' && args.includes('--test')) return 'unit'
  if (exe === 'vitest')
    // Bare vitest is watch mode; execution needs `run` or file args.
    return args.length && !args.includes('--watch') ? 'unit' : null
  if (['jest', 'mocha', 'ava', 'pytest', 'phpunit', 'rspec'].includes(exe))
    return 'unit'
  if (['go', 'cargo'].includes(exe) && args[0] === 'test') return 'unit'
  // A repo script whose own name is the check: ./scripts/e2e.sh
  if (/^(e2e|ui[-_]?tests?)(\.[a-z]+)?$/.test(exe)) return 'ui'
  if (/^(unit[-_]?tests?)(\.[a-z]+)?$/.test(exe)) return 'unit'
  return null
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
  // A passed row whose own output says zero tests ran establishes
  // nothing (setup/discovery/empty-suite false positive).
  const zeroTest = (row: VerificationRow) => {
    if (row.status !== 'passed' || typeof row.output !== 'string')
      return false
    // Strip ANSI colour codes: FORCE_COLOR summaries prefix counts
    // with escape sequences that would hide a zero.
    const out = row.output.replace(/\x1b\[[0-9;]*m/g, '')
    return /(?<!\d)0\s+(passed|pass|tests?|specs?)\b|no tests? (found|ran|executed|to run)|(?<!\d)0 tests? ran|(?:^|\n)\s*[#ℹ✔✖•-]?\s*(?:tests?|pass|passed|specs?)\s*[:=]?\s*0\b|tests="0"|tests='0'|<!--\s*(?:tests?|pass|passed)\s+0\s*-->/i.test(
      out,
    )
  }
  verification = verification.map((row) =>
    zeroTest(row) ? { ...row, status: 'skipped' as const } : row,
  )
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

/** Cross-tab merge for one manual attestation toggle (Astra PR56 P1):
 *  apply only `id` onto the PERSISTED record, never a rendered copy —
 *  a stale tab checking UI must not resurrect a unit attestation
 *  another tab withdrew. A persisted record bound to a different
 *  spec/result contributes nothing (its checks are invalid here). */
export const mergeManualCheckAttestation = (
  persisted: ManualCheckAttestationRecord | null | undefined,
  ctxId: string,
  resultKey: string | null,
  id: RequiredCheckId,
  attested: boolean,
): ManualCheckAttestationRecord => ({
  ctxId,
  resultKey,
  checks: {
    ...manualAttestationsFor(persisted, ctxId, resultKey),
    [id]: attested,
  },
})

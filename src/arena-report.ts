// Arena benchmark report: a shareable, evidence-labeled record of a
// blind model/harness comparison. This module only validates and
// renders a report someone already produced by following
// docs/arena/PROTOCOL.md — it never runs a model, calls a provider,
// or spends anything.
//
// Honesty contract (same labels as src/public-examples.ts):
// - A dry-run report has status "simulated", every rubric entry is
//   labeled Simulated, and every score is null. It demonstrates the
//   format; it claims no model result.
// - A completed report must state the identical PRD digest, the one
//   harness every entry ran in, blind scoring, and reveal only after
//   scoring. A rubric score is allowed only with its measurement:
//   token/cost scores need actual token counts and actual cost,
//   performance scores need the measured FPS/latency note, bug scores
//   need the counted real bugs. Missing measurement = null score,
//   never an estimate dressed as a number.

import { EVIDENCE_LABELS, type EvidenceLabel } from './public-examples'

export const ARENA_REPORT_KIND = 'bikinpakeai-arena-report'
export const ARENA_RUBRIC = [
  { key: 'buildTest', label: 'Build/test pass', weight: 30 },
  { key: 'realBugs', label: 'Real bugs found', weight: 25 },
  { key: 'performance', label: 'FPS/latency', weight: 15 },
  { key: 'tokenCost', label: 'Tokens + actual cost', weight: 15 },
  { key: 'codeStructure', label: 'Code structure', weight: 15 },
] as const
export type ArenaRubricKey = (typeof ARENA_RUBRIC)[number]['key']

export type ArenaRubricEntry = {
  score: number | null
  label: EvidenceLabel
  basis: string
  limitation: string
  measurement: string
}

export type ArenaEntry = {
  blindId: string
  model: string | null
  harness: string
  tokensIn: number | null
  tokensOut: number | null
  costUsd: number | null
  bugCount: number | null
  rubric: Record<ArenaRubricKey, ArenaRubricEntry>
}

export type ArenaReport = {
  kind: typeof ARENA_REPORT_KIND
  version: 1
  status: 'simulated' | 'completed'
  title: string
  prdDigest: string
  promptDigest: string
  harness: string
  blindScoring: boolean
  revealAfterScoring: boolean
  runsPerEntry: number
  entries: ArenaEntry[]
}

export class ArenaReportError extends Error {}

function fail(msg: string): never {
  throw new ArenaReportError(msg)
}
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
function exactKeys(obj: Record<string, unknown>, keys: string[], where: string) {
  const got = Object.keys(obj).sort()
  const want = [...keys].sort()
  if (got.length !== want.length || got.some((k, i) => k !== want[i]))
    fail(`${where}: expected exactly keys ${want.join(',')}, got ${got.join(',')}`)
}
const str = (v: unknown, where: string, max = 500): string => {
  if (typeof v !== 'string' || v.trim() === '' || v.length > max)
    fail(`${where}: expected non-empty string <= ${max} chars`)
  return v as string
}
const numOrNull = (v: unknown, where: string, integer = false): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
    fail(`${where}: expected number >= 0 or null`)
  if (integer && !Number.isInteger(v)) fail(`${where}: expected integer or null`)
  return v as number
}

function validateRubricEntry(
  value: unknown,
  where: string,
  entry: { tokensIn: number | null; tokensOut: number | null; costUsd: number | null; bugCount: number | null },
  key: ArenaRubricKey,
  status: ArenaReport['status'],
): ArenaRubricEntry {
  if (!isObj(value)) fail(`${where}: expected object`)
  exactKeys(value, ['score', 'label', 'basis', 'limitation', 'measurement'], where)
  const score = numOrNull(value.score, `${where}.score`)
  if (score !== null && score > 100) fail(`${where}.score: must be <= 100`)
  if (!(EVIDENCE_LABELS as readonly string[]).includes(value.label as string))
    fail(`${where}.label: unknown evidence label`)
  const label = value.label as EvidenceLabel
  const basis = str(value.basis, `${where}.basis`)
  const limitation = str(value.limitation, `${where}.limitation`)
  const measurement =
    value.measurement === '' ? '' : str(value.measurement, `${where}.measurement`)
  if (status === 'simulated') {
    if (label !== 'Simulated') fail(`${where}: simulated report entries must be labeled Simulated`)
    if (score !== null) fail(`${where}: simulated report must not carry scores`)
  }
  if (score !== null) {
    if (label === 'Simulated') fail(`${where}: a Simulated entry cannot carry a score`)
    if (measurement === '') fail(`${where}: a score needs its measurement`)
    if (key === 'tokenCost' && (entry.tokensIn === null || entry.tokensOut === null || entry.costUsd === null))
      fail(`${where}: token/cost score needs actual tokensIn, tokensOut, and costUsd`)
    if (key === 'realBugs' && entry.bugCount === null)
      fail(`${where}: bug score needs a counted bugCount`)
  }
  return { score, label, basis, limitation, measurement }
}

export function validateArenaReport(value: unknown): ArenaReport {
  if (!isObj(value)) fail('report: expected object')
  exactKeys(
    value,
    ['kind', 'version', 'status', 'title', 'prdDigest', 'promptDigest', 'harness', 'blindScoring', 'revealAfterScoring', 'runsPerEntry', 'entries'],
    'report',
  )
  if (value.kind !== ARENA_REPORT_KIND) fail('report.kind: unknown kind')
  if (value.version !== 1) fail('report.version: expected 1')
  if (value.status !== 'simulated' && value.status !== 'completed')
    fail('report.status: expected simulated|completed')
  const status = value.status
  const digest = (v: unknown, where: string) => {
    const s = str(v, where, 128)
    if (!/^[0-9a-f]{64}$/.test(s)) fail(`${where}: expected exactly 64 lowercase hex chars (SHA-256)`)
    return s
  }
  const runsPerEntry = numOrNull(value.runsPerEntry, 'report.runsPerEntry', true)
  if (runsPerEntry === null || runsPerEntry < 1) fail('report.runsPerEntry: expected integer >= 1')
  if (typeof value.blindScoring !== 'boolean' || typeof value.revealAfterScoring !== 'boolean')
    fail('report: blindScoring/revealAfterScoring must be boolean')
  if (status === 'completed' && (!value.blindScoring || !value.revealAfterScoring))
    fail('report: a completed arena report requires blind scoring and reveal after scoring')
  if (!Array.isArray(value.entries) || value.entries.length < 2 || value.entries.length > 8)
    fail('report.entries: expected 2-8 entries')
  const harness = str(value.harness, 'report.harness', 200)
  const seenBlind = new Set<string>()
  const entries = value.entries.map((raw, i): ArenaEntry => {
    const where = `report.entries[${i}]`
    if (!isObj(raw)) fail(`${where}: expected object`)
    exactKeys(raw, ['blindId', 'model', 'harness', 'tokensIn', 'tokensOut', 'costUsd', 'bugCount', 'rubric'], where)
    const blindId = str(raw.blindId, `${where}.blindId`, 40)
    if (seenBlind.has(blindId)) fail(`${where}.blindId: duplicate`)
    seenBlind.add(blindId)
    const model = raw.model === null ? null : str(raw.model, `${where}.model`, 200)
    if (status === 'completed' && model === null)
      fail(`${where}.model: a completed report reveals the model per entry`)
    const entryHarness = str(raw.harness, `${where}.harness`, 200)
    if (entryHarness !== harness)
      fail(`${where}.harness: every entry must run in the same harness (${harness}) to isolate the model`)
    const counts = {
      tokensIn: numOrNull(raw.tokensIn, `${where}.tokensIn`, true),
      tokensOut: numOrNull(raw.tokensOut, `${where}.tokensOut`, true),
      costUsd: numOrNull(raw.costUsd, `${where}.costUsd`),
      bugCount: numOrNull(raw.bugCount, `${where}.bugCount`, true),
    }
    if (status === 'simulated' && Object.values(counts).some((c) => c !== null))
      fail(`${where}: simulated report must not carry token/cost/bug counts`)
    if (!isObj(raw.rubric)) fail(`${where}.rubric: expected object`)
    const rubricRaw = raw.rubric
    exactKeys(rubricRaw, ARENA_RUBRIC.map((r) => r.key), `${where}.rubric`)
    const rubric = Object.fromEntries(
      ARENA_RUBRIC.map((r) => [
        r.key,
        validateRubricEntry(rubricRaw[r.key], `${where}.rubric.${r.key}`, counts, r.key, status),
      ]),
    ) as Record<ArenaRubricKey, ArenaRubricEntry>
    return { blindId, model, harness: entryHarness, ...counts, rubric }
  })
  return {
    kind: ARENA_REPORT_KIND,
    version: 1,
    status,
    title: str(value.title, 'report.title', 200),
    prdDigest: digest(value.prdDigest, 'report.prdDigest'),
    promptDigest: digest(value.promptDigest, 'report.promptDigest'),
    harness,
    blindScoring: value.blindScoring,
    revealAfterScoring: value.revealAfterScoring,
    runsPerEntry,
    entries,
  }
}

/** Weighted total, or null unless every rubric score is present.
 * A partial rubric never becomes a headline number. */
export function arenaWeightedScore(entry: ArenaEntry): number | null {
  let total = 0
  for (const r of ARENA_RUBRIC) {
    const score = entry.rubric[r.key].score
    if (score === null) return null
    total += (score * r.weight) / 100
  }
  return Math.round(total * 10) / 10
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

/** Read-only Markdown rendering of a validated report, for sharing
 * alongside the public-example share links. */
export function renderArenaReportMarkdown(report: ArenaReport): string {
  const lines: string[] = [
    `# Arena report: ${esc(report.title)}`,
    '',
    report.status === 'simulated'
      ? '> **Simulated dry-run.** Format demonstration only — no model ran, no score is claimed.'
      : '> Completed blind benchmark. Scores below carry their measurements; unmeasured rubrics stay unscored.',
    '',
    `- PRD digest: \`${report.prdDigest}\``,
    `- Prompt digest: \`${report.promptDigest}\``,
    `- Harness (same for every entry): ${esc(report.harness)}`,
    `- Blind scoring: ${report.blindScoring ? 'yes' : 'no'}; reveal after scoring: ${report.revealAfterScoring ? 'yes' : 'no'}`,
    `- Runs per entry: ${report.runsPerEntry}${report.runsPerEntry === 1 ? ' (n=1 — directional only, not a ranking)' : ''}`,
    '',
  ]
  for (const entry of report.entries) {
    const weighted = arenaWeightedScore(entry)
    lines.push(
      `## ${esc(entry.blindId)}${entry.model ? ` — ${esc(entry.model)}` : ' — model not revealed'}`,
      '',
      `- Tokens in/out: ${entry.tokensIn ?? 'not measured'} / ${entry.tokensOut ?? 'not measured'}; actual cost USD: ${entry.costUsd ?? 'not measured'}; real bugs counted: ${entry.bugCount ?? 'not counted'}`,
      `- Weighted score: ${weighted === null ? 'not scored (incomplete rubric)' : `${weighted}/100`}`,
      '',
      '| Rubric | Weight | Score | Evidence | Measurement | Basis | Limitation |',
      '| --- | ---: | ---: | --- | --- | --- | --- |',
    )
    for (const r of ARENA_RUBRIC) {
      const e = entry.rubric[r.key]
      lines.push(
        `| ${r.label} | ${r.weight}% | ${e.score ?? '—'} | ${e.label} | ${esc(e.measurement || 'not measured')} | ${esc(e.basis)} | ${esc(e.limitation)} |`,
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

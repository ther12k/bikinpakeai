import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  ARENA_RUBRIC,
  ArenaReportError,
  arenaWeightedScore,
  renderArenaReportMarkdown,
  validateArenaReport,
  type ArenaReport,
} from '../src/arena-report'

const dryRun = JSON.parse(
  readFileSync(new URL('../docs/arena/dry-run-report.json', import.meta.url), 'utf8'),
)

function completed(): ArenaReport {
  const entry = (blindId: string, model: string, score: number) => ({
    blindId,
    model,
    harness: 'harness-x 1.0, effort high',
    tokensIn: 1000,
    tokensOut: 2000,
    costUsd: 0.42,
    bugCount: 2,
    rubric: Object.fromEntries(
      ARENA_RUBRIC.map((r) => [
        r.key,
        {
          score,
          label: 'Locally verified',
          basis: 'Scorer ran it.',
          limitation: 'Single machine.',
          measurement: `${r.key} measured note`,
        },
      ]),
    ),
  })
  return validateArenaReport({
    kind: 'bikinpakeai-arena-report',
    version: 1,
    status: 'completed',
    title: 'Fixture completed report',
    prdDigest: 'a'.repeat(64),
    promptDigest: 'b'.repeat(64),
    harness: 'harness-x 1.0, effort high',
    blindScoring: true,
    revealAfterScoring: true,
    runsPerEntry: 1,
    entries: [entry('Entry A', 'model-a', 80), entry('Entry B', 'model-b', 60)],
  })
}

test('bundled dry-run validates as Simulated with no scores or counts', () => {
  const report = validateArenaReport(dryRun)
  expect(report.status).toBe('simulated')
  for (const entry of report.entries) {
    expect(entry.model).toBeNull()
    expect(arenaWeightedScore(entry)).toBeNull()
    for (const r of ARENA_RUBRIC) {
      expect(entry.rubric[r.key].label).toBe('Simulated')
      expect(entry.rubric[r.key].score).toBeNull()
    }
  }
  const md = renderArenaReportMarkdown(report)
  expect(md).toContain('Simulated dry-run')
  expect(md).toContain('not scored')
})

test('simulated report cannot smuggle scores, counts, or higher labels', () => {
  const withScore = structuredClone(dryRun)
  withScore.entries[0].rubric.buildTest.score = 90
  expect(() => validateArenaReport(withScore)).toThrow(ArenaReportError)
  const withCost = structuredClone(dryRun)
  withCost.entries[0].costUsd = 1.5
  expect(() => validateArenaReport(withCost)).toThrow(ArenaReportError)
  const withLabel = structuredClone(dryRun)
  withLabel.entries[0].rubric.buildTest.label = 'Locally verified'
  expect(() => validateArenaReport(withLabel)).toThrow(ArenaReportError)
})

test('completed report: weighted score, n=1 caveat, reveal required', () => {
  const report = completed()
  expect(arenaWeightedScore(report.entries[0])).toBe(80)
  expect(arenaWeightedScore(report.entries[1])).toBe(60)
  expect(renderArenaReportMarkdown(report)).toContain('n=1')
  const unrevealed = structuredClone(report) as unknown as Record<string, unknown>
  ;(unrevealed.entries as Record<string, unknown>[])[0].model = null
  expect(() => validateArenaReport(unrevealed)).toThrow(ArenaReportError)
  const notBlind = structuredClone(report) as unknown as Record<string, unknown>
  notBlind.blindScoring = false
  expect(() => validateArenaReport(notBlind)).toThrow(ArenaReportError)
})

test('same-harness isolation and score-needs-measurement are enforced', () => {
  const report = completed()
  const otherHarness = structuredClone(report) as unknown as Record<string, unknown>
  ;(otherHarness.entries as Record<string, unknown>[])[1].harness = 'harness-y 2.0'
  expect(() => validateArenaReport(otherHarness)).toThrow(/same harness/)
  const noCost = structuredClone(report) as unknown as Record<string, unknown>
  ;(noCost.entries as Record<string, unknown>[])[0].costUsd = null
  expect(() => validateArenaReport(noCost)).toThrow(/actual tokensIn/)
  const noBugs = structuredClone(report) as unknown as Record<string, unknown>
  ;(noBugs.entries as Record<string, unknown>[])[0].bugCount = null
  expect(() => validateArenaReport(noBugs)).toThrow(/bugCount/)
  const noMeasurement = structuredClone(report) as unknown as {
    entries: { rubric: Record<string, { measurement: string }> }[]
  }
  noMeasurement.entries[0].rubric.performance.measurement = ''
  expect(() => validateArenaReport(noMeasurement)).toThrow(/measurement/)
})

test('partial rubric never becomes a headline number; markdown escapes pipes', () => {
  const report = completed()
  const partial = structuredClone(report)
  partial.entries[0].rubric.performance.score = null
  partial.entries[0].rubric.performance.measurement = 'not measured | device busy'
  const validated = validateArenaReport(partial)
  expect(arenaWeightedScore(validated.entries[0])).toBeNull()
  expect(renderArenaReportMarkdown(validated)).toContain('not measured \\| device busy')
  const cited = structuredClone(report)
  cited.entries[0].rubric.codeStructure.basis =
    'Scorer read src/app.ts | src/store.ts; boundaries clean.'
  const md = renderArenaReportMarkdown(validateArenaReport(cited))
  expect(md).toContain('| Basis |')
  expect(md).toContain('Scorer read src/app.ts \\| src/store.ts; boundaries clean.')
})

test('unknown keys, bad digests, duplicate blind ids are rejected', () => {
  const report = completed()
  const extra = structuredClone(report) as unknown as Record<string, unknown>
  extra.winner = 'Entry A'
  expect(() => validateArenaReport(extra)).toThrow(ArenaReportError)
  const badDigest = structuredClone(report) as unknown as Record<string, unknown>
  badDigest.prdDigest = 'not-a-digest'
  expect(() => validateArenaReport(badDigest)).toThrow(ArenaReportError)
  const shortDigest = structuredClone(report) as unknown as Record<string, unknown>
  shortDigest.prdDigest = 'a'.repeat(16)
  expect(() => validateArenaReport(shortDigest)).toThrow(/SHA-256/)
  const longDigest = structuredClone(report) as unknown as Record<string, unknown>
  longDigest.promptDigest = 'b'.repeat(128)
  expect(() => validateArenaReport(longDigest)).toThrow(/SHA-256/)
  const upperDigest = structuredClone(report) as unknown as Record<string, unknown>
  upperDigest.prdDigest = 'A'.repeat(64)
  expect(() => validateArenaReport(upperDigest)).toThrow(/SHA-256/)
  const dup = structuredClone(report) as unknown as {
    entries: { blindId: string }[]
  }
  dup.entries[1].blindId = dup.entries[0].blindId
  expect(() => validateArenaReport(dup)).toThrow(/duplicate/)
})

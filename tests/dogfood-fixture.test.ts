import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateHandoff, validateResult } from '../src/handoff-contract'
import { applyResultImport, realTestsPassed } from '../src/result-import'

// The committed M1 Task 5 dogfood artifacts are a contract fixture: if a
// future contract change breaks them, this test fails instead of the
// evidence silently rotting (Astra housekeeping).
const read = (name: string) =>
  readFileSync(new URL(`../examples/dogfood-m1t5/${name}`, import.meta.url), 'utf8')

test('dogfood handoff/result pair validates and applies', () => {
  const handoff = validateHandoff(JSON.parse(read('bikinpakeai-handoff.v1.json')))
  expect(handoff.ok).toBe(true)
  if (!handoff.ok) return
  const resultText = read('bikinpakeai-result.v1.json')
  const result = validateResult(JSON.parse(resultText))
  expect(result.ok).toBe(true)
  if (!result.ok) return

  // The pair answers the same spec for the same project.
  expect(result.value.ctxId).toBe(handoff.value.ctxId)
  expect(result.value.project.name).toBe(handoff.value.project.name)
  expect(read('handoff.md')).toContain(handoff.value.ctxId)

  const applied = applyResultImport({
    text: resultText,
    expectedCtxId: handoff.value.ctxId,
    projectName: handoff.value.project.name,
    boardTaskIds: handoff.value.tasks.map((t) => t.id),
    implementation: handoff.value.implementation.map(() => false),
  })
  expect(applied.ok).toBe(true)
  if (!applied.ok) return
  expect(applied.value.result.status).toBe('completed')
  // Historical dogfood result reported build + unit (+ `bun run check`,
  // scope unknown) but no UI test command: under the required-check
  // matrix it no longer establishes Testing (P1.1).
  expect(realTestsPassed(applied.value.result, handoff.value.ctxId)).toBe(false)
})

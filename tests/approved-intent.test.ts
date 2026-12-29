import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  buildHandoff, classifyPair, parseResultJson, renderHandoffMarkdown, specIdentityOf, validateHandoff,
  type HandoffV3,
} from '../src/handoff-contract'
import { acknowledgeTaskSource, generatePlanTasks, planFingerprint, reconcilePlanTasks, type ProjectPlan } from '../src/planning'
import { applyResultImport, buildTestsDone } from '../src/result-import'
import { approvedIntentInput, approvedPlan, resultForHandoff } from './fixtures/approved-intent'

const { project, template } = approvedIntentInput
const textOf = (name: string) => readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8')

function importFor(handoff: HandoffV3, text: string) {
  return applyResultImport({
    text,
    expectedCtxId: handoff.ctxId,
    expectedSpecDigest: handoff.run.specDigest,
    projectName: handoff.project.name,
    boardTaskIds: handoff.tasks.map(({ id }) => id),
    implementation: handoff.implementation.map(() => false),
  })
}

const revisions: { label: string; plan: ProjectPlan; markdown: string; sourceId: string }[] = [
  {
    label: 'flow steps',
    plan: { ...approvedPlan, flows: [{ ...approvedPlan.flows[0], steps: 'Confirm consent before picking a slot.' }] },
    markdown: 'Steps: Confirm consent before picking a slot.',
    sourceId: 'flow:flow-book',
  },
  {
    label: 'requirement note',
    plan: { ...approvedPlan, requirements: [{ ...approvedPlan.requirements[0], note: 'Require an invitation first.' }] },
    markdown: 'Note: Require an invitation first.',
    sourceId: 'requirement:req-book',
  },
  {
    label: 'scope',
    plan: { ...approvedPlan, scope: [false, false, false, false] },
    markdown: 'Patient appointment booking: out of scope',
    sourceId: 'plan:scope',
  },
]

for (const { label, plan, markdown, sourceId } of revisions) {
  test(`reapproved ${label} changes spec and expires results without rewriting the task`, () => {
    const boardTasks = generatePlanTasks(approvedPlan, [], project, template).map((task) =>
      task.source?.id === sourceId ? { ...task, title: 'Hand-edited ticket', description: 'Keep this detail' } : task,
    )
    const original = buildHandoff({ ...approvedIntentInput, boardTasks })
    const oldResult = resultForHandoff(original)
    const accepted = importFor(original, JSON.stringify(oldResult))
    if (!accepted.ok) throw new Error(accepted.errors.join(' '))

    const synced = reconcilePlanTasks(plan, planFingerprint(approvedPlan), boardTasks, project, template)
    expect(synced.find((task) => task.source?.id === sourceId)?.sourceReview?.kind).toBe('changed')
    const reviewed = synced.map(acknowledgeTaskSource)
    expect(reviewed).toEqual(boardTasks)
    const input = { ...approvedIntentInput, plan, boardTasks: reviewed }
    const revised = buildHandoff(input)
    expect(revised.tasks).toEqual(original.tasks)
    expect(revised.tasks.some(({ title, description }) => title === 'Hand-edited ticket' && description === 'Keep this detail')).toBe(true)
    expect(revised.ctxId).not.toBe(original.ctxId)
    expect(revised.run.specDigest).not.toBe(original.run.specDigest)
    expect(revised.run.handoffDigest).not.toBe(original.run.handoffDigest)
    expect(specIdentityOf(input)).toEqual({ ctxId: revised.ctxId, specDigest: revised.run.specDigest })
    expect(renderHandoffMarkdown(revised)).toContain(markdown)
    expect(validateHandoff(JSON.parse(JSON.stringify(revised))).ok).toBe(true)

    expect(importFor(revised, JSON.stringify(oldResult))).toMatchObject({ ok: false, errors: [
      expect.stringContaining('ctxId mismatch'), expect.stringContaining('specDigest mismatch'),
    ] })
    expect(importFor(revised, JSON.stringify({ ...oldResult, ctxId: revised.ctxId }))).toMatchObject({ ok: false, errors: [
      expect.stringContaining('specDigest mismatch'),
    ] })
    expect(buildTestsDone({
      imported: accepted.value.result, currentCtxId: revised.ctxId,
      currentSpecDigest: revised.run.specDigest, implementationComplete: true,
    })).toMatchObject({ buildDone: false, testsDone: false })
    expect(importFor(revised, JSON.stringify(resultForHandoff(revised))).ok).toBe(true)
  })
}

test('intent is structured and tampering breaks both digests', () => {
  const handoff = buildHandoff(approvedIntentInput)
  const intent = handoff.plan.approvedIntent!
  expect(intent.requirements).toEqual(approvedPlan.requirements)
  expect(intent.flows).toEqual(approvedPlan.flows)
  expect(intent.scope.slice(0, 2)).toEqual([
    { name: 'Patient appointment booking', included: true },
    { name: 'Patient & treatment records', included: false },
  ])
  const changed = structuredClone(handoff)
  changed.plan.approvedIntent!.flows[0].steps = 'New unapproved steps'
  expect(validateHandoff(changed)).toMatchObject({ ok: false, errors: [
    expect.stringContaining('run.specDigest'), expect.stringContaining('run.handoffDigest'),
  ] })
  const incomplete = structuredClone(handoff)
  const { note: _note, ...withoutNote } = intent.requirements[0]
  expect(validateHandoff({
    ...incomplete,
    plan: { ...incomplete.plan, approvedIntent: { ...intent, requirements: [withoutNote] } },
  })).toMatchObject({ ok: false, errors: [expect.stringContaining('plan.approvedIntent.requirements')] })
})

for (const version of [1, 3]) {
  test(`old v${version} pair is readable history, not current readiness`, () => {
    const handoff = validateHandoff(JSON.parse(textOf(`bikinpakeai-handoff.v${version}.json`)))
    const result = parseResultJson(textOf(`bikinpakeai-result.v${version}.json`))
    if (!handoff.ok || !result.ok) throw new Error('Historical fixtures must remain readable')
    expect(classifyPair({ handoff: handoff.value, result: result.value })).toMatchObject({
      status: 'stale', errors: [expect.stringContaining('does not bind approved intent')],
    })
    const revised = buildHandoff(approvedIntentInput)
    const relabeled = { ...result.value, ctxId: revised.ctxId, project: { name: revised.project.name } }
    expect(importFor(revised, JSON.stringify(relabeled))).toMatchObject({ ok: false, errors: expect.arrayContaining([
      expect.stringContaining(version === 1 ? 'does not bind approved intent' : 'specDigest mismatch'),
    ]) })
    expect(buildTestsDone({
      imported: { ...relabeled, importedAt: revised.exportedAt }, currentCtxId: revised.ctxId,
      currentSpecDigest: revised.run.specDigest, implementationComplete: true,
    })).toMatchObject({ buildDone: false, testsDone: false })
  })
}

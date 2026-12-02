import { expect, test } from 'bun:test'
import {
  acknowledgeTaskSource,
  createInitialPlan,
  generatePlanTasks,
  planFingerprint,
  reconcilePlanTasks,
  type BoardTask,
  type PlanRequirement,
  type ProjectPlan,
} from '../src/planning'

const project = 'Inventory workspace'
const requirement = (id: string, text: string): PlanRequirement => ({
  id, text, priority: 'High', branch: 'features', note: '',
})
const planWith = (...requirements: PlanRequirement[]): ProjectPlan => ({
  ...createInitialPlan(project, 'blank'), requirements,
})
const linkedTask = (tasks: BoardTask[], id: string) => {
  const task = tasks.find((item) => item.source?.id === `requirement:${id}`)
  if (!task) throw new Error(`Missing task for ${id}`)
  return task
}
const sync = (next: ProjectPlan, previous: ProjectPlan, tasks: BoardTask[]) =>
  reconcilePlanTasks(next, planFingerprint(previous), tasks, project, 'blank')

test('sync flags only changed links and retains every manually edited task field', () => {
  const original = planWith(requirement('search', 'Search items'), requirement('export', 'Export items'))
  const generated = generatePlanTasks(original, [], project, 'blank')
  const manuallyEdited: BoardTask = {
    ...linkedTask(generated, 'search'),
    title: 'Existing search ticket', description: 'Keep these notes', status: 'done',
    assignee: 'you', priority: 'Low', checklist: [{ id: 'manual', text: 'Verify results', done: true }],
  }
  const existing = generated.map((task) => task.id === manuallyEdited.id ? manuallyEdited : task)
  const next = planWith({ ...original.requirements[0], text: 'Filter items', note: 'Support keyboard input' }, original.requirements[1])
  const result = sync(next, original, existing)
  expect(linkedTask(result, 'export')).toBe(linkedTask(generated, 'export'))
  expect(linkedTask(result, 'search')).toMatchObject(manuallyEdited)
  expect(linkedTask(result, 'search').sourceReview).toMatchObject({
    kind: 'changed', before: { label: 'Search items' }, next: { label: 'Filter items' },
  })
  const acknowledged = acknowledgeTaskSource(linkedTask(result, 'search'))
  expect(acknowledged).toEqual({ ...manuallyEdited, source: { id: 'requirement:search', label: 'Filter items' } })
  expect(sync(next, next, [acknowledged])[0]).toBe(acknowledged)
})

test('repeated sync preserves the original source until the latest change is reviewed', () => {
  const original = planWith(requirement('search', 'Search items'))
  const next = planWith({ ...original.requirements[0], priority: 'Medium' })
  const latest = planWith({ ...next.requirements[0], note: 'Needs exact matches' })
  const pending = sync(next, original, generatePlanTasks(original, [], project, 'blank'))
  expect(linkedTask(pending, 'search').sourceReview?.before.details).toContain('High priority')
  const resynced = linkedTask(sync(latest, next, pending), 'search')
  expect(resynced.sourceReview?.before.details).toContain('High priority')
  expect(resynced.sourceReview?.next?.details).toContain('Needs exact matches')
})

test('removed sources keep tasks as standalone and deliberate task deletions stay deleted', () => {
  const original = planWith(requirement('old', 'Old requirement'), requirement('deleted-task', 'Keep in the plan'))
  const next = planWith(original.requirements[1], requirement('new', 'New requirement'))
  const existing = generatePlanTasks(original, [], project, 'blank').filter((task) => task.source?.id !== 'requirement:deleted-task')
  const updated = sync(next, original, existing)
  expect(updated.some((task) => task.source?.id === 'requirement:deleted-task')).toBe(false)
  expect(linkedTask(updated, 'new').sourceReview).toBeUndefined()
  const removed = linkedTask(updated, 'old')
  expect(removed.sourceReview).toMatchObject({ kind: 'removed', before: { label: 'Old requirement' } })
  const standalone = acknowledgeTaskSource(removed)
  expect(standalone.source).toBeUndefined()
  expect(standalone.sourceReview).toBeUndefined()
  expect(standalone.title).toBe(removed.title)
})

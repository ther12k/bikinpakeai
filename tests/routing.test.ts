import { describe, expect, test } from 'bun:test'
import {
  confirmExecution, dispatchConfirmed, executionFingerprint,
  isExecutionConfirmed, resolvePlanTasksModel, type ExecutionRequest,
} from '../src/routing'
const req: ExecutionRequest = {
  project: 'Demo', runId: 'run-1', sessionId: 'sess-1',
  harness: 'Claude Code', model: 'user-model', scope: '3 tasks · ctx-abc',
  steps: ['Design', 'Development', 'Testing'],
  costRisk: 'Your harness/model costs apply; no deploy.',
}
describe('Plan->Tasks routing', () => {
  test('Sol primary, GLM fallback labeled, never silent', () => {
    expect(resolvePlanTasksModel(true)).toEqual({ model: 'Sol', fallbackUsed: false, label: 'Sol (primary)' })
    const fb = resolvePlanTasksModel(false)
    expect(fb.model).toBe('GLM'); expect(fb.fallbackUsed).toBe(true)
    expect(fb.label).toContain('fallback')
  })
})
describe('Design->Test confirmation gate', () => {
  test('cancel/decline = zero dispatch', () => {
    let calls = 0
    expect(dispatchConfirmed(null, req, () => { calls++; return 1 })).toEqual({ dispatched: false })
    expect(calls).toBe(0)
  })
  test('confirmed exact request dispatches once', () => {
    const c = confirmExecution(req, new Date('2026-12-16T00:00:00Z'))
    expect(isExecutionConfirmed(c, req)).toBe(true)
    let calls = 0
    expect(dispatchConfirmed(c, req, () => { calls++; return 'ok' })).toEqual({ dispatched: true, value: 'ok' })
    expect(calls).toBe(1)
  })
  test('any change forces re-confirmation (zero dispatch)', () => {
    const c = confirmExecution(req)
    for (const changed of [
      { ...req, harness: 'Luna' }, { ...req, model: 'other' },
      { ...req, scope: '4 tasks' }, { ...req, steps: ['Design'] as const },
      { ...req, project: 'Other' }, { ...req, runId: 'run-2' },
      { ...req, sessionId: 'sess-2' }, { ...req, costRisk: 'different' },
    ]) {
      let calls = 0
      expect(dispatchConfirmed(c, changed as ExecutionRequest, () => { calls++ }).dispatched).toBe(false)
      expect(calls).toBe(0)
    }
  })
  test('fingerprint stable for same request, steps order-insensitive', () => {
    expect(executionFingerprint(req)).toBe(executionFingerprint({ ...req, steps: ['Testing', 'Design', 'Development'] }))
  })
  test('incomplete confirmation refused', () => {
    expect(() => confirmExecution({ ...req, model: ' ' })).toThrow()
    expect(() => confirmExecution({ ...req, steps: [] })).toThrow()
  })
})

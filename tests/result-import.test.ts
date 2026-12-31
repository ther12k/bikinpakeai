import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { applyResultImport, isResultExpired, realTestsPassed, runBadge } from '../src/result-import'
import { buildHandoff, isIsoDateTime, validateHandoff } from '../src/handoff-contract'
import { parseProjectSnapshot } from '../src/project-snapshot'
import {
  clearStoredSessionState,
  getStoredSessionState,
  registerStoredValue,
} from '../src/model'

const fixture = readFileSync(
  new URL('../examples/bikinpakeai-result.v1.json', import.meta.url),
  'utf8',
)
const base = {
  text: fixture,
  expectedCtxId: 'ctx-09511932',
  projectName: 'Klinik Gigi',
  boardTaskIds: ['task-1', 'task-2'],
  implementation: [true, false, false],
}

describe('result import (M1 Task 4)', () => {
  test('happy path: fixture applies impl statuses and testing rows', () => {
    const applied = applyResultImport(base)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    // impl-02 done in fixture; impl-01 untouched, impl-03 untouched.
    expect(applied.value.implementation).toEqual([true, true, false])
    expect(applied.value.taskStatuses).toEqual({
      'task-1': 'done',
      'impl-02': 'done',
    })
    expect(applied.value.testingRows).toEqual([
      { command: 'bun run build', status: 'passed' },
      { command: 'bunx tsc --noEmit', status: 'passed' },
      { command: 'bun test tests/', status: 'passed', output: 'all unit tests pass' },
      { command: 'bun run e2e', status: 'passed', output: 'UI flows pass' },
    ])
    expect(applied.value.result.commit?.sha).toHaveLength(40)
    expect(isIsoDateTime(applied.value.result.importedAt)).toBe(true)
  })

  test('ctx mismatch rejects with clear error and no application', () => {
    const applied = applyResultImport({ ...base, expectedCtxId: 'ctx-deadbeef' })
    expect(applied.ok).toBe(false)
    if (applied.ok) return
    expect(applied.errors.join(' ')).toContain('ctxId mismatch')
    expect(applied.errors.join(' ')).toContain('ctx-09511932')
  })

  test('project mismatch and unknown task id reject', () => {
    const wrongProject = applyResultImport({ ...base, projectName: 'Other' })
    expect(wrongProject.ok).toBe(false)
    const unknown = applyResultImport({ ...base, boardTaskIds: [] })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok)
      expect(unknown.errors.join(' ')).toContain('unknown task id "task-1"')
  })

  test('malformed JSON and malformed result reject (no state change)', () => {
    expect(applyResultImport({ ...base, text: '{nope' }).ok).toBe(false)
    const bad = JSON.parse(fixture)
    bad.tasks[0].status = 'maybe'
    const applied = applyResultImport({ ...base, text: JSON.stringify(bad) })
    expect(applied.ok).toBe(false)
    // Input implementation array is never mutated on rejection or success.
    expect(base.implementation).toEqual([true, false, false])
  })

  test('non-done impl statuses uncheck the box', () => {
    const partial = JSON.parse(fixture)
    partial.status = 'partial' // blocked task: completed would contradict
    partial.tasks = [{ id: 'impl-01', status: 'blocked' }]
    const applied = applyResultImport({ ...base, text: JSON.stringify(partial) })
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.value.implementation[0]).toBe(false)
  })

  test('badge logic: simulated until a real result is attached', () => {
    expect(runBadge(null)).toEqual({ label: 'Simulated', simulated: true })
    const applied = applyResultImport(base)
    if (!applied.ok) throw new Error('fixture must apply')
    expect(runBadge(applied.value.result)).toEqual({
      label: 'Agent reported · Pi',
      simulated: false,
    })
  })
})

describe('carryovers', () => {
  test('exportedAt must be strict ISO 8601 (Dot P3)', () => {
    expect(isIsoDateTime('2026-12-14T00:00:00.000Z')).toBe(true)
    expect(isIsoDateTime('2026-12-14T07:00:00+07:00')).toBe(true)
    expect(isIsoDateTime('Dec 14 2026')).toBe(false)
    expect(isIsoDateTime('2026-12-14')).toBe(false)
    expect(isIsoDateTime('2026-13-40T99:99:99Z')).toBe(false)
    const handoff = JSON.parse(
      readFileSync(
        new URL('../examples/bikinpakeai-handoff.v1.json', import.meta.url),
        'utf8',
      ),
    )
    handoff.exportedAt = 'yesterday'
    const validation = validateHandoff(handoff)
    expect(validation.ok).toBe(false)
    if (!validation.ok)
      expect(validation.errors.join(' ')).toContain('exportedAt')
  })

  test('snapshot exportedAt non-ISO is rejected', () => {
    const snapshot = {
      app: 'bikinpakeai',
      schemaVersion: 1,
      exportedAt: 'Dec 14 2026',
      project: { name: 'X', template: 'blank' },
      state: {},
    }
    expect(() => parseProjectSnapshot(JSON.stringify(snapshot))).toThrow(
      /exportedAt/,
    )
  })

  test('clearStoredSessionState drops session values (Gemini P2)', () => {
    registerStoredValue('probe-key', 123)
    expect(getStoredSessionState()['probe-key']).toBe(123)
    clearStoredSessionState()
    expect(getStoredSessionState()).toEqual({})
  })
})

describe('Dot PR#5 regressions', () => {
  const specInput = (overview: string, done = false, status: 'todo' | 'done' = 'todo') => ({
    project: 'Klinik Gigi', template: 'clinic' as const, agent: 'Pi', branch: 'main',
    stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
    plan: { overview, criteria: ['Book online'], requirements: [], flows: [], scope: [] },
    boardTasks: [{ id: 'task-1', number: 1, title: 'Booking', description: 'd', status, priority: 'High' as const, area: 'Frontend', assignee: 'agent', checklist: [{ id: 'c1', text: 'Works', done: false }] }],
    implementationTasks: [{ name: 'Frontend', done }],
    screens: [{ id: 'home', name: 'Home', kind: 'home' as const }],
    settings: { accent: '#7250d5', typography: 'Editorial' as const, headline: 'Expert care.' },
  })
  test('stale result for plan A cannot pass changed plan B (same ids)', () => {
    const a = buildHandoff(specInput('Plan A'))
    const b = buildHandoff(specInput('Plan B — different scope'))
    expect(b.ctxId).not.toBe(a.ctxId)
    const resultA = JSON.stringify({ ...JSON.parse(fixture), ctxId: a.ctxId })
    const applied = applyResultImport({ ...base, text: resultA, expectedCtxId: b.ctxId })
    expect(applied.ok).toBe(false)
    if (!applied.ok) expect(applied.errors.join(' ')).toContain('ctxId mismatch')
  })
  test('status-only progress does not change ctx (re-import idempotent)', () => {
    const before = buildHandoff(specInput('Plan A'))
    const after = buildHandoff(specInput('Plan A', true, 'done'))
    expect(after.ctxId).toBe(before.ctxId)
  })
})

describe('expired result after spec change (Dot PR#5 round 2)', () => {
  const input = (patch: Record<string, unknown> = {}) => ({
    project: 'Klinik Gigi', template: 'clinic' as const, agent: 'Pi', branch: 'main',
    stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
    plan: { overview: 'Plan A', criteria: ['Book online'], requirements: [], flows: [], scope: [] },
    boardTasks: [{ id: 'task-1', number: 1, title: 'Booking', description: 'd', status: 'todo' as const, priority: 'High' as const, area: 'Frontend', assignee: 'agent', checklist: [] }],
    implementationTasks: [{ name: 'Frontend', done: true }],
    screens: [{ id: 'home', name: 'Home', kind: 'home' as const }],
    settings: { accent: '#7250d5', typography: 'Editorial' as const, headline: 'Expert care.' },
    ...patch,
  })
  const importedFor = (ctxId: string) => {
    const applied = applyResultImport({ ...base, text: JSON.stringify({ ...JSON.parse(fixture), ctxId }), expectedCtxId: ctxId })
    if (!applied.ok) throw new Error('fixture must apply')
    return applied.value.result
  }
  test('matching result still passes; branch switch expires it', () => {
    const main = buildHandoff(input())
    const result = importedFor(main.ctxId)
    expect(isResultExpired(result, main.ctxId)).toBe(false)
    expect(realTestsPassed(result, main.ctxId)).toBe(true)
    const feature = buildHandoff(input({ branch: 'feature/x' }))
    expect(feature.ctxId).not.toBe(main.ctxId)
    expect(isResultExpired(result, feature.ctxId)).toBe(true)
    expect(realTestsPassed(result, feature.ctxId)).toBe(false)
  })
  test('stack or design change expires it', () => {
    const main = buildHandoff(input())
    const result = importedFor(main.ctxId)
    const stackChanged = buildHandoff(input({ stack: ['React + Vite', 'PostgreSQL', 'Browser storage', 'Tailwind CSS'] }))
    const designChanged = buildHandoff(input({ settings: { accent: '#3778bd', typography: 'Editorial', headline: 'Expert care.' } }))
    expect(realTestsPassed(result, stackChanged.ctxId)).toBe(false)
    expect(realTestsPassed(result, designChanged.ctxId)).toBe(false)
  })
  test('snapshot reload onto different branch: restored result is expired', () => {
    const main = buildHandoff(input())
    const result = importedFor(main.ctxId)
    // Snapshot carries the result + feature branch; after reload the
    // Workspace recomputes ctx from restored state and must expire it.
    const restoredCtx = buildHandoff(input({ branch: 'feature/x' })).ctxId
    const restoredResult = JSON.parse(JSON.stringify(result))
    expect(isResultExpired(restoredResult, restoredCtx)).toBe(true)
    expect(realTestsPassed(restoredResult, restoredCtx)).toBe(false)
    // Reload onto the SAME spec keeps it passing.
    expect(realTestsPassed(restoredResult, main.ctxId)).toBe(true)
  })
})

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { applyResultImport, runBadge } from '../src/result-import'
import { isIsoDateTime, validateHandoff } from '../src/handoff-contract'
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
      { command: 'bun run check', status: 'passed' },
      { command: 'bun test tests/', status: 'passed', output: 'all tests pass' },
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
      label: 'Real run · Pi',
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

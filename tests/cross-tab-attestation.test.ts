import { describe, expect, test } from 'bun:test'
import { mergeManualCheckAttestation } from '../src/required-checks'
import { mergeTaskSourceToggle } from '../src/result-import'

// Astra PR56 P1 x2: a stale tab's whole-record write resurrected an
// attestation another tab withdrew. Toggles must merge only the
// toggled entry onto the persisted record.
describe('cross-tab attestation merge', () => {
  test('checking UI does not resurrect withdrawn unit', () => {
    // Tab A withdrew unit; persisted record is the truth.
    const persisted = { ctxId: 'ctx', resultKey: 'rk', checks: { unit: false, build: true } }
    // Stale tab B (rendered unit:true) checks UI.
    const merged = mergeManualCheckAttestation(persisted, 'ctx', 'rk', 'ui', true)
    expect(merged.checks).toEqual({ unit: false, build: true, ui: true })
  })

  test('persisted record bound elsewhere contributes nothing', () => {
    const persisted = { ctxId: 'other', resultKey: 'rk', checks: { unit: true } }
    expect(mergeManualCheckAttestation(persisted, 'ctx', 'rk', 'ui', true).checks)
      .toEqual({ ui: true })
    const wrongResult = { ctxId: 'ctx', resultKey: 'old', checks: { unit: true } }
    expect(mergeManualCheckAttestation(wrongResult, 'ctx', 'rk', 'ui', true).checks)
      .toEqual({ ui: true })
  })

  test('checking item 2 does not resurrect withdrawn item 1', () => {
    const persisted = { ctxId: 'ctx', resultKey: null, sources: [null, null, 'manual' as const] }
    const merged = mergeTaskSourceToggle(persisted, 'ctx', null, 1, true, 3)
    expect(merged.sources).toEqual([null, 'manual', 'manual'])
  })

  test('withdrawing item 2 keeps persisted item 1 manual', () => {
    const persisted = { ctxId: 'ctx', resultKey: null, sources: ['manual' as const, 'manual' as const] }
    expect(mergeTaskSourceToggle(persisted, 'ctx', null, 1, false, 2).sources)
      .toEqual(['manual', null])
  })

  test('agent provenance preserved only when result reports it done', () => {
    const persisted = { ctxId: 'ctx', resultKey: 'rk', sources: ['agent' as const, 'agent' as const] }
    const merged = mergeTaskSourceToggle(persisted, 'ctx', 'rk', 1, true, 2, new Set(['impl-01']))
    expect(merged.sources).toEqual(['agent', 'manual'])
    const unreported = mergeTaskSourceToggle(persisted, 'ctx', 'rk', 1, true, 2, new Set())
    expect(unreported.sources).toEqual([null, 'manual'])
  })
})

import { applyImportToPersisted } from '../src/result-import'

describe('stale result import vs concurrent withdrawal (Astra r11 P1)', () => {
  test('unreported withdrawn item stays withdrawn', () => {
    // Tab A withdrew impl-01 (persisted false/null). Tab B imports a
    // result reporting only impl-02 done; impl-01 unreported.
    const merged = applyImportToPersisted({
      persistedTasks: [false, false],
      persistedRecord: { ctxId: 'ctx', resultKey: null, sources: [null, null] },
      result: {
        ctxId: 'ctx', importedAt: '2026-12-30T00:00:00Z',
        tasks: [{ id: 'impl-02', status: 'done' }],
      } as never,
      taskStatuses: { 'impl-02': 'done' },
      count: 2,
    })
    expect(merged.tasks).toEqual([false, true])
    expect(merged.record.sources).toEqual([null, 'agent'])
  })

  test('reported not-done beats persisted manual claim', () => {
    const merged = applyImportToPersisted({
      persistedTasks: [true],
      persistedRecord: { ctxId: 'ctx', resultKey: null, sources: ['manual'] },
      result: {
        ctxId: 'ctx', importedAt: '2026-12-30T00:00:00Z',
        tasks: [{ id: 'impl-01', status: 'blocked' }],
      } as never,
      taskStatuses: { 'impl-01': 'blocked' },
      count: 1,
    })
    expect(merged.tasks).toEqual([false])
    expect(merged.record.sources).toEqual([null])
  })
})

import { expect, test } from 'bun:test'
import { commitSharedEvidenceBatch } from '../src/model'
import { STORAGE_PREFIX } from '../src/storage-keys'
import { preflightAttestationUpdate, resultIdentityStillCurrent } from '../src/evidence-commit'

class MemoryStorage {
  values = new Map<string, string>()
  failAt: string | null = null
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { if (key === this.failAt) throw new Error('write failed'); this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

test('A2 preflight refuses stale plan/environment and toggles only selected scoped index', () => {
  const base = { renderedEnvironment: 'Staging', renderedPlan: { overview: 'A' }, persistedEnvironment: 'Staging', persistedPlan: { overview: 'B' }, currentByEnvironment: { Staging: [false, true, false], Production: [true, false, true] }, environment: 'Staging', index: 0, checked: true }
  expect(preflightAttestationUpdate(base)).toBeNull()
  expect(preflightAttestationUpdate({ ...base, persistedPlan: base.renderedPlan, persistedEnvironment: 'Production' })).toBeNull()
  expect(preflightAttestationUpdate({ ...base, persistedPlan: base.renderedPlan })).toEqual({ Staging: [true, true, false], Production: [true, false, true] })
})

test('F1 batch rollback restores exact prior raw values and removes absent keys; success commits all', () => {
  const storage = new MemoryStorage()
  const a = `${STORAGE_PREFIX}batch-a`, b = `${STORAGE_PREFIX}batch-b`
  storage.values.set(a, 'old-raw')
  storage.failAt = b
  expect(commitSharedEvidenceBatch([() => { storage.setItem(a, 'new'); return true }, () => { storage.setItem(b, 'new'); return true }], ['batch-a', 'batch-b'], storage)).toBe(false)
  expect(storage.getItem(a)).toBe('old-raw')
  expect(storage.getItem(b)).toBeNull()
  storage.failAt = null
  expect(commitSharedEvidenceBatch([() => { storage.setItem(a, 'committed'); return true }, () => { storage.setItem(b, 'also'); return true }], ['batch-a', 'batch-b'], storage)).toBe(true)
  expect(storage.getItem(a)).toBe('committed')
  expect(storage.getItem(b)).toBe('also')
})

test('F2 compares persisted export ctx to rendered export ctx and validates current spec separately', () => {
  const check = (run: unknown, persistedExportCtx: string) => resultIdentityStillCurrent({
    appliedResult: { run: 'r1', normalized: true },
    persistedRun: run,
    renderedRun: { id: 'r1' },
    persistedCtx: persistedExportCtx,
    renderedExportCtx: 'ctx-export-1',
    isValidForIdentity: (result, candidate) => (result as { run: string }).run === (candidate as { id: string }).id,
  })
  expect(check({ id: 'r2' }, 'ctx-export-1')).toBe(false)
  expect(check({ id: 'r1' }, 'ctx-export-2')).toBe(false)
  // Bridge accept mirrors this: export ctx marker differs from computed
  // current spec ctx; currentResult validates the result against that spec.
  expect(check({ id: 'r1' }, 'ctx-export-1')).toBe(true)
})

test('S1 toggle task + provenance batch rolls back both records on second-key failure', () => {
  const storage = new MemoryStorage()
  const tasks = `${STORAGE_PREFIX}tasks-demo`, sources = `${STORAGE_PREFIX}task-sources-demo`
  storage.values.set(tasks, '[false,true]')
  storage.failAt = sources
  expect(commitSharedEvidenceBatch([() => { storage.setItem(tasks, '[true,true]'); return true }, () => { storage.setItem(sources, '{"new":true}'); return true }], ['tasks-demo', 'task-sources-demo'], storage)).toBe(false)
  expect(storage.getItem(tasks)).toBe('[false,true]')
  expect(storage.getItem(sources)).toBeNull()
})

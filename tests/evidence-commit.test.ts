import { expect, test } from 'bun:test'
import { commitSharedEvidenceBatch, readPersistedValue } from '../src/model'
import { projectKey, STORAGE_PREFIX } from '../src/storage-keys'
import { preflightAttestationUpdate, resultIdentityStillCurrent } from '../src/evidence-commit'

class MemoryStorage {
  values = new Map<string, string>()
  failAt: string | null = null
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { if (key === this.failAt) throw new Error('write failed'); this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

test('persisted environment read used by preflight accepts a valid stored environment outside shared-evidence allowlist', () => {
  const storage = new MemoryStorage()
  const environmentKey = `${STORAGE_PREFIX}${projectKey('environment', 'demo')}`
  storage.values.set(environmentKey, JSON.stringify('Staging'))
  expect(readPersistedValue(projectKey('environment', 'demo'), 'Production', storage)?.value).toBe('Staging')
  // handoff-ctx is likewise an ordinary persisted value, not shared evidence.
  const ctxKey = `${STORAGE_PREFIX}${projectKey('handoff-ctx', 'demo')}`
  storage.values.set(ctxKey, JSON.stringify('ctx-12345678'))
  expect(readPersistedValue(projectKey('handoff-ctx', 'demo'), '', storage)?.value).toBe('ctx-12345678')
})

test('A2 preflight refuses stale plan/environment and normalizes defaulted criteria before compare', () => {
  const rendered = { overview: 'A', requirements: [], flows: [], scope: [], criteria: ['Clinic default'] }
  const base = { renderedEnvironment: 'Staging', renderedPlan: rendered, persistedEnvironment: 'Staging', persistedPlan: { overview: 'B', requirements: [], flows: [], scope: [] }, defaultCriteria: ['Clinic default'], currentByEnvironment: { Staging: [false, true, false], Production: [true, false, true] }, environment: 'Staging', index: 0, checked: true }
  expect(preflightAttestationUpdate(base)).toBeNull()
  expect(preflightAttestationUpdate({ ...base, persistedPlan: rendered, persistedEnvironment: 'Production' })).toBeNull()
  expect(preflightAttestationUpdate({ ...base, persistedPlan: { ...rendered, overview: 'B' } })).toBeNull()
  expect(preflightAttestationUpdate({ ...base, persistedPlan: { overview: 'A', requirements: [], flows: [], scope: [] } })).toEqual({ Staging: [true, true, false], Production: [true, false, true] })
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

test('F2 accepts result bound to persisted active run despite stale render; refuses supersession and binding mismatch', () => {
  const run = (runId: string, handoffDigest = 'sha256:' + 'a'.repeat(64)) => ({ ctxId: 'ctx-result', runId, specDigest: 'sha256:' + 'b'.repeat(64), handoffDigest, baseCommit: null })
  const result = (binding: ReturnType<typeof run>) => ({ schemaVersion: 3 as const, ctxId: 'ctx-result', project: { name: 'demo' }, run: binding }) as any
  const history = { ...run('run-active'), priorSpecs: [] }
  // Rendered run may still be null or stale immediately after export; helper
  // only consults persisted run history and the already-validated result.
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active')), persistedHistory: history })).toBe(true)
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active')), persistedHistory: { ...run('run-newer'), priorSpecs: [] } })).toBe(false)
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active', 'sha256:' + 'c'.repeat(64))), persistedHistory: history })).toBe(false)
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

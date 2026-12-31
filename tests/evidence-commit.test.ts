import { expect, test } from 'bun:test'
import { clearStoredSessionState, commitSharedEvidenceBatch, createStoredSetter, getStoredSessionState, readPersistedValue, readSharedEvidence, resolveStoredValue, setStoredWriteListener } from '../src/model'
import { pendingSyncKey, projectKey, STORAGE_PREFIX, storedWriteProject, tombstoneKeyFor } from '../src/storage-keys'
import { acceptanceRevisionStillCurrent, acceptAndNotify, captureAcceptanceRevision, commitAcceptedResult, composeCoherentBackup, preflightAttestationUpdate, readAcceptanceWorkspace, readAttestationBinding, resultIdentityStillCurrent, startHandoffDispatch, startRepositoryWrite } from '../src/evidence-commit'
import { buildHandoff, exportedRunRecordOf, specIdentityOf } from '../src/handoff-contract'
import { markPendingSync } from '../src/project-store'
import { recordExportedRun } from '../src/run-contract'
import { applyResultImport, mergeTaskSourceToggle, resultAttestationKey, resultScopeOf } from '../src/result-import'
import { mergeManualCheckAttestation } from '../src/required-checks'
import { approvedIntentInput, resultForHandoff } from './fixtures/approved-intent'
import { generatePlanTasks } from '../src/planning'
import { confirmExecution, type ExecutionConfirmation, type ExecutionRequest } from '../src/routing'

class MemoryStorage {
  values = new Map<string, string>()
  failAt: string | null = null
  get length() { return this.values.size }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { if (key === this.failAt) throw new Error('write failed'); this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

const dispatchRequest = (project: string, runId: string): ExecutionRequest => ({
  project, runId, sessionId: 'session', harness: 'Pi', model: 'model-a',
  scope: 'approved scope', steps: ['Design', 'Development', 'Testing'], costRisk: 'manual export',
})
const confirmedConsent = (project: string, runId: string) => {
  const request = dispatchRequest(project, runId)
  const confirmation = confirmExecution(request)
  return { fingerprint: confirmation.fingerprint, read: () => ({ confirmation, request }) }
}

test.each(['superseded', 'unexported', 'already-superseded', 'companion', 'fresh-successor', 'first-write', 'no-lock', 'failed-reservation'] as const)('Astra E5: queued repository dispatch checks the prepared binding (%s)', async (mode) => {
  const storage = new MemoryStorage()
  const { project } = approvedIntentInput
  const a = buildHandoff({ ...approvedIntentInput, repositoryId: 'target' })
  const b = buildHandoff({ ...approvedIntentInput, repositoryId: 'target', runId: 'run-00000000-0000-4000-8000-000000000031' })
  const run = { ...exportedRunRecordOf(a), exportGeneration: 1 }
  const delivered = { ...exportedRunRecordOf(mode === 'companion' ? a : b), exportGeneration: 2, settlement: 'download' as const }
  const key = `${STORAGE_PREFIX}${projectKey('handoff-run', project)}`
  const next = recordExportedRun(mode === 'unexported' ? null : run, delivered)
  const previewBinding = mode === 'unexported' || mode === 'first-write' ? null : mode === 'already-superseded' ? next : run
  if (previewBinding) storage.setItem(key, JSON.stringify(previewBinding))
  let locked = false
  const events: [string, boolean][] = []
  const target = mode === 'fresh-successor' ? exportedRunRecordOf(b) : run
  const dispatch = await startRepositoryWrite({
    project, run: target, previewBinding, consent: confirmedConsent(project, target.runId),
    resultScope: resultScopeOf(project, approvedIntentInput.boardTasks.map(({ id }) => id), approvedIntentInput.implementationTasks.length),
    reserve: () => { events.push(['reserve', locked]); return mode === 'failed-reservation' ? null : () => {} },
    write: async () => { events.push(['write', locked]); return { ok: true } },
  }, async (operation) => {
    if (mode === 'no-lock') return null
    await Promise.resolve()
    // Another tab may export while this click waits for the evidence lock.
    if (mode === 'superseded' || mode === 'unexported' || mode === 'companion') storage.setItem(key, JSON.stringify(next))
    locked = true
    try { return operation() } finally { locked = false }
  }, storage)
  if (mode === 'companion' || mode === 'fresh-successor' || mode === 'first-write') {
    expect(dispatch.ok).toBe(true)
    if (dispatch.ok) await expect(dispatch.outcome).resolves.toEqual({ ok: true })
    expect(events).toEqual([['reserve', true], ['write', true]])
  } else {
    expect(events).toEqual(mode === 'failed-reservation' ? [['reserve', true]] : [])
    expect(dispatch).toMatchObject({ ok: false, error: expect.stringContaining(
      mode === 'no-lock' || mode === 'failed-reservation' ? 'Nothing was sent' : 'preview again',
    ) })
  }
})

test.each([false, true])('Astra F3: acceptance during the lock wait blocks the accepted run, not a fresh successor (%s)', async (fresh) => {
  const storage = new MemoryStorage()
  const { project, boardTasks, implementationTasks } = approvedIntentInput
  const handoff = buildHandoff({ ...approvedIntentInput, repositoryId: 'target' })
  const run = exportedRunRecordOf(handoff)
  storage.setItem(`${STORAGE_PREFIX}${projectKey('handoff-run', project)}`, JSON.stringify(run))
  let reservations = 0
  let writes = 0
  const target = fresh ? { ...run, runId: 'run-00000000-0000-4000-8000-000000000031' } : run
  const input = {
    project, run: target, previewBinding: run, consent: confirmedConsent(project, target.runId),
    resultScope: resultScopeOf(project, boardTasks.map(({ id }) => id), implementationTasks.length),
    reserve: () => { reservations++; return () => {} },
    write: async () => { writes++ },
  }
  const dispatch = await startRepositoryWrite(input, async (operation) => {
    await Promise.resolve()
    const accepted = { ...resultForHandoff(handoff), importedAt: handoff.exportedAt }
    storage.setItem(`${STORAGE_PREFIX}${projectKey('imported-result', project)}`, JSON.stringify(accepted))
    return operation()
  }, storage)
  expect([reservations, writes]).toEqual(fresh ? [1, 1] : [0, 0])
  if (fresh) expect(dispatch.ok).toBe(true)
  else expect(dispatch).toMatchObject({ ok: false, error: expect.stringContaining('accepted') })
})

for (const transport of ['repository', 'clipboard', 'download'] as const) {
  test.each(['cancel', 'model-change', 'reconfirm', 'unchanged'] as const)(`Astra G2: ${transport} rechecks live execution consent after a lock wait (%s)`, async (change) => {
    const storage = new MemoryStorage()
    const { project, boardTasks, implementationTasks } = approvedIntentInput
    const run = exportedRunRecordOf(buildHandoff(approvedIntentInput))
    let request = dispatchRequest(project, run.runId)
    let confirmation: ExecutionConfirmation | null = confirmExecution(request)
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let entered = false
    const withLock = async <T>(operation: () => T): Promise<T> => {
      await held
      entered = true
      return operation()
    }
    let reservations = 0
    let delivered = 0
    const input = {
      project, run, previewBinding: null,
      resultScope: resultScopeOf(project, boardTasks.map(({ id }) => id), implementationTasks.length),
      consent: { fingerprint: confirmation.fingerprint, read: () => ({ confirmation, request }) },
      reserve: () => { reservations++; return () => {} },
      write: async () => { delivered++ },
    }
    const pending = transport === 'repository'
      ? startRepositoryWrite(input, withLock, storage)
      : startHandoffDispatch(input, () => { input.reserve(); delivered++ }, withLock, storage)
    expect([entered, reservations, delivered]).toEqual([false, 0, 0])
    if (change === 'cancel') confirmation = null
    if (change === 'model-change') request = { ...request, model: 'model-b' }
    if (change === 'reconfirm') {
      request = { ...request, runId: 'run-00000000-0000-4000-8000-000000000031' }
      confirmation = confirmExecution(request)
    }
    release()
    const result = await pending
    expect(entered).toBe(true)
    expect([reservations, delivered]).toEqual(change === 'unchanged' ? [1, 1] : [0, 0])
    if (change === 'unchanged') expect(result.ok).toBe(true)
    else expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Nothing was sent') })
  })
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

test('R15 F1: failed durable batch restores tombstone, journal, and session without reviving legacy tasks', () => {
  const storage = new MemoryStorage()
  const project = 'r15-batch'
  const tasks = projectKey('tasks', project)
  const sources = projectKey('task-sources', project)
  const prefix = (key: string) => `${STORAGE_PREFIX}${key}`
  const marker = prefix(tombstoneKeyFor(tasks)!)
  const journal = pendingSyncKey(project)
  storage.setItem(prefix(`tasks-${project}`), '[true,true]')
  storage.setItem(marker, ' true ')
  storage.setItem(prefix(sources), ' [null] ')
  const previousIntent = markPendingSync(storage, project)
  storage.setItem(journal, ` ${JSON.stringify(previousIntent)} `)
  expect(readSharedEvidence(tasks, [false], storage)?.value).toEqual([false])
  const before = new Map(storage.values)
  const sessionBefore = getStoredSessionState()
  setStoredWriteListener((key, phase) => {
    const owner = storedWriteProject(key, storage)
    if (owner && phase === 'intent') markPendingSync(storage, owner)
  })
  const writeTask = createStoredSetter(tasks, { current: [false] }, () => {}, () => storage, true)
  const writeSources = createStoredSetter(sources, { current: [null] as Array<string | null> }, () => {}, () => storage, true)
  storage.failAt = prefix(sources)
  try {
    let firstSucceeded = false
    let during: string | null = null
    let deletedMarker: string | null = null
    expect(commitSharedEvidenceBatch([
      () => {
        firstSucceeded = writeTask([true])
        during = storage.getItem(journal)
        deletedMarker = storage.getItem(marker)
        return firstSucceeded
      },
      () => writeSources(['manual']),
    ], [tasks, sources], storage)).toBe(false)
    expect(firstSucceeded).toBe(true)
    expect(deletedMarker).toBeNull()
    expect(JSON.parse(during!).superseded).toContain(previousIntent.revision)
    expect(storage.values).toEqual(before)
    expect(getStoredSessionState()).toEqual(sessionBefore)
    expect(readSharedEvidence(tasks, [false], storage)?.value).toEqual([false])
    expect(readSharedEvidence(sources, [], storage)?.value).toEqual([null])
    expect(resolveStoredValue(tasks, [false], storage)).toEqual([false])
    expect(storage.getItem(prefix(tasks))).toBeNull()
  } finally {
    setStoredWriteListener(null)
    clearStoredSessionState()
  }
})

test('F2 accepts result bound to persisted active run despite stale render; refuses supersession and binding mismatch', () => {
  const run = (runId: string, handoffDigest = 'sha256:' + 'a'.repeat(64)) => ({ ctxId: 'ctx-result', runId, specDigest: 'sha256:' + 'b'.repeat(64), handoffDigest, baseCommit: null })
  const result = (binding: ReturnType<typeof run>) => ({ schemaVersion: 3 as const, ctxId: 'ctx-result', project: { name: 'demo' }, run: binding }) as any
  const history = { ...run('run-active'), priorSpecs: [] }
  // Rendered run may still be null or stale immediately after export; helper
  // only consults persisted run history and the already-validated result.
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active')), persistedHistory: history })).toBe(true)
  // Fixture B history may be promoted by another spec export; the exact
  // run remains valid in priorSpecs and must still attach.
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active')), persistedHistory: { ...{ ...run('run-other'), ctxId: 'ctx-other', specDigest: 'sha256:' + 'd'.repeat(64) }, priorSpecs: [run('run-active')] } })).toBe(true)
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active')), persistedHistory: { ...run('run-newer'), priorSpecs: [] } })).toBe(false)
  expect(resultIdentityStillCurrent({ appliedResult: result(run('run-active', 'sha256:' + 'c'.repeat(64))), persistedHistory: history })).toBe(false)
})

test('F1.2 bridge acceptance notifies only after successful promise resolution', async () => {
  const events: string[] = []
  let resolve!: (ok: boolean) => void
  const pending = new Promise<boolean>((done) => { resolve = done })
  const accepted = acceptAndNotify(() => pending, (message) => events.push(message))
  expect(events).toEqual([])
  resolve(false)
  expect(await accepted).toBe(false)
  expect(events).toEqual([])
  expect(await acceptAndNotify(async () => true, (message) => events.push(message))).toBe(true)
  expect(events).toEqual(['Accepted bridge-detected result (Agent reported)'])
})

test('F2 legit export then bridge result accepts with stable workspace revision; queued A rejects after C', () => {
  // Same-tab export persists a new handoff-run before result validation.
  // The result is validated against that new run; accepting it must not
  // treat the expected run transition as workspace drift.
  const stable = { ctx: 'ctx-C', spec: 'spec-C', tasks: [false], sources: { ctxId: 'ctx-C', resultKey: null }, stale: [3] }
  const beforeExport = captureAcceptanceRevision({ workspace: { ...stable, run: 'run-prior' }, result: { id: 'prior' } })
  const afterExport = captureAcceptanceRevision({ workspace: { ...stable, run: 'run-C' }, result: { id: 'prior' } })
  const validatedAfterExport = captureAcceptanceRevision({ workspace: { ...stable, run: 'run-C' }, result: { id: 'prior' } })
  expect(acceptanceRevisionStillCurrent(validatedAfterExport, { workspace: { ...stable, run: 'run-C' }, result: { id: 'prior' } })).toBe(true)
  expect(acceptanceRevisionStillCurrent(beforeExport, { workspace: { ...stable, run: 'run-C' }, result: { id: 'prior' } })).toBe(false)
  expect(acceptanceRevisionStillCurrent(afterExport, { workspace: { ...stable, run: 'run-C' }, result: { id: 'result-C' } })).toBe(false)
  const queuedA = captureAcceptanceRevision({ workspace: { ctx: 'ctx-A', spec: 'spec-A', tasks: [false], sources: { ctxId: 'ctx-A' }, stale: [3] }, result: { id: 'prior' } })
  expect(acceptanceRevisionStillCurrent(queuedA, { workspace: { ...stable, run: 'run-C' }, result: { id: 'result-C' } })).toBe(false)
})

function seedAcceptanceStorage() {
  const storage = new MemoryStorage()
  const { project, template, agent, stack, plan, screens, settings, boardTasks, branch, implementationTasks } = approvedIntentInput
  const set = (key: string, value: unknown) => storage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value))
  const setBase = (base: string, value: unknown) => set(projectKey(base, project), value)
  set('project-templates', { [project]: template })
  set('coding-agent', agent)
  set('tech-stack', stack)
  for (const [base, value] of Object.entries({
    'product-plan': plan, screens, design: settings, 'task-board': boardTasks, branch,
  })) setBase(base, value)
  const renderedSpec = specIdentityOf(approvedIntentInput)
  const identity = { project, renderedSpec, implementationTasks, defaultAgent: 'Claude Code', defaultStack: [] }
  const read = () => readAcceptanceWorkspace(identity, storage)
  const readRevision = () => {
    const workspace = read()
    return workspace && { workspace, result: null }
  }
  return { storage, project, template, renderedSpec, identity, set, setBase, readRevision }
}

test('R15 F2: matching persisted spec captures and accepts; cross-tab spec changes refuse both', () => {
  const { readRevision, renderedSpec, setBase } = seedAcceptanceStorage()
  const handoff = buildHandoff(approvedIntentInput)
  const history = exportedRunRecordOf(handoff)
  const applied = applyResultImport({
    text: JSON.stringify(resultForHandoff(handoff)),
    projectName: approvedIntentInput.project,
    expectedCtxId: renderedSpec.ctxId,
    expectedSpecDigest: renderedSpec.specDigest,
    exportedRun: history,
    boardTaskIds: [], implementation: [false],
  })
  if (!applied.ok) throw new Error(applied.errors.join(' '))
  const captured = readRevision()!
  const expected = captureAcceptanceRevision(captured)
  const accept = () => {
    const actual = readRevision()
    return actual !== null && acceptanceRevisionStillCurrent(expected, actual) &&
      resultIdentityStillCurrent({ appliedResult: applied.value.result, persistedHistory: history })
  }
  expect(captured.workspace).toMatchObject(renderedSpec)
  expect(accept()).toBe(true)
  setBase('screens', [{ id: 'new', name: 'New screen', kind: 'custom' }])
  expect(readRevision()).toBeNull()
  expect(accept()).toBe(false)
  setBase('screens', [])
  setBase('product-plan', { ...approvedIntentInput.plan, overview: 'Changed in another tab' })
  expect(readRevision()).toBeNull()
  expect(accept()).toBe(false)
})

test('R15 F2: unreadable persisted identity inputs refuse revision capture', () => {
  for (const key of ['coding-agent', 'tech-stack', 'project-templates', projectKey('task-board', approvedIntentInput.project)]) {
    const { storage, readRevision } = seedAcceptanceStorage()
    storage.setItem(`${STORAGE_PREFIX}${key}`, '{broken')
    expect(readRevision()).toBeNull()
  }
})

test('R15 F5: backup composes coherent durable fields and refuses non-plan/environment drift', () => {
  const { storage, project, template, setBase } = seedAcceptanceStorage()
  const screens = [{ id: 'landing', name: 'Landing', kind: 'home' }]
  setBase('screens', [{ kind: 'home', name: 'Landing', id: 'landing' }])
  setBase('notes', [{ id: '1', text: 'Durable note', time: '12:00' }])
  const compose = () => composeCoherentBackup(storage, project, template, [
    ['screens', screens, []], ['branch', 'main', 'main'], ['plan-stage-review', [], []],
  ], { [projectKey('preflight', project)]: {} })
  expect(compose().state).toMatchObject({
    [projectKey('screens', project)]: screens,
    [projectKey('notes', project)]: [{ id: '1', text: 'Durable note', time: '12:00' }],
    [projectKey('preflight', project)]: {},
    'tech-stack': approvedIntentInput.stack,
  })
  setBase('branch', 'another-tab')
  expect(compose).toThrow(/Workspace changed.*Reload before exporting/)
})

test('R15 F5: backup refuses an unreadable persisted field even if not rendered', () => {
  const { storage, project, template } = seedAcceptanceStorage()
  storage.setItem(`${STORAGE_PREFIX}${projectKey('notes', project)}`, '{broken')
  expect(() => composeCoherentBackup(storage, project, template, [], {})).toThrow(/Reload before exporting/)
})

test.each(['stack', 'design', 'board'] as const)('Astra A4: task/check attestation guard refuses persisted %s drift without a result', (field) => {
  const { storage, project, template, identity, set, setBase } = seedAcceptanceStorage()
  expect(readAttestationBinding(identity, null, storage)).toMatchObject({ ctxId: identity.renderedSpec.ctxId, resultKey: null })
  const next = { ...approvedIntentInput }
  if (field === 'stack') {
    next.stack = ['Another framework']
    set('tech-stack', next.stack)
  } else if (field === 'design') {
    next.settings = { ...next.settings, headline: 'Another design' }
    setBase('design', next.settings)
  } else {
    next.boardTasks = generatePlanTasks(next.plan, [], project, template)
    setBase('task-board', next.boardTasks)
  }
  expect(readAttestationBinding(identity, null, storage)).toBeNull()
  const latest = specIdentityOf(next)
  expect(readAttestationBinding({ ...identity, renderedSpec: latest }, null, storage)).toMatchObject({ ctxId: latest.ctxId, resultKey: null })
})

test.each(['task-toggle', 'required-check'] as const)('Astra B5: %s uses effective result after same-spec supersession', (action) => {
  const { storage, identity, setBase } = seedAcceptanceStorage()
  const a = buildHandoff(approvedIntentInput)
  const b = buildHandoff({ ...approvedIntentInput, runId: 'run-00000000-0000-4000-8000-000000000031' })
  const resultA = { ...resultForHandoff(a), importedAt: a.exportedAt }
  const oldKey = resultAttestationKey(resultA)
  setBase('imported-result', resultA)
  setBase('handoff-run', { ...exportedRunRecordOf(a), exportGeneration: 1 })
  const apply = (key: string | null) => {
    const binding = readAttestationBinding(identity, key, storage)
    if (!binding) return null
    return action === 'task-toggle'
      ? mergeTaskSourceToggle(null, binding.ctxId, binding.resultKey, 0, true, 1, binding.agentDone)
      : mergeManualCheckAttestation(null, binding.ctxId, binding.resultKey, 'build', true)
  }
  expect(apply(oldKey)).toMatchObject({ ctxId: a.ctxId, resultKey: oldKey })
  setBase('handoff-run', { ...exportedRunRecordOf(b), exportGeneration: 2 })
  expect(apply(oldKey)).toBeNull()
  expect(apply(null)).toEqual(action === 'task-toggle'
    ? { ctxId: b.ctxId, resultKey: null, sources: ['manual'] }
    : { ctxId: b.ctxId, resultKey: null, checks: { build: true } })
  storage.setItem(`${STORAGE_PREFIX}${projectKey('handoff-run', identity.project)}`, '{broken')
  expect(apply(null)).toBeNull()
})

test.each([false, true])('Astra A5: acceptance commits persisted review markers with evidence, marker failure=%s', (fail) => {
  const { storage, project, renderedSpec, setBase } = seedAcceptanceStorage()
  const tasks = projectKey('tasks', project)
  const review = projectKey('plan-stage-review', project)
  const result = projectKey('imported-result', project)
  const handoff = buildHandoff(approvedIntentInput)
  const applied = applyResultImport({
    text: JSON.stringify(resultForHandoff(handoff)), projectName: project,
    expectedCtxId: renderedSpec.ctxId, expectedSpecDigest: renderedSpec.specDigest,
    exportedRun: exportedRunRecordOf(handoff), boardTaskIds: [], implementation: [false],
  })
  if (!applied.ok) throw new Error(applied.errors.join(' '))
  try {
    setBase('plan-stage-review', [2, 3, 4, 5])
    expect(readSharedEvidence(review, [], storage)?.value).toEqual([2, 3, 4, 5]) // tab A's session
    setBase('plan-stage-review', [3, 4, 5]) // tab B approved Design
    const persisted = readPersistedValue<number[]>(review, [], storage)!
    const initialSources = { ctxId: '', resultKey: null, sources: [null] }
    const before = new Map(storage.values)
    if (fail) storage.failAt = `${STORAGE_PREFIX}${review}`
    expect(commitAcceptedResult({
      project, applied: applied.value, initialTasks: [false], initialSources,
      persisted: { tasks: [false], sources: initialSources, stale: persisted.value },
    }, storage)).toBe(!fail)
    if (fail) {
      expect(storage.values).toEqual(before)
      expect(readSharedEvidence(review, [], storage)?.value).toEqual([3, 4, 5])
      expect(readSharedEvidence(tasks, [false], storage)?.value).toEqual([false])
    } else {
      expect(readSharedEvidence(review, [], storage)?.value).toEqual([5])
      expect(readSharedEvidence(tasks, [false], storage)?.value).toEqual([true])
      expect(readSharedEvidence(result, null, storage)?.value).toEqual(applied.value.result)
    }
  } finally { clearStoredSessionState() }
})

test.each([false, true])('Astra A6: private backup refuses unsaved child environment edits until saved, initially absent=%s', (absent) => {
  const { storage, project, template, set } = seedAcceptanceStorage()
  const key = 'environment-vars'
  const old = [{ key: 'SITE', value: 'old' }]
  const next = [{ key: 'SITE', value: 'new' }]
  if (!absent) set(key, old)
  const setter = createStoredSetter(key, { current: old }, () => {}, () => storage)
  const compose = () => composeCoherentBackup(storage, project, template, [], {}, 'private-backup')
  try {
    storage.failAt = `${STORAGE_PREFIX}${key}`
    expect(setter(next)).toBe(false)
    expect(getStoredSessionState()[key]).toEqual(next)
    expect(() => compose()).toThrow(/unsaved edits.*Free browser storage space.*retry saving/)
    storage.failAt = null
    expect(setter(next)).toBe(true)
    expect(compose().state[key]).toEqual(next)
  } finally { clearStoredSessionState() }
})

test('S1 stale toggle rejects changed result identity and merge preserves matching provenance', () => {
  const persisted = { ctxId: 'ctx-B', resultKey: 'result-B', sources: ['agent', 'manual'] as const }
  expect(mergeTaskSourceToggle(persisted as any, 'ctx-B', 'result-B', 0, true, 2, new Set(['impl-0']))).toEqual({ ctxId: 'ctx-B', resultKey: 'result-B', sources: ['manual', 'manual'] })
  expect(mergeTaskSourceToggle(persisted as any, 'ctx-A', 'result-A', 0, true, 2)).toEqual({ ctxId: 'ctx-A', resultKey: 'result-A', sources: ['manual', null] })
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

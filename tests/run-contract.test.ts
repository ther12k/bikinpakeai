import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  activeExportedRun,
  buildHandoff,
  buildHandoffForExport,
  exportedRunRecordOf,
  specIdentityOf,
  validateHandoff,
  validateResult,
  type HandoffInput,
  type HandoffV3,
} from '../src/handoff-contract'
import {
  canonicalJson,
  digestOf,
  exportGenerationPosition,
  generateRunId,
  hasHandoffWriteHold,
  isRunId,
  nextExportGeneration,
  recordExportedRun,
  sha256Hex,
  type ExportedRunHistory,
} from '../src/run-contract'
import {
  applyResultImport,
  applyResultImportAfterRead,
  buildTestsDone,
  currentResult,
  isResultExpired,
  realTestsPassed,
  resultExpiry,
  runBindingLabel,
  type ImportedResult,
  type ResultImportContext,
} from '../src/result-import'
import {
  createPin,
  evidenceLabel,
  expectedBindingFromPin,
  expectedBindingFromRecord,
  matchResultToRepo,
  pinIsCurrent,
  resultId,
  type RepoState,
} from '../src/bridge-evidence'
import { deployReadiness } from '../src/stage-readiness'
import { copyAgentPrompt, ExportOrderGuard } from '../src/clipboard'
import {
  isValidStoredEntry,
  parseProjectSnapshot,
} from '../src/project-snapshot'
import { projectKey } from '../src/storage-keys'

const RUN_ID = 'run-11111111-2222-4333-8444-555555555555'
const OTHER_RUN_ID = 'run-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const BASE = 'b'.repeat(40)
const HEAD = 'a'.repeat(40)

const input: HandoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic',
  agent: 'Pi',
  branch: 'main',
  stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'], requirements: [], flows: [], scope: [] },
  boardTasks: [
    {
      id: 'task-1', number: 1, title: 'Build booking flow',
      description: 'Service, schedule, details, confirm.', status: 'todo',
      priority: 'High', area: 'Development', assignee: 'agent',
      checklist: [{ id: 'a', text: 'Booking form validates input', done: false }],
    },
  ],
  implementationTasks: [
    { name: 'Set up project and dependencies', done: true },
    { name: 'Build the public clinic screens', done: false },
  ],
  screens: [{ id: 'home', name: 'Landing / Home', kind: 'home' }],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' },
  exportedAt: new Date('2026-12-15T00:00:00.000Z'),
  runId: RUN_ID,
  baseCommit: BASE,
}

const resultFor = (handoff: HandoffV3, over: Record<string, unknown> = {}) => ({
  kind: 'bikinpakeai-result',
  schemaVersion: 3,
  ctxId: handoff.ctxId,
  run: {
    runId: handoff.run.runId,
    specDigest: handoff.run.specDigest,
    handoffDigest: handoff.run.handoffDigest,
    baseCommit: handoff.run.baseCommit,
    headCommit: HEAD,
  },
  project: { name: 'Klinik Gigi' },
  agent: { name: 'Pi' },
  status: 'completed',
  summary: 'Done.',
  tasks: [{ id: 'task-1', status: 'done' }, { id: 'impl-02', status: 'done' }],
  changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
  commit: { sha: HEAD, branch: 'main' },
  verification: [
    { command: 'bun run build', status: 'passed' },
    { command: 'bunx tsc --noEmit', status: 'passed' },
    { command: 'bun test', status: 'passed' },
    { command: 'bun run e2e', status: 'passed' },
  ],
  artifacts: [],
  notes: [],
  ...over,
})

const observedDiffFor = (r: { changedFiles: { path: string }[] }) => ({
  files: r.changedFiles.map((f) => ({
    path: f.path, additions: 1, deletions: 0, binary: false,
  })),
  totalFiles: r.changedFiles.length,
  additions: r.changedFiles.length,
  deletions: 0,
  truncated: false,
})

describe('run-contract primitives', () => {
  test('sha256 matches FIPS test vectors (incl. multi-block)', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(sha256Hex('The quick brown fox jumps over the lazy dog')).toBe(
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
    )
    expect(sha256Hex('a'.repeat(1_000_000))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
    )
  })

  test('canonical JSON sorts keys recursively; digest is order-free', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, undefined], c: 2 } })).toBe(
      '{"a":{"c":2,"d":[1,null]},"b":1}',
    )
    expect(digestOf({ a: 1, b: { c: 2, d: 3 } })).toBe(
      digestOf({ b: { d: 3, c: 2 }, a: 1 }),
    )
    expect(digestOf({ a: 1 })).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  test('generateRunId mints unique run-<uuid> ids', () => {
    const a = generateRunId()
    const b = generateRunId()
    expect(isRunId(a)).toBe(true)
    expect(a).not.toBe(b)
  })
})

describe('handoff v3 run binding', () => {
  test('buildHandoff binds run/project/repo/base and validates', () => {
    const handoff = buildHandoff({ ...input, repositoryId: 'repo-1' })
    expect(handoff.schemaVersion).toBe(3)
    expect(handoff.run).toMatchObject({
      runId: RUN_ID,
      projectId: 'klinik-gigi',
      repositoryId: 'repo-1',
      baseCommit: BASE,
      createdAt: '2026-12-15T00:00:00.000Z',
    })
    expect(handoff.run.specDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(handoff.run.handoffDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(handoff.result.filename).toBe('bikinpakeai-result.v3.json')
    expect(handoff.instructions.join(' ')).toContain('bikinpakeai-result.v3.json')
    expect(handoff.instructions.join(' ')).toContain(RUN_ID)
    expect(validateHandoff(handoff).ok).toBe(true)
    // Defaults are explicit nulls, not omitted fields.
    const bare = buildHandoff({ ...input, baseCommit: undefined })
    expect(bare.run.repositoryId).toBeNull()
    expect(bare.run.baseCommit).toBeNull()
  })

  test('runId is unique per export; ctx/specDigest track the spec only', () => {
    const a = buildHandoff({ ...input, runId: undefined })
    const b = buildHandoff({ ...input, runId: undefined, agent: 'Codex' })
    expect(a.run.runId).not.toBe(b.run.runId)
    expect(a.ctxId).toBe(b.ctxId) // ctx semantics unchanged from v1
    expect(a.run.specDigest).toBe(b.run.specDigest)
    expect(a.run.handoffDigest).not.toBe(b.run.handoffDigest)
    const changed = buildHandoff({
      ...input,
      plan: { ...input.plan, overview: 'Different scope.', criteria: [] },
    })
    expect(changed.ctxId).not.toBe(a.ctxId)
    expect(changed.run.specDigest).not.toBe(a.run.specDigest)
  })

  test('tampered handoff content fails digest recomputation', () => {
    const handoff = buildHandoff(input)
    const planTamper = structuredClone(handoff)
    planTamper.plan.overview = 'Sneaky different plan.'
    const planResult = validateHandoff(planTamper)
    expect(planResult.ok).toBe(false)
    if (!planResult.ok) {
      expect(planResult.errors.join(' ')).toContain('specDigest')
      expect(planResult.errors.join(' ')).toContain('handoffDigest')
    }
    const instructionTamper = structuredClone(handoff)
    instructionTamper.instructions[0] = 'Do something else entirely.'
    const instructionResult = validateHandoff(instructionTamper)
    expect(instructionResult.ok).toBe(false)
    if (!instructionResult.ok) {
      expect(instructionResult.errors.join(' ')).toContain('handoffDigest')
      expect(instructionResult.errors.join(' ')).not.toContain('specDigest')
    }
    const baseTamper = structuredClone(handoff)
    baseTamper.run.baseCommit = null
    expect(validateHandoff(baseTamper).ok).toBe(false)
    // exportedAt is excluded from the digest: re-stamping stays valid.
    const restamped = structuredClone(handoff)
    restamped.exportedAt = '2027-01-01T00:00:00.000Z'
    expect(validateHandoff(restamped).ok).toBe(true)
  })

  test('v3 handoff structural run errors; v2 rejected clearly', () => {
    const handoff = buildHandoff(input)
    const noRun = structuredClone(handoff) as Record<string, unknown>
    delete noRun.run
    expect(validateHandoff(noRun).ok).toBe(false)
    const wrongProject = structuredClone(handoff)
    wrongProject.run.projectId = 'other-project'
    const wrong = validateHandoff(wrongProject)
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.errors.join(' ')).toContain('run.projectId')
    const v2 = validateHandoff({ ...handoff, schemaVersion: 2 })
    expect(v2.ok).toBe(false)
    if (!v2.ok)
      expect(v2.errors.join(' ')).toContain('not a handoff/result contract')
  })
})

describe('result v3 validation', () => {
  const handoff = buildHandoff(input)

  test('valid v3 result; uncommitted head/commit both null', () => {
    expect(validateResult(resultFor(handoff)).ok).toBe(true)
    const uncommitted = resultFor(handoff, {
      commit: null,
      run: { ...resultFor(handoff).run, headCommit: null, baseCommit: null },
    })
    expect(validateResult(uncommitted).ok).toBe(true)
  })

  test('cross-field head/commit mismatches reject', () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { run: { ...resultFor(handoff).run, headCommit: null } },
        'headCommit is null but commit is present',
      ],
      [{ commit: null }, 'headCommit is set but commit is null'],
      [
        { run: { ...resultFor(handoff).run, headCommit: 'c'.repeat(40) } },
        'must equal commit.sha',
      ],
    ]
    for (const [over, fragment] of cases) {
      const result = validateResult(resultFor(handoff, over))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.errors.join(' ')).toContain(fragment)
    }
  })

  test('run field shape: ids, digests, explicit base/head', () => {
    const run = resultFor(handoff).run as Record<string, unknown>
    const cases: [Record<string, unknown>, string][] = [
      [{ ...run, runId: 'run-nope' }, 'run.runId'],
      [{ ...run, specDigest: 'sha256:xyz' }, 'run.specDigest'],
      [{ ...run, handoffDigest: 'deadbeef' }, 'run.handoffDigest'],
      [{ ...run, baseCommit: 'not-a-sha!' }, 'run.baseCommit'],
      [{ ...run, headCommit: 'xyz' }, 'run.headCommit'],
    ]
    for (const [badRun, fragment] of cases) {
      const result = validateResult(resultFor(handoff, { run: badRun }))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.errors.join(' ')).toContain(fragment)
    }
    const missingBase = { ...run }
    delete missingBase.baseCommit
    const missing = validateResult(resultFor(handoff, { run: missingBase }))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.errors.join(' ')).toContain('run.baseCommit')
    const noRun = resultFor(handoff) as Record<string, unknown>
    delete noRun.run
    expect(validateResult(noRun).ok).toBe(false)
  })

  test('v2 result rejected clearly; v1 with a run binding rejected', () => {
    const v2 = validateResult(resultFor(handoff, { schemaVersion: 2 }))
    expect(v2.ok).toBe(false)
    if (!v2.ok)
      expect(v2.errors.join(' ')).toContain('not a handoff/result contract')
    const legacy = JSON.parse(
      readFileSync(
        new URL('../examples/bikinpakeai-result.v1.json', import.meta.url),
        'utf8',
      ),
    )
    expect(validateResult(legacy).ok).toBe(true)
    const upgraded = validateResult({ ...legacy, run: resultFor(handoff).run })
    expect(upgraded.ok).toBe(false)
    if (!upgraded.ok) expect(upgraded.errors.join(' ')).toContain('legacy v1')
  })
})

describe('import run binding', () => {
  const handoff = buildHandoff(input)
  const base = {
    text: JSON.stringify(resultFor(handoff)),
    expectedCtxId: handoff.ctxId,
    expectedSpecDigest: handoff.run.specDigest,
    expectedRunId: handoff.run.runId,
    expectedHandoffDigest: handoff.run.handoffDigest,
    projectName: 'Klinik Gigi',
    boardTaskIds: ['task-1'],
    implementation: [true, false],
  }

  test('matching v3 result imports as run-v3 provenance', () => {
    const applied = applyResultImport(base)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.provenance).toBe('run-v3')
    expect(runBindingLabel(applied.value.result)).toBe(
      'Run run-11111111 · v3 bound',
    )
  })

  test('specDigest mismatch blocks import', () => {
    const applied = applyResultImport({
      ...base,
      expectedSpecDigest: digestOf({ other: 'spec' }),
    })
    expect(applied.ok).toBe(false)
    if (!applied.ok)
      expect(applied.errors.join(' ')).toContain('specDigest mismatch')
  })

  test('runId / handoffDigest mismatch blocks when the export is known', () => {
    const wrongRun = applyResultImport({ ...base, expectedRunId: OTHER_RUN_ID })
    expect(wrongRun.ok).toBe(false)
    if (!wrongRun.ok)
      expect(wrongRun.errors.join(' ')).toContain('runId mismatch')
    const wrongHandoff = applyResultImport({
      ...base,
      expectedHandoffDigest: digestOf({ other: 'handoff' }),
    })
    expect(wrongHandoff.ok).toBe(false)
    if (!wrongHandoff.ok)
      expect(wrongHandoff.errors.join(' ')).toContain('handoffDigest mismatch')
    // Without a known export, spec binding alone still imports.
    const { expectedRunId: _r, expectedHandoffDigest: _h, ...specOnly } = base
    expect(applyResultImport(specOnly).ok).toBe(true)
  })

  test('legacy v1 stays readable but cannot answer the intent-bound spec', () => {
    const legacyText = readFileSync(
      new URL('../examples/bikinpakeai-result.v1.json', import.meta.url),
      'utf8',
    )
    const historical = {
      text: legacyText,
      expectedCtxId: 'ctx-09511932',
      projectName: 'Klinik Gigi',
      boardTaskIds: ['task-1', 'task-2'],
      implementation: [true, false, false],
    }
    expect(applyResultImport({ ...historical, expectedSpecDigest: handoff.run.specDigest })).toMatchObject({
      ok: false, errors: [expect.stringContaining('does not bind approved intent')],
    })
    const applied = applyResultImport(historical)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value.provenance).toBe('legacy-v1')
    expect(applied.value.result.schemaVersion).toBe(1)
    expect(runBindingLabel(applied.value.result)).toBe(
      'Legacy v1 — no run binding',
    )
  })

  test('copy records the exported run only on clipboard success', async () => {
    const exported: unknown[] = []
    const run = {
      ctxId: handoff.ctxId,
      runId: handoff.run.runId,
      specDigest: handoff.run.specDigest,
      handoffDigest: handoff.run.handoffDigest,
      baseCommit: handoff.run.baseCommit,
    }
    const ok = await copyAgentPrompt({
      text: '# Handoff',
      ctxId: handoff.ctxId,
      run,
      onExportHandoff: (_ctxId, recorded) => exported.push(recorded),
      clipboard: { writeText: async () => {} },
    })
    expect(ok).toBe(true)
    expect(exported).toEqual([run])
    const denied = await copyAgentPrompt({
      text: '# Handoff',
      ctxId: handoff.ctxId,
      run,
      onExportHandoff: (_ctxId, recorded) => exported.push(recorded),
      clipboard: {
        writeText: async () => {
          throw new Error('denied')
        },
      },
    })
    expect(denied).toBe(false)
    expect(exported).toEqual([run])
  })
})

describe('bridge evidence v3', () => {
  const handoff = buildHandoff(input)
  const imported = (over: Record<string, unknown> = {}): ImportedResult =>
    ({
      ...resultFor(handoff),
      importedAt: '2026-12-15T01:00:00.000Z',
      ...over,
    }) as ImportedResult
  const repo = (over: Partial<RepoState> = {}): RepoState => ({
    repoName: 'demo',
    repoId: 'repo-1',
    branch: 'main',
    head: HEAD,
    dirty: false,
    changedFiles: [],
    observedAt: '2026-12-15T01:00:00.000Z',
    ...over,
  })

  test('v3 clean tree at headCommit matches; pin binds the run', () => {
    expect(matchResultToRepo(imported(), repo()).matched).toBe(true)
    const pin = createPin('Klinik Gigi', imported(), repo())
    expect(pin).toMatchObject({
      provenance: 'run-v3',
      runId: RUN_ID,
      baseCommit: BASE,
      headCommit: HEAD,
      specDigest: handoff.run.specDigest,
      handoffDigest: handoff.run.handoffDigest,
    })
  })

  test('head mismatch and missing digests block the match', () => {
    const moved = matchResultToRepo(imported(), repo({ head: 'c'.repeat(40) }))
    expect(moved.matched).toBe(false)
    expect(moved.reasons.join(' ')).toContain('headCommit')
    const noDigest = imported()
    if (noDigest.schemaVersion === 3)
      delete (noDigest.run as Record<string, unknown>).specDigest
    const blocked = matchResultToRepo(noDigest, repo())
    expect(blocked.matched).toBe(false)
    expect(blocked.reasons.join(' ')).toContain('digests')
  })

  test('base == head with claimed changes on a clean tree is contradictory', () => {
    const sameBase = imported({
      run: { ...resultFor(handoff).run, baseCommit: HEAD },
    })
    const blocked = matchResultToRepo(sameBase, repo())
    expect(blocked.matched).toBe(false)
    expect(blocked.reasons.join(' ')).toContain('contradictory')
    // No claimed changes: base == head is an honest no-op run.
    const noop = imported({
      run: { ...resultFor(handoff).run, baseCommit: HEAD },
      changedFiles: [],
    })
    expect(matchResultToRepo(noop, repo()).matched).toBe(true)
    // Explicit null base (new repo) still matches at head.
    const newRepo = imported({
      run: { ...resultFor(handoff).run, baseCommit: null },
    })
    expect(matchResultToRepo(newRepo, repo()).matched).toBe(true)
    expect(createPin('Klinik Gigi', newRepo, repo()).baseCommit).toBeNull()
  })

  test('resultId binds runId; legacy pin carries legacy provenance only', () => {
    const otherRun = imported({
      run: { ...resultFor(handoff).run, runId: OTHER_RUN_ID },
    })
    expect(resultId(otherRun)).not.toBe(resultId(imported()))
    const legacy = {
      kind: 'bikinpakeai-result', schemaVersion: 1, ctxId: handoff.ctxId,
      project: { name: 'Klinik Gigi' }, agent: { name: 'Pi' },
      status: 'completed', summary: 'done', tasks: [],
      changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
      commit: { sha: HEAD, branch: 'main' },
      verification: [], artifacts: [], notes: [],
      importedAt: '2026-12-15T01:00:00.000Z',
    } as ImportedResult
    expect(matchResultToRepo(legacy, repo()).matched).toBe(true)
    const pin = createPin('Klinik Gigi', legacy, repo())
    expect(pin.provenance).toBe('legacy-v1')
    expect(pin.runId).toBeUndefined()
    expect(pin.specDigest).toBeUndefined()
  })
})

describe('snapshot handoff-run + pin binding', () => {
  const handoff = buildHandoff(input)
  const completeState = (name: string): Record<string, unknown> => ({
    [`schema-version-${name}`]: 1,
    [`stage-v2-${name}`]: 0,
    [`approved-v2-${name}`]: [],
    [`product-plan-${name}`]: { overview: '', requirements: [], flows: [], scope: [], criteria: [] },
    [`task-board-${name}`]: [],
    [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [],
    [`screens-${name}`]: [],
    [`screen-${name}`]: '',
    [`design-${name}`]: { accent: '#7250d5', typography: 'Modern', headline: '' },
    [`branches-${name}`]: ['main'],
    [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {},
    [`notes-${name}`]: [],
    [`tasks-${name}`]: [],
    [`tests-${name}`]: [],
    [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production',
    [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  })
  const snapshotText = (state: Record<string, unknown>) =>
    JSON.stringify({
      app: 'bikinpakeai', schemaVersion: 1,
      exportedAt: '2026-12-15T00:00:00.000Z',
      project: { name: 'X', template: 'blank' },
      state,
    })
  const runRecord = {
    ctxId: handoff.ctxId,
    runId: handoff.run.runId,
    specDigest: handoff.run.specDigest,
    handoffDigest: handoff.run.handoffDigest,
    baseCommit: handoff.run.baseCommit,
  }

  test('old snapshot without handoff-run stays readable', () => {
    expect(() =>
      parseProjectSnapshot(snapshotText(completeState('X'))),
    ).not.toThrow()
  })

  test('valid handoff-run round-trips; malformed rejected', () => {
    const prior = exportedRunRecordOf(buildHandoff({ ...input, branch: 'previous', runId: OTHER_RUN_ID }))
    const history = { ...runRecord, priorSpecs: [prior] }
    const parsed = parseProjectSnapshot(
      snapshotText({ ...completeState('X'), 'handoff-run-X': history }),
    )
    expect(parsed.state[projectKey('handoff-run', 'X')]).toEqual(history)
    expect(isValidStoredEntry('handoff-run', runRecord)).toBe(true)
    expect(isValidStoredEntry('handoff-run', null)).toBe(true)
    for (const bad of [
      { ...runRecord, runId: 'run-nope' },
      { ...runRecord, specDigest: 'sha256:xyz' },
      { ...runRecord, baseCommit: 'not-a-sha!' },
      { ...history, priorSpecs: 'not-an-array' },
      { ...history, priorSpecs: [{ ...prior, handoffDigest: '' }] },
      { ...history, priorSpecs: [runRecord] },
      { ...history, priorSpecs: [prior, prior] },
      { ...history, priorSpecs: [{ ...prior, priorSpecs: [] }] },
      { ctxId: handoff.ctxId },
      'run-11111111',
    ]) {
      expect(isValidStoredEntry('handoff-run', bad)).toBe(false)
      expect(() =>
        parseProjectSnapshot(
          snapshotText({ ...completeState('X'), 'handoff-run-X': bad }),
        ),
      ).toThrow(/handoff-run/)
    }
  })

  test('pin run-binding fields optional but validated when present', () => {
    const pin = {
      project: 'X', ctxId: handoff.ctxId, resultId: 'run-0123abcd',
      repoId: 'repo-1', branch: 'main', head: HEAD,
      changedPaths: [], observedAt: '2026-12-15T01:00:00.000Z',
    }
    // Pre-PR#16 pin shape: readable.
    expect(isValidStoredEntry('evidence-pin', pin)).toBe(true)
    expect(
      isValidStoredEntry('evidence-pin', {
        ...pin,
        provenance: 'run-v3',
        runId: RUN_ID,
        baseCommit: BASE,
        headCommit: HEAD,
        specDigest: handoff.run.specDigest,
        handoffDigest: handoff.run.handoffDigest,
      }),
    ).toBe(true)
    expect(
      isValidStoredEntry('evidence-pin', { ...pin, provenance: 'v9' }),
    ).toBe(false)
    expect(
      isValidStoredEntry('evidence-pin', { ...pin, runId: 'run-nope' }),
    ).toBe(false)
    expect(
      isValidStoredEntry('evidence-pin', { ...pin, specDigest: 'nope' }),
    ).toBe(false)
  })
})

describe('active run currency (Dot PR #16 P1/P2/P3)', () => {
  const handoffA = buildHandoff({ ...input, repositoryId: 'repo-1' })
  const handoffB = buildHandoff({
    ...input,
    runId: OTHER_RUN_ID,
    repositoryId: 'repo-1',
  })
  const recordA = exportedRunRecordOf(handoffA)
  const recordB = exportedRunRecordOf(handoffB)
  const repo: RepoState = {
    repoName: 'demo',
    repoId: 'repo-1',
    branch: 'main',
    head: HEAD,
    dirty: false,
    changedFiles: [],
    observedAt: '2026-12-15T01:00:00.000Z',
  }
  const importFor = (handoff: HandoffV3) =>
    applyResultImport({
      text: JSON.stringify(resultFor(handoff)),
      expectedCtxId: handoff.ctxId,
      expectedSpecDigest: handoff.run.specDigest,
      expectedRunId: handoff.run.runId,
      expectedHandoffDigest: handoff.run.handoffDigest,
      expectedBaseCommit: handoff.run.baseCommit,
      projectName: 'Klinik Gigi',
      boardTaskIds: ['task-1'],
      implementation: [true, true],
    })
  // Mirrors the App derivation: build/tests/deploy all consume the
  // result through the active-run expiry check, never the raw result.
  const readiness = (
    result: ImportedResult,
    activeRun: typeof recordA | null,
    pin: ReturnType<typeof createPin> | null,
  ) => {
    const expired = isResultExpired(result, handoffA.ctxId, activeRun)
    const buildDone = !expired
    const testsDone = realTestsPassed(result, handoffA.ctxId, activeRun)
    const label = evidenceLabel({
      result,
      repo,
      pin,
      currentCtxId: handoffA.ctxId,
      activeRun,
    })
    return {
      expired,
      buildDone,
      testsDone,
      label,
      deploy: deployReadiness({
        designApproved: true,
        buildDone,
        testsDone,
        checks: [true, true, true, true, true],
        evidence: { repoMatchRequired: true, label: label.label },
      }),
    }
  }

  test('A passed -> export B same spec -> readiness held until B accepted', () => {
    expect(handoffB.ctxId).toBe(handoffA.ctxId) // same spec, new run
    expect(recordA.repositoryId).toBe('repo-1')
    const appliedA = importFor(handoffA)
    expect(appliedA.ok).toBe(true)
    if (!appliedA.ok) return
    const resultA = appliedA.value.result
    const pinA = createPin(
      'Klinik Gigi', resultA, repo, expectedBindingFromRecord(recordA),
      observedDiffFor(resultA),
    )
    expect(pinA.binding).toBe('full')
    expect(pinA.repositoryId).toBe('repo-1')

    const before = readiness(resultA, recordA, pinA)
    expect(before).toMatchObject({ expired: false, buildDone: true, testsDone: true })
    expect(before.label).toMatchObject({ label: 'Repo matched', binding: 'full' })
    expect(before.deploy.ready).toBe(true)
    expect(currentResult(resultA, handoffA.ctxId, recordA)).toBe(resultA)

    // Exporting B updates the active run; A becomes history at use time.
    const activeB = activeExportedRun(recordB, handoffA.ctxId)
    expect(activeB).toBe(recordB)
    expect(resultExpiry(resultA, handoffA.ctxId, activeB)).toBe('superseded-run')
    expect(currentResult(resultA, handoffA.ctxId, activeB)).toBeNull()
    expect(runBindingLabel(resultA, activeB)).toContain('superseded')
    const held = readiness(resultA, activeB, pinA)
    expect(held).toMatchObject({ expired: true, buildDone: false, testsDone: false })
    expect(held.label).toMatchObject({ label: 'Agent reported', stale: true })
    expect(held.deploy.ready).toBe(false)
    expect(pinIsCurrent(pinA, repo, recordB)).toBe(false)
    const rematch = matchResultToRepo(
      resultA, repo, expectedBindingFromRecord(recordB),
    )
    expect(rematch.matched).toBe(false)
    expect(rematch.reasons.join(' ')).toContain('different run')

    // Accepting B's result restores readiness under the new run/pin.
    const appliedB = importFor(handoffB)
    expect(appliedB.ok).toBe(true)
    if (!appliedB.ok) return
    const pinB = createPin(
      'Klinik Gigi', appliedB.value.result, repo,
      expectedBindingFromRecord(recordB),
      observedDiffFor(appliedB.value.result),
    )
    const after = readiness(appliedB.value.result, activeB, pinB)
    expect(after).toMatchObject({ expired: false, buildDone: true, testsDone: true })
    expect(after.label.label).toBe('Repo matched')
    expect(after.deploy.ready).toBe(true)
  })

  test('legacy v1 readable, but cannot satisfy an active v3 run', () => {
    const legacy = {
      kind: 'bikinpakeai-result', schemaVersion: 1, ctxId: handoffA.ctxId,
      project: { name: 'Klinik Gigi' }, agent: { name: 'Pi' },
      status: 'completed', summary: 'done', tasks: [],
      changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
      commit: { sha: HEAD, branch: 'main' },
      verification: [
    { command: 'bun run build', status: 'passed' },
    { command: 'bunx tsc --noEmit', status: 'passed' },
    { command: 'bun test', status: 'passed' },
    { command: 'bun run e2e', status: 'passed' },
  ],
      artifacts: [], notes: [],
      importedAt: '2026-12-15T01:00:00.000Z',
    } as ImportedResult
    // No active run: legacy remains current under the old rules.
    expect(realTestsPassed(legacy, handoffA.ctxId, null)).toBe(true)
    expect(matchResultToRepo(legacy, repo).matched).toBe(true)
    expect(matchResultToRepo(legacy, repo).binding).toBe('partial')
    // Active v3 run: held everywhere, pin included.
    expect(resultExpiry(legacy, handoffA.ctxId, recordB)).toBe(
      'legacy-no-run-binding',
    )
    expect(realTestsPassed(legacy, handoffA.ctxId, recordB)).toBe(false)
    expect(currentResult(legacy, handoffA.ctxId, recordB)).toBeNull()
    const legacyPin = createPin('Klinik Gigi', legacy, repo)
    expect(
      evidenceLabel({
        result: legacy, repo, pin: legacyPin,
        currentCtxId: handoffA.ctxId, activeRun: recordB,
      }).label,
    ).toBe('Agent reported')
    expect(
      matchResultToRepo(legacy, repo, expectedBindingFromRecord(recordB))
        .matched,
    ).toBe(false)
  })

  test('record for another spec is not the active run', () => {
    const otherSpec = buildHandoff({
      ...input,
      plan: { ...input.plan, overview: 'Other scope.', criteria: [] },
    })
    expect(activeExportedRun(recordA, otherSpec.ctxId)).toBeNull()
    const applied = importFor(handoffA)
    if (!applied.ok) throw new Error('import A failed')
    // Spec expiry still applies via ctx, not via the stale record.
    expect(resultExpiry(applied.value.result, otherSpec.ctxId, recordA)).toBe(
      'spec-changed',
    )
  })

  test('import enforces recorded baseCommit, including explicit null', () => {
    const base = {
      text: JSON.stringify(resultFor(handoffA)),
      expectedCtxId: handoffA.ctxId,
      expectedSpecDigest: handoffA.run.specDigest,
      expectedRunId: handoffA.run.runId,
      expectedHandoffDigest: handoffA.run.handoffDigest,
      projectName: 'Klinik Gigi',
      boardTaskIds: ['task-1'],
      implementation: [true, false],
    }
    expect(applyResultImport({ ...base, expectedBaseCommit: BASE }).ok).toBe(true)
    const wrongSha = applyResultImport({
      ...base, expectedBaseCommit: 'c'.repeat(40),
    })
    expect(wrongSha.ok).toBe(false)
    if (!wrongSha.ok)
      expect(wrongSha.errors.join(' ')).toContain('baseCommit mismatch')
    // Exported null is a known value: a reported sha does not satisfy it.
    const nullBase = applyResultImport({ ...base, expectedBaseCommit: null })
    expect(nullBase.ok).toBe(false)
    if (!nullBase.ok)
      expect(nullBase.errors.join(' ')).toContain('baseCommit mismatch')
    // Unknown record (undefined): no base check is enforceable.
    expect(applyResultImport(base).ok).toBe(true)
    // Result echoing null satisfies an exported null, not an exported sha.
    const nullHandoff = buildHandoff({ ...input, baseCommit: null })
    const nullResult = {
      ...base,
      text: JSON.stringify(resultFor(nullHandoff)),
      expectedRunId: nullHandoff.run.runId,
      expectedHandoffDigest: nullHandoff.run.handoffDigest,
    }
    expect(
      applyResultImport({ ...nullResult, expectedBaseCommit: null }).ok,
    ).toBe(true)
    expect(
      applyResultImport({ ...nullResult, expectedBaseCommit: BASE }).ok,
    ).toBe(false)
  })

  test('repo match enforces recorded repository; unknown is partial, not full', () => {
    const applied = importFor(handoffA)
    if (!applied.ok) throw new Error('import A failed')
    const result = applied.value.result
    // Full binding now also requires the observed run diff to verify
    // the reported changed files (PR #17 S1b).
    const observedDiff = observedDiffFor(result)
    const full = matchResultToRepo(
      result, repo, expectedBindingFromRecord(recordA), observedDiff,
    )
    expect(full).toMatchObject({ matched: true, binding: 'full', bindingNotes: [] })
    const wrongRepo = matchResultToRepo(result, repo, {
      ...expectedBindingFromRecord(recordA),
      repositoryId: 'repo-2',
    })
    expect(wrongRepo.matched).toBe(false)
    expect(wrongRepo.reasons.join(' ')).toContain('not the repository recorded')
    const wrongBase = matchResultToRepo(result, repo, {
      ...expectedBindingFromRecord(recordA),
      baseCommit: null,
    })
    expect(wrongBase.matched).toBe(false)
    expect(wrongBase.reasons.join(' ')).toContain('base recorded at export')
    // Repository not observed at export: match earned on HEAD/tree,
    // labeled partial with the unenforceable part named.
    const unknownRepo = matchResultToRepo(result, repo, {
      ...expectedBindingFromRecord(recordA),
      repositoryId: null,
    })
    expect(unknownRepo).toMatchObject({ matched: true, binding: 'partial' })
    expect(unknownRepo.bindingNotes.join(' ')).toContain(
      'repository identity was not recorded',
    )
    // No export record at all: also partial, never full.
    const noRecord = matchResultToRepo(result, repo)
    expect(noRecord).toMatchObject({ matched: true, binding: 'partial' })
    expect(noRecord.bindingNotes.length).toBeGreaterThan(0)
    // A pin earned partially keeps the honest label after restore.
    const partialPin = createPin('Klinik Gigi', result, repo, {
      ...expectedBindingFromRecord(recordA),
      repositoryId: null,
    })
    expect(partialPin.binding).toBe('partial')
    expect(
      evidenceLabel({
        result, repo, pin: partialPin,
        currentCtxId: handoffA.ctxId, activeRun: null,
      }),
    ).toMatchObject({ label: 'Repo matched', binding: 'partial' })
    // Re-observing the pinned repo does not upgrade partial to full:
    // the pin's observed repo is continuity, not the export record.
    const reobserved = matchResultToRepo(
      result, repo, expectedBindingFromPin(partialPin),
    )
    expect(reobserved).toMatchObject({ matched: true, binding: 'partial' })
    // Switching repository does not restore the match either.
    expect(
      matchResultToRepo(
        result, { ...repo, repoId: 'repo-2' },
        expectedBindingFromPin(partialPin),
      ).matched,
    ).toBe(false)
    // A stored 'full' pin claim never overrides a record that says the
    // repository was unknown at export.
    const fullPin = createPin(
      'Klinik Gigi', result, repo, expectedBindingFromRecord(recordA),
      observedDiffFor(result),
    )
    expect(fullPin.binding).toBe('full')
    expect(
      evidenceLabel({
        result, repo, pin: fullPin, currentCtxId: handoffA.ctxId,
        activeRun: { ...recordA, repositoryId: null },
      }),
    ).toMatchObject({ label: 'Repo matched', binding: 'partial' })
  })

  test('specIdentityOf matches buildHandoff without minting a run', () => {
    const identity = specIdentityOf(input)
    expect(identity.ctxId).toBe(handoffA.ctxId)
    expect(identity.specDigest).toBe(handoffA.run.specDigest)
    expect(specIdentityOf({ ...input, agent: 'Codex' })).toEqual(identity)
    expect(
      specIdentityOf({
        ...input,
        plan: { ...input.plan, overview: 'Different.', criteria: [] },
      }).ctxId,
    ).not.toBe(identity.ctxId)
    // Bare export records explicit null repository, not a missing field.
    expect(exportedRunRecordOf(buildHandoff(input)).repositoryId).toBeNull()
  })

  test('delayed file read: run/spec/project change cancels before mutation', async () => {
    const context = (over: Partial<ResultImportContext> = {}): ResultImportContext => ({
      projectName: 'Klinik Gigi',
      ctxId: handoffA.ctxId,
      specDigest: handoffA.run.specDigest,
      exportedRun: recordA,
      ...over,
    })
    const runDelayed = async (current: ResultImportContext | null) => {
      let release!: (text: string) => void
      const reading = new Promise<string>((resolve) => { release = resolve })
      let applied = false
      const pending = applyResultImportAfterRead({
        readText: () => reading,
        snapshot: context(),
        currentContext: () => current,
        apply: (text) => {
          applied = true
          return applyResultImport({
            text,
            expectedCtxId: handoffA.ctxId,
            projectName: 'Klinik Gigi',
            boardTaskIds: ['task-1'],
            implementation: [true, false],
          })
        },
      })
      release(JSON.stringify(resultFor(handoffA)))
      return { outcome: await pending, applied }
    }
    // Unchanged context applies.
    const ok = await runDelayed(context())
    expect(ok.outcome.ok).toBe(true)
    expect(ok.applied).toBe(true)
    // Run B exported during the read: cancelled, apply never runs.
    const runChanged = await runDelayed(context({ exportedRun: recordB }))
    expect(runChanged.outcome.ok).toBe(false)
    expect(runChanged.applied).toBe(false)
    if (!runChanged.outcome.ok)
      expect(runChanged.outcome.errors.join(' ')).toContain(
        'changed while the result file was being read',
      )
    // Spec change and project switch (unmounted -> null) also cancel.
    for (const current of [
      context({ ctxId: 'ctx-00000000', specDigest: digestOf({ x: 1 }) }),
      context({ exportedRun: { ...recordA, ctxId: 'ctx-00000000' } }),
      context({ exportedRun: { ...recordA, specDigest: digestOf({ x: 1 }) } }),
      context({ projectName: 'Other' }),
      null,
    ]) {
      const cancelled = await runDelayed(current)
      expect(cancelled.outcome.ok).toBe(false)
      expect(cancelled.applied).toBe(false)
    }
  })

  test('stored record/pin repository + binding fields validated', () => {
    expect(isValidStoredEntry('handoff-run', recordA)).toBe(true)
    expect(
      isValidStoredEntry('handoff-run', { ...recordA, repositoryId: null }),
    ).toBe(true)
    // Pre-repositoryId record stays readable.
    const { repositoryId: _repo, ...legacyRecord } = recordA
    expect(isValidStoredEntry('handoff-run', legacyRecord)).toBe(true)
    expect(
      isValidStoredEntry('handoff-run', { ...recordA, repositoryId: 42 }),
    ).toBe(false)
    expect(
      isValidStoredEntry('handoff-run', { ...recordA, repositoryId: ' ' }),
    ).toBe(false)
    const pin = {
      project: 'X', ctxId: handoffA.ctxId, resultId: 'run-0123abcd',
      repoId: 'repo-1', branch: 'main', head: HEAD,
      changedPaths: [], observedAt: '2026-12-15T01:00:00.000Z',
      provenance: 'run-v3', runId: RUN_ID, baseCommit: BASE,
      headCommit: HEAD, specDigest: handoffA.run.specDigest,
      handoffDigest: handoffA.run.handoffDigest,
      repositoryId: 'repo-1', binding: 'full',
    }
    expect(isValidStoredEntry('evidence-pin', pin)).toBe(true)
    expect(
      isValidStoredEntry('evidence-pin', { ...pin, binding: 'complete' }),
    ).toBe(false)
    expect(
      isValidStoredEntry('evidence-pin', { ...pin, repositoryId: 42 }),
    ).toBe(false)
    // Pin v2: provenance/schemaVersion/pathVerification cross-checked;
    // a v2 'full' claim requires complete path verification.
    const pinV2 = {
      ...pin, pinVersion: 2, schemaVersion: 3,
      pathVerification: 'complete',
    }
    expect(isValidStoredEntry('evidence-pin', pinV2)).toBe(true)
    expect(isValidStoredEntry('evidence-pin', {
      ...pinV2, pathVerification: 'count-only',
    })).toBe(false) // full + count-only cannot be stored/imported
    expect(isValidStoredEntry('evidence-pin', {
      ...pinV2, binding: 'partial', pathVerification: 'count-only',
    })).toBe(true)
    expect(isValidStoredEntry('evidence-pin', {
      ...pinV2, schemaVersion: 1,
    })).toBe(false) // schema 1 cannot carry run-v3 provenance
    expect(isValidStoredEntry('evidence-pin', {
      ...pinV2, pathVerification: 'verified-ish',
    })).toBe(false)
  })
})

describe('PR #16 Dot 88 / Gemini 86 fix loop', () => {
  const { runId: _runId, exportedAt: _exportedAt, ...bareInput } = input
  const repo: RepoState = {
    repoName: 'demo', repoId: 'repo-1', branch: 'main', head: HEAD,
    dirty: false, changedFiles: [], observedAt: '2026-12-15T01:00:00.000Z',
  }

  test('manual ready (attested, not simulated), never imported -> first v3 export holds readiness until matching result', () => {
    // Pre-export manual mode: manual attestation passes; simulation never does.
    const manual = buildTestsDone({
      imported: null, currentCtxId: 'ctx-x', exportedRun: null,
      implementationComplete: true,
      manualCheckAttestations: {
        build: true, typecheck: true, unit: true, ui: true,
      },
    })
    expect(manual).toMatchObject({
      buildDone: true, testsDone: true, awaitingActiveRunResult: false,
    })
    // First v3 export of the spec: no result imported yet. Expiry of
    // null is false, but Build/Testing/readiness must HOLD.
    const handoff = buildHandoff({ ...bareInput, repositoryId: 'repo-1' })
    const record = exportedRunRecordOf(handoff)
    expect(isResultExpired(null, handoff.ctxId, record)).toBe(false)
    const held = buildTestsDone({
      imported: null, currentCtxId: handoff.ctxId, exportedRun: record,
      implementationComplete: true,
      manualCheckAttestations: {
        build: true, typecheck: true, unit: true, ui: true,
      },
    })
    expect(held).toMatchObject({
      buildDone: false, testsDone: false, awaitingActiveRunResult: true,
    })
    expect(
      deployReadiness({
        designApproved: true, buildDone: held.buildDone,
        testsDone: held.testsDone, checks: [true, true, true, true, true],
      }).ready,
    ).toBe(false)
    // Matching result accepted: stages pass on the real evidence.
    const applied = applyResultImport({
      text: JSON.stringify(resultFor(handoff)),
      expectedCtxId: handoff.ctxId,
      expectedSpecDigest: handoff.run.specDigest,
      expectedRunId: record.runId,
      expectedHandoffDigest: record.handoffDigest,
      expectedBaseCommit: record.baseCommit,
      projectName: 'Klinik Gigi', boardTaskIds: ['task-1'],
      implementation: [true, true],
    })
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    const restored = buildTestsDone({
      imported: applied.value.result, currentCtxId: handoff.ctxId,
      exportedRun: record, implementationComplete: true,
    })
    expect(restored).toMatchObject({
      buildDone: true, testsDone: true, awaitingActiveRunResult: false,
    })
    // A record for another spec is not an active run: manual rules.
    expect(
      buildTestsDone({
        imported: null, currentCtxId: 'ctx-other', exportedRun: record,
        implementationComplete: true,
      }).awaitingActiveRunResult,
    ).toBe(false)
  })

  test('delayed copy finishing after a newer export does not overwrite its record', async () => {
    const guard = new ExportOrderGuard()
    const runA = exportedRunRecordOf(buildHandoff(bareInput))
    const runB = { ...runA, runId: generateRunId() }
    const copyOrder = nextExportGeneration(null, [])
    const hold = { attemptId: generateRunId(), ctxId: runA.ctxId, specDigest: runA.specDigest, repositoryId: null, exportGeneration: copyOrder }
    const generationB = nextExportGeneration(null, JSON.parse(JSON.stringify([hold])))
    expect(generationB).toBeGreaterThan(copyOrder)
    let history: ExportedRunHistory | null = null
    let position: ReturnType<typeof exportGenerationPosition> | undefined
    let releaseCopy!: () => void
    const clipboardGate = new Promise<void>((resolve) => {
      releaseCopy = resolve
    })
    // Copy A starts (generation 1) and hangs in the clipboard await.
    const generationA = guard.begin('Project A')
    let staleA = false
    const copyA = copyAgentPrompt({
      text: 'prompt A', ctxId: runA.ctxId, run: runA,
      onExportHandoff: () => { position = exportGenerationPosition(history, runA, copyOrder) },
      clipboard: { writeText: () => clipboardGate },
      isCurrent: () => guard.isCurrent(generationA, 'Project A'),
      onStale: () => { staleA = true },
    })
    // A newer export (download) begins generation 2 and records run B.
    guard.begin('Project A')
    expect(exportGenerationPosition(history, runB, generationB)).toBe('latest')
    history = JSON.parse(JSON.stringify(recordExportedRun(history, { ...runB, exportGeneration: generationB })))
    releaseCopy()
    expect(await copyA).toBe(true) // clipboard write itself succeeded
    expect(staleA).toBe(true)
    expect(position).toBe('superseded')
    // Owner mismatch / invalidation are stale too.
    const generationC = guard.begin('Project A')
    expect(guard.isCurrent(generationC, 'Project B')).toBe(false)
    guard.invalidate()
    expect(guard.isCurrent(generationC, 'Project A')).toBe(false)
  })

  test('unconfirmed repository writes are stored and hold only matching or contradictory spec identities', () => {
    const exported = exportedRunRecordOf(buildHandoff(bareInput))
    const other = exportedRunRecordOf(buildHandoff({ ...bareInput, branch: 'other-branch' }))
    const hold = { attemptId: generateRunId(), ctxId: exported.ctxId, specDigest: exported.specDigest, repositoryId: 'repo-1' }
    expect(isValidStoredEntry('handoff-write-holds', [hold])).toBe(true)
    expect(isValidStoredEntry('handoff-write-holds', [hold, hold])).toBe(false)
    expect(hasHandoffWriteHold([hold], exported.ctxId, exported.specDigest)).toBe(true)
    expect(hasHandoffWriteHold([hold], exported.ctxId, other.specDigest)).toBe(true)
    expect(hasHandoffWriteHold([hold], other.ctxId, exported.specDigest)).toBe(true)
    expect(hasHandoffWriteHold([hold], other.ctxId, other.specDigest)).toBe(false)
  })

  test('delayed successful write cannot overwrite a newer export of the same spec', () => {
    const write = exportedRunRecordOf(buildHandoff(bareInput))
    const download = { ...write, runId: generateRunId(), exportGeneration: 2 }
    expect(exportGenerationPosition(download, write, 1)).toBe('superseded')
  })

  test('newer attempts without success and activity in other projects do not discard successful writes', () => {
    const write = exportedRunRecordOf(buildHandoff(bareInput))
    const hold = { attemptId: generateRunId(), ctxId: write.ctxId, specDigest: write.specDigest, repositoryId: null, exportGeneration: 2 }
    expect(nextExportGeneration(null, [hold])).toBe(3)
    expect(nextExportGeneration(null, [])).toBe(1)
    expect(exportGenerationPosition(null, write, 1)).toBe('latest')
  })

  test('delayed successful write supersedes its own spec in history without displacing a newer spec', () => {
    const accepted = exportedRunRecordOf(buildHandoff(bareInput))
    const write = { ...accepted, runId: generateRunId() }
    const unrelated = { ...exportedRunRecordOf(buildHandoff({ ...bareInput, branch: 'other-branch' })), exportGeneration: 2 }
    const history = recordExportedRun(accepted, unrelated)
    expect(exportGenerationPosition(history, write, 1)).toBe('historical')
    const historicalWrite = { ...write, exportGeneration: 1 }
    const updated = recordExportedRun(history, historicalWrite, false)
    const expected = { ...historicalWrite, supersededRunIds: [accepted.runId] }
    expect(updated.runId).toBe(unrelated.runId)
    expect(updated.priorSpecs).toEqual([expected])
    expect(activeExportedRun(updated, write.ctxId, write.specDigest)).toEqual(expected)
    expect(exportGenerationPosition(updated, write, 1)).toBe('superseded')
    expect(isValidStoredEntry('handoff-run', updated)).toBe(true)
  })

  test('companion exports reuse the outstanding run; changed binding or accepted result mints', () => {
    const first = buildHandoffForExport(
      { ...bareInput, repositoryId: 'repo-1' }, null,
    )
    const record = exportedRunRecordOf(first)
    expect(record.createdAt).toBe(first.run.createdAt)
    expect(isValidStoredEntry('handoff-run', record)).toBe(true)
    expect(
      isValidStoredEntry('handoff-run', { ...record, createdAt: 'soon' }),
    ).toBe(false)
    // Copy prompt / handoff.md / handoff.json minutes later, same
    // spec + base + repository: identical run identity and digest.
    const companion = buildHandoffForExport(
      {
        ...bareInput, repositoryId: 'repo-1',
        exportedAt: new Date('2026-12-15T02:00:00.000Z'),
      },
      record,
    )
    expect(companion.run.runId).toBe(first.run.runId)
    expect(companion.run.handoffDigest).toBe(first.run.handoffDigest)
    expect(companion).toEqual(first)
    // A result answering the FIRST file still imports against the
    // companion export's record (the Gemini P3 conflict).
    const companionRecord = exportedRunRecordOf(companion)
    expect(
      applyResultImport({
        text: JSON.stringify(resultFor(first)),
        expectedCtxId: first.ctxId,
        expectedSpecDigest: first.run.specDigest,
        expectedRunId: companionRecord.runId,
        expectedHandoffDigest: companionRecord.handoffDigest,
        expectedBaseCommit: companionRecord.baseCommit,
        projectName: 'Klinik Gigi', boardTaskIds: ['task-1'],
        implementation: [true, true],
      }).ok,
    ).toBe(true)
    // Changed base / repository / spec: fresh run each time.
    for (const changed of [
      { ...bareInput, repositoryId: 'repo-1', baseCommit: 'c'.repeat(40) },
      { ...bareInput, repositoryId: 'repo-2' },
      { ...bareInput, repositoryId: null, baseCommit: null },
      {
        ...bareInput, repositoryId: 'repo-1',
        plan: { ...input.plan, overview: 'Other scope.', criteria: [] },
      },
      // Non-spec content drift (agent) changes the handoff digest:
      // mint rather than rebind the same runId to different content.
      { ...bareInput, repositoryId: 'repo-1', agent: 'Codex' },
    ]) {
      expect(buildHandoffForExport(changed, record).run.runId)
        .not.toBe(first.run.runId)
    }
    // Re-export after the stored run's result was accepted is the
    // new-run intent that supersedes it (Dot P1).
    expect(
      buildHandoffForExport(
        { ...bareInput, repositoryId: 'repo-1' }, record, record.runId,
      ).run.runId,
    ).not.toBe(first.run.runId)
    // Legacy record without createdAt cannot be reproduced: mint once,
    // then the new record (with createdAt) reuses normally.
    const { createdAt: _createdAt, ...legacyRecord } = record
    const reminted = buildHandoffForExport(
      { ...bareInput, repositoryId: 'repo-1' }, legacyRecord,
    )
    expect(reminted.run.runId).not.toBe(first.run.runId)
    expect(
      buildHandoffForExport(
        { ...bareInput, repositoryId: 'repo-1' },
        exportedRunRecordOf(reminted),
      ).run.runId,
    ).toBe(reminted.run.runId)
  })

  test('evidence-pin provenance cross-field: run-v3 needs all five, legacy/undefined none', () => {
    const handoff = buildHandoff(input)
    const pin = {
      project: 'X', ctxId: handoff.ctxId, resultId: 'run-0123abcd',
      repoId: 'repo-1', branch: 'main', head: HEAD,
      changedPaths: [], observedAt: '2026-12-15T01:00:00.000Z',
    }
    const binding = {
      runId: RUN_ID, specDigest: handoff.run.specDigest,
      handoffDigest: handoff.run.handoffDigest,
      baseCommit: BASE, headCommit: HEAD,
    }
    // Complete run-v3 (incl. explicit-null commits) and clean legacy.
    expect(isValidStoredEntry('evidence-pin', {
      ...pin, provenance: 'run-v3', ...binding, binding: 'full',
    })).toBe(true)
    expect(isValidStoredEntry('evidence-pin', {
      ...pin, provenance: 'run-v3', ...binding,
      baseCommit: null, headCommit: null,
    })).toBe(true)
    expect(isValidStoredEntry('evidence-pin', {
      ...pin, provenance: 'legacy-v1', binding: 'partial',
    })).toBe(true)
    expect(isValidStoredEntry('evidence-pin', pin)).toBe(true)
    // Partial run-v3: provenance alone, and each field missing.
    expect(isValidStoredEntry('evidence-pin', {
      ...pin, provenance: 'run-v3',
    })).toBe(false)
    for (const field of Object.keys(binding)) {
      const partial: Record<string, unknown> = {
        ...pin, provenance: 'run-v3', ...binding,
      }
      delete partial[field]
      expect(isValidStoredEntry('evidence-pin', partial)).toBe(false)
    }
    // Legacy / undefined provenance with any stray v3 field.
    for (const [field, value] of Object.entries(binding)) {
      expect(isValidStoredEntry('evidence-pin', {
        ...pin, provenance: 'legacy-v1', [field]: value,
      })).toBe(false)
      expect(isValidStoredEntry('evidence-pin', {
        ...pin, [field]: value,
      })).toBe(false)
    }
    // A legacy pin cannot claim a full binding.
    expect(isValidStoredEntry('evidence-pin', {
      ...pin, provenance: 'legacy-v1', binding: 'full',
    })).toBe(false)
  })

  test('matchResultToRepo defensively rejects headCommit vs commit.sha contradictions', () => {
    const handoff = buildHandoff(input)
    const imported = (run: Record<string, unknown>): ImportedResult =>
      ({
        ...resultFor(handoff), run,
        importedAt: '2026-12-15T01:00:00.000Z',
      }) as ImportedResult
    const nullHead = matchResultToRepo(
      imported({ ...resultFor(handoff).run, headCommit: null }), repo,
    )
    expect(nullHead.matched).toBe(false)
    expect(nullHead.reasons.join(' ')).toContain(
      'headCommit is null but commit is present',
    )
    const mismatched = matchResultToRepo(
      imported({ ...resultFor(handoff).run, headCommit: 'c'.repeat(40) }),
      repo,
    )
    expect(mismatched.matched).toBe(false)
    expect(mismatched.reasons.join(' ')).toContain('!= commit.sha')
    // Consistent binding still matches.
    expect(
      matchResultToRepo(imported(resultFor(handoff).run), repo).matched,
    ).toBe(true)
  })
})

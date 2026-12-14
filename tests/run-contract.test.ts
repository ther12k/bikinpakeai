import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  buildHandoff,
  validateHandoff,
  validateResult,
  type HandoffInput,
  type HandoffV3,
} from '../src/handoff-contract'
import {
  canonicalJson,
  digestOf,
  generateRunId,
  isRunId,
  sha256Hex,
} from '../src/run-contract'
import {
  applyResultImport,
  runBindingLabel,
  type ImportedResult,
} from '../src/result-import'
import {
  createPin,
  matchResultToRepo,
  resultId,
  type RepoState,
} from '../src/bridge-evidence'
import { copyAgentPrompt } from '../src/clipboard'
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
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'] },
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
  verification: [{ command: 'bun test', status: 'passed' }],
  artifacts: [],
  notes: [],
  ...over,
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
      plan: { overview: 'Different scope.', criteria: [] },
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

  test('legacy v1 imports as legacy provenance, never upgraded', () => {
    const legacyText = readFileSync(
      new URL('../examples/bikinpakeai-result.v1.json', import.meta.url),
      'utf8',
    )
    const applied = applyResultImport({
      text: legacyText,
      expectedCtxId: 'ctx-09511932',
      expectedSpecDigest: handoff.run.specDigest,
      expectedRunId: handoff.run.runId,
      expectedHandoffDigest: handoff.run.handoffDigest,
      projectName: 'Klinik Gigi',
      boardTaskIds: ['task-1', 'task-2'],
      implementation: [true, false, false],
    })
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
    const parsed = parseProjectSnapshot(
      snapshotText({ ...completeState('X'), 'handoff-run-X': runRecord }),
    )
    expect(parsed.state[projectKey('handoff-run', 'X')]).toEqual(runRecord)
    expect(isValidStoredEntry('handoff-run', runRecord)).toBe(true)
    expect(isValidStoredEntry('handoff-run', null)).toBe(true)
    for (const bad of [
      { ...runRecord, runId: 'run-nope' },
      { ...runRecord, specDigest: 'sha256:xyz' },
      { ...runRecord, baseCommit: 'not-a-sha!' },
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

// Astra re-review slice 1 (P1.1 + P1.2) adversarial regressions.
// Every scenario here previously produced, or could produce, a
// false-ready outcome. The invariant under test: zero false-ready —
// incomplete reports, simulation-only projects, partial implementation
// plus simulation, failed/interrupted verification, and contradictory
// evidence never satisfy Build, Testing, or deploy preflight.
import { describe, expect, test } from 'bun:test'
import {
  classifyVerificationCommand,
  manualAttestationsFor,
  requiredCheckMatrix,
} from '../src/required-checks'
import {
  buildTestsDone,
  effectiveTaskSources,
  establishedTaskDone,
  implementationCompletion,
  realTestsPassed,
  sourcesAfterImport,
  type CompletionSource,
  type ImportedResult,
} from '../src/result-import'
import { deployReadiness } from '../src/stage-readiness'
import { isValidStoredEntry } from '../src/project-snapshot'
import { stripManualAttestations } from '../src/project-store'
import {
  locallyVerified,
  type VerificationRecord,
} from '../src/verification'

const CTX = 'ctx-aaaaaaaa'
const FULL = [
  { command: 'bun run build', status: 'passed' as const },
  { command: 'bunx tsc --noEmit', status: 'passed' as const },
  { command: 'bun test', status: 'passed' as const },
  { command: 'bun run e2e', status: 'passed' as const },
]
const imported = (over: Record<string, unknown> = {}): ImportedResult =>
  ({
    status: 'completed',
    ctxId: CTX,
    importedAt: '2026-12-29T00:00:00.000Z',
    tasks: [{ id: 'impl-01', status: 'done' }],
    verification: FULL,
    ...over,
  }) as ImportedResult

const ready = (input: {
  result?: ImportedResult | null
  implementationComplete?: boolean
  manualCheckAttestations?: Parameters<
    typeof buildTestsDone
  >[0]['manualCheckAttestations']
}) => {
  const { buildDone, testsDone, requiredChecks } = buildTestsDone({
    imported: input.result ?? null,
    currentCtxId: CTX,
    implementationComplete: input.implementationComplete ?? true,
    manualCheckAttestations: input.manualCheckAttestations,
  })
  return {
    buildDone,
    testsDone,
    requiredChecks,
    deploy: deployReadiness({
      designApproved: true,
      buildDone,
      testsDone,
      // Every manual preflight box ticked: readiness must hinge only
      // on the evidence under test.
      checks: [true, true, true, true, true],
    }),
  }
}

describe('P1.1 required-check classification is conservative', () => {
  test('a single unit command establishes only unit', () => {
    expect(classifyVerificationCommand('node --test test/greet.test.mjs')).toEqual(['unit'])
    expect(classifyVerificationCommand('bun test tests/')).toEqual(['unit'])
  })

  test('each required check has its own command shape', () => {
    expect(classifyVerificationCommand('bun run build')).toEqual(['build'])
    expect(classifyVerificationCommand('vite build')).toEqual(['build'])
    expect(classifyVerificationCommand('bunx tsc --noEmit')).toEqual(['typecheck'])
    expect(classifyVerificationCommand('npm run typecheck')).toEqual(['typecheck'])
    expect(classifyVerificationCommand('playwright test')).toEqual(['ui'])
    expect(classifyVerificationCommand('bun run e2e')).toEqual(['ui'])
    expect(classifyVerificationCommand('npm run test:ui')).toEqual(['ui'])
    expect(classifyVerificationCommand('npm run test:unit')).toEqual(['unit'])
  })

  test('unknown-scope commands establish nothing', () => {
    // Repo-defined script scope is unknown here; guessing would mint
    // checks the command may not cover.
    expect(classifyVerificationCommand('bun run check')).toEqual([])
    expect(classifyVerificationCommand('npm test')).toEqual([])
    expect(classifyVerificationCommand('make verify')).toEqual([])
  })

  test('paths and neighbouring words do not mint checks', () => {
    expect(
      classifyVerificationCommand('bun test tests/build-ui.test.ts'),
    ).toEqual(['unit'])
    expect(classifyVerificationCommand('node --test test/ui.test.mjs')).toEqual(['unit'])
    expect(
      classifyVerificationCommand('node --test tests/playwright-config.test.mjs'),
    ).toEqual(['unit'])
    expect(classifyVerificationCommand('npx playwright --version')).toEqual([])
    expect(
      classifyVerificationCommand(
        'bun test || bun run build || bunx tsc --noEmit || bun run e2e',
      ),
    ).toEqual([])
  })

  test('metadata-only and aggregate shapes establish nothing (Dot P1)', () => {
    // Tool-name mentions are not check executions.
    expect(classifyVerificationCommand('tsc --version')).toEqual([])
    expect(classifyVerificationCommand('bunx tsc --help')).toEqual([])
    expect(classifyVerificationCommand('playwright --version')).toEqual([])
    expect(classifyVerificationCommand('bun run build -- --help')).toEqual([])
    expect(classifyVerificationCommand('vite --version')).toEqual([])
    expect(classifyVerificationCommand('echo bun test')).toEqual([])
    expect(classifyVerificationCommand('which bun')).toEqual([])
    // Aggregate success does not establish each component passed.
    expect(classifyVerificationCommand('bun test || true')).toEqual([])
    expect(classifyVerificationCommand('bun run build; bun test')).toEqual([])
    expect(classifyVerificationCommand('bun test | tee test.log')).toEqual([])
    expect(
      classifyVerificationCommand('bun run build && tsc --version'),
    ).toEqual(['build'])
    // A version row cannot fill the typecheck slot in the matrix.
    const matrix = requiredCheckMatrix([
      { command: 'bun run build', status: 'passed' },
      { command: 'tsc --version', status: 'passed' },
      { command: 'bun test', status: 'passed' },
      { command: 'bun run e2e', status: 'passed' },
    ])
    expect(matrix.satisfied).toBe(false)
    expect(matrix.unestablished).toEqual(['typecheck'])
  })

  test('compound commands classify per segment', () => {
    expect(
      classifyVerificationCommand(
        'bun run build && bunx tsc --noEmit && bun test && bun run e2e',
      ),
    ).toEqual(['build', 'typecheck', 'unit', 'ui'])
  })
})

describe('P1.1 incomplete report never passes Testing or preflight', () => {
  test('one passing node command: UI/build/typecheck missing, explicit', () => {
    const result = imported({
      verification: [
        { command: 'node --test test/greet.test.mjs', status: 'passed' },
      ],
    })
    const s = ready({ result })
    expect(s.testsDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
    expect(s.deploy.effectiveChecks[1]).toBe(false)
    expect(s.requiredChecks.unestablished).toEqual(['build', 'typecheck', 'ui'])
    expect(
      s.requiredChecks.checks.find((c) => c.id === 'ui')?.state,
    ).toBe('missing')
    expect(s.requiredChecks.summary).toContain('not established')
    expect(s.requiredChecks.summary).not.toContain('All test')
    expect(realTestsPassed(result, CTX)).toBe(false)
  })

  test('full matrix passes; wording is evidence-specific', () => {
    const s = ready({ result: imported() })
    expect(s.testsDone).toBe(true)
    expect(s.deploy.ready).toBe(true)
    expect(s.requiredChecks.summary).toBe(
      'Required checks agent-reported passed (build, typecheck, unit, UI)',
    )
  })

  test('manual attestation establishes missing checks, labeled manual', () => {
    const result = imported({
      verification: [{ command: 'bun test', status: 'passed' }],
    })
    const s = ready({
      result,
      manualCheckAttestations: { build: true, typecheck: true, ui: true },
    })
    expect(s.testsDone).toBe(true)
    expect(s.requiredChecks.summary).toContain('manual attestation')
    expect(
      s.requiredChecks.checks.find((c) => c.id === 'ui')?.state,
    ).toBe('manually-attested')
    expect(
      s.requiredChecks.checks.find((c) => c.id === 'unit')?.state,
    ).toBe('agent-passed')
  })

  test('attestation bound to another spec/result does not carry over', () => {
    const record = {
      ctxId: CTX,
      resultKey: 'ctx-aaaaaaaa:old-import:legacy-v1',
      checks: { build: true, typecheck: true, unit: true, ui: true },
    }
    expect(manualAttestationsFor(record, CTX, 'different-result')).toEqual({})
    expect(manualAttestationsFor(record, 'ctx-bbbbbbbb', record.resultKey)).toEqual({})
    expect(manualAttestationsFor(record, CTX, record.resultKey)).toEqual(
      record.checks,
    )
  })

  test('skipped establishes nothing; failed cannot be attested over', () => {
    const skipped = requiredCheckMatrix([
      ...FULL.slice(0, 3),
      { command: 'bun run e2e', status: 'skipped' },
    ])
    expect(skipped.satisfied).toBe(false)
    expect(skipped.checks.find((c) => c.id === 'ui')?.state).toBe('skipped')

    const failed = requiredCheckMatrix(
      [
        ...FULL.slice(0, 3),
        { command: 'bun run e2e', status: 'failed' },
      ],
      { ui: true },
    )
    expect(failed.satisfied).toBe(false)
    expect(failed.checks.find((c) => c.id === 'ui')?.state).toBe('failed')
  })

  test('unclassified rows: passed establishes nothing, failed blocks', () => {
    const passedOnly = requiredCheckMatrix([
      { command: 'npm test', status: 'passed' },
    ])
    expect(passedOnly.satisfied).toBe(false)
    expect(passedOnly.unclassified).toHaveLength(1)

    const failedExtra = requiredCheckMatrix([
      ...FULL,
      { command: 'make verify', status: 'failed' },
    ])
    expect(failedExtra.satisfied).toBe(false)
    expect(failedExtra.contradictory).toBe(true)
  })
})

describe('P1.2 simulation never promotes to readiness', () => {
  test('simulation-only project: no affirmative preflight', () => {
    const tasks = Array(10).fill(true)
    const sources: CompletionSource[] = Array(10).fill('simulated')
    const completion = implementationCompletion(tasks, sources)
    expect(completion.complete).toBe(false)
    expect(completion.established).toBe(0)
    const s = ready({
      result: null,
      implementationComplete: completion.complete,
    })
    expect(s.buildDone).toBe(false)
    expect(s.testsDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
    expect(s.deploy.effectiveChecks).toEqual([false, false, true, true, true])
  })

  test('partial imported implementation + simulation stays incomplete', () => {
    // Agent reported only impl-01; the old Continue-implementation
    // simulation checked the rest and buildDone consumed the booleans.
    const tasks = Array(10).fill(true)
    const afterImport = sourcesAfterImport(
      Array(10).fill(null),
      { 'impl-01': 'done' },
      10,
    )
    expect(afterImport[0]).toBe('agent')
    expect(afterImport.slice(1)).toEqual(Array(9).fill(null))
    // Even if simulated checks were written into the boxes, their
    // source keeps them unestablished.
    const simulatedRest: CompletionSource[] = [
      'agent',
      ...Array(9).fill('simulated'),
    ]
    const completion = implementationCompletion(tasks, simulatedRest)
    expect(completion.complete).toBe(false)
    expect(completion.agentReported).toBe(1)
    const s = ready({
      result: imported(),
      implementationComplete: completion.complete,
    })
    expect(s.buildDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
    expect(s.deploy.firstIncompleteStage).toBe(3)
  })

  test('manual attestation of the remainder is separate and labeled', () => {
    const tasks = Array(10).fill(true)
    const sources: CompletionSource[] = [
      'agent',
      ...Array(9).fill('manual'),
    ]
    const completion = implementationCompletion(tasks, sources)
    expect(completion).toMatchObject({
      complete: true,
      agentReported: 1,
      manuallyAttested: 9,
    })
    expect(ready({ result: imported(), implementationComplete: true }).deploy.ready).toBe(true)
  })

  test('legacy checked boxes without provenance establish nothing', () => {
    const completion = implementationCompletion(
      Array(10).fill(true),
      Array(10).fill(null),
    )
    expect(completion.complete).toBe(false)
    expect(completion.unestablished).toHaveLength(10)
  })

  test('agent not-done report clears a prior manual claim', () => {
    const sources = sourcesAfterImport(
      ['manual', 'manual'],
      { 'impl-01': 'blocked', 'impl-02': 'done' },
      2,
    )
    expect(sources).toEqual([null, 'agent'])
  })

  test('manual-only project can be ready only by explicit attestation', () => {
    const s = ready({
      result: null,
      implementationComplete: true,
      manualCheckAttestations: {
        build: true, typecheck: true, unit: true, ui: true,
      },
    })
    expect(s.deploy.ready).toBe(true)
    expect(s.requiredChecks.summary).toContain('manual attestation')
    // Dropping one attestation reopens the gate.
    const missing = ready({
      result: null,
      implementationComplete: true,
      manualCheckAttestations: { build: true, typecheck: true, unit: true },
    })
    expect(missing.deploy.ready).toBe(false)
    expect(missing.requiredChecks.unestablished).toEqual(['ui'])
  })
})

describe('failed/interrupted verification and contradictory evidence', () => {
  test('failed required check blocks even with every other check passed', () => {
    const result = imported({
      verification: [
        ...FULL.slice(0, 3),
        { command: 'bun run e2e', status: 'failed' },
      ],
    })
    const s = ready({ result })
    expect(s.testsDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
    expect(s.requiredChecks.failed).toEqual(['ui'])
  })

  test('same check passed and failed is contradictory, never passed', () => {
    const matrix = requiredCheckMatrix([
      ...FULL,
      { command: 'bun test tests/regression.test.ts', status: 'failed' },
    ])
    expect(matrix.satisfied).toBe(false)
    expect(matrix.contradictory).toBe(true)
    expect(matrix.checks.find((c) => c.id === 'unit')?.state).toBe('failed')
  })

  test('partial/failed status with a full matrix never passes', () => {
    for (const status of ['partial', 'failed'] as const) {
      const s = ready({ result: imported({ status }) })
      expect(s.testsDone).toBe(false)
      expect(s.deploy.ready).toBe(false)
    }
  })

  test('completed status with blocked task is contradictory', () => {
    const result = imported({
      tasks: [
        { id: 'impl-01', status: 'done' },
        { id: 'task-1', status: 'blocked' },
      ],
    })
    const s = ready({ result })
    expect(s.buildDone).toBe(false)
    expect(s.testsDone).toBe(false)
    expect(s.deploy.ready).toBe(false)
  })

  test('expired result with a full matrix establishes nothing', () => {
    const result = imported({ ctxId: 'ctx-bbbbbbbb' })
    const s = ready({ result })
    expect(s.buildDone).toBe(false)
    expect(s.testsDone).toBe(false)
    expect(s.requiredChecks.unestablished).toEqual([
      'build', 'typecheck', 'unit', 'ui',
    ])
    expect(s.deploy.ready).toBe(false)
  })

  test('interrupted/failed local verification is never verified', () => {
    const record = (outcome: VerificationRecord['outcome']) =>
      ({ outcome }) as VerificationRecord
    for (const outcome of ['failed', 'interrupted', 'unknown'] as const) {
      const v = locallyVerified({
        record: record(outcome),
        repo: null,
        result: null,
        activeRun: null,
      })
      expect(v.verified).toBe(false)
      expect(v.reason).toContain(outcome)
    }
  })
})

describe('snapshot provenance validation fails closed', () => {
  test('task-sources and manual attestations validate strictly', () => {
    expect(isValidStoredEntry('task-sources', ['agent', 'manual', null])).toBe(true)
    expect(isValidStoredEntry('task-sources', ['agent', 'verified'])).toBe(false)
    expect(isValidStoredEntry('task-sources', 'agent')).toBe(false)
    expect(
      isValidStoredEntry('task-sources', {
        ctxId: CTX, resultKey: null, sources: ['agent', null],
      }),
    ).toBe(true)
    expect(
      isValidStoredEntry('task-sources', {
        ctxId: CTX, resultKey: null, sources: ['verified'],
      }),
    ).toBe(false)
    expect(
      isValidStoredEntry('manual-check-attestations', {
        ctxId: CTX, resultKey: null, checks: { ui: true },
      }),
    ).toBe(true)
    expect(
      isValidStoredEntry('manual-check-attestations', {
        ctxId: CTX, resultKey: null, checks: { everything: true },
      }),
    ).toBe(false)
    expect(
      isValidStoredEntry('manual-check-attestations', {
        ctxId: CTX, resultKey: null, checks: { ui: 'yes' },
      }),
    ).toBe(false)
  })
})


describe('Astra/Dot PR #54 review regressions', () => {
  test('previous run/spec provenance does not satisfy a partial new result', () => {
    // Result A (ctx-a) reported all ten done; branch switch -> ctx-b,
    // result B reports only impl-01. Inherited agent provenance must
    // not establish the nine unreported items.
    const recordA = {
      ctxId: 'ctx-aaaaaaaa',
      resultKey: 'ctx-aaaaaaaa:t1:run-a',
      sources: Array(10).fill('agent') as CompletionSource[],
    }
    const effectiveB = effectiveTaskSources(
      recordA, 'ctx-bbbbbbbb', 'ctx-bbbbbbbb:t2:run-b',
    )
    expect(effectiveB.every((v) => v === null)).toBe(true)
    const afterB = sourcesAfterImport(effectiveB, { 'impl-01': 'done' }, 10)
    const completion = implementationCompletion(
      Array(10).fill(true), afterB, 10,
    )
    expect(completion.agentReported).toBe(1)
    expect(completion.complete).toBe(false)
    expect(
      ready({ result: imported(), implementationComplete: completion.complete })
        .deploy.ready,
    ).toBe(false)
    // Same for inherited manual attestations from another spec/result.
    const manualA = {
      ctxId: 'ctx-aaaaaaaa',
      resultKey: 'ctx-aaaaaaaa:t1:run-a',
      sources: Array(10).fill('manual') as CompletionSource[],
    }
    expect(
      effectiveTaskSources(manualA, 'ctx-bbbbbbbb', 'ctx-bbbbbbbb:t2:run-b')
        .every((v) => v === null),
    ).toBe(true)
    // Manual attestation in manual mode for the SAME spec still counts
    // after importing that spec's result; agent counts only for its
    // exact result.
    const manualSameSpec = {
      ctxId: CTX, resultKey: null,
      sources: Array(10).fill('manual') as CompletionSource[],
    }
    expect(
      effectiveTaskSources(manualSameSpec, CTX, 'any-result')
        .every((v) => v === 'manual'),
    ).toBe(true)
    const agentExact = {
      ctxId: CTX, resultKey: 'result-1',
      sources: Array(10).fill('agent') as CompletionSource[],
    }
    expect(
      effectiveTaskSources(agentExact, CTX, 'result-2')
        .every((v) => v === null),
    ).toBe(true)
    // Matching key alone is insufficient: agent provenance intersects
    // the current result's explicitly-done impl tasks (snapshot
    // provenance contradicting its embedded result credits nothing
    // beyond what the result reports).
    const intersected = effectiveTaskSources(
      agentExact, CTX, 'result-1', new Set(['impl-01']),
    )
    expect(intersected[0]).toBe('agent')
    expect(intersected.slice(1).every((v) => v === null)).toBe(true)
    expect(
      effectiveTaskSources(agentExact, CTX, 'result-1')
        .every((v) => v === null),
    ).toBe(true)
    // Legacy unbound array establishes nothing.
    expect(
      effectiveTaskSources(Array(10).fill('agent'), CTX, 'result-1')
        .every((v) => v === null),
    ).toBe(true)
  })

  test('short stored checklist does not shrink the denominator', () => {
    const completion = implementationCompletion([true], ['agent'], 10)
    expect(completion.complete).toBe(false)
    expect(completion.established).toBe(1)
  })

  test('shareable snapshot strips manual attestation, keeps agent labels', () => {
    const stripped = stripManualAttestations({
      'manual-check-attestations': {
        ctxId: CTX, resultKey: null, checks: { ui: true },
      },
      'task-sources': {
        ctxId: CTX, resultKey: null,
        sources: ['manual', 'agent', 'simulated', null],
      },
      tasks: [true, true, true, false],
    })
    expect(stripped['manual-check-attestations']).toBeUndefined()
    expect(
      (stripped['task-sources'] as { sources: unknown[] }).sources,
    ).toEqual([null, 'agent', 'simulated', null])
  })

  test('simulated/unrecorded items export as not done', () => {
    expect(
      establishedTaskDone(
        [true, true, true, true, false],
        ['simulated', null, 'manual', 'agent', 'manual'],
      ),
    ).toEqual([false, false, true, true, false])
  })
})


describe('setup/discovery/zero-test classification (Dot+Astra delta)', () => {
  test('setup and discovery commands establish nothing', () => {
    for (const cmd of [
      'npx playwright install chromium',
      'playwright install',
      'cypress verify',
      'cypress open',
      'tsc --listFilesOnly',
      'pytest --collect-only',
      'cargo install ripgrep',
      'vitest --watch',
      'vitest',
    ])
      expect(classifyVerificationCommand(cmd)).toEqual([])
    expect(classifyVerificationCommand('npx playwright test')).toEqual(['ui'])
    expect(classifyVerificationCommand('cypress run')).toEqual(['ui'])
    expect(classifyVerificationCommand('vitest run')).toEqual(['unit'])
    // The Astra compound counterexample establishes only build.
    expect(
      classifyVerificationCommand(
        'bun run build && tsc --listFilesOnly && pytest --collect-only && npx playwright install chromium',
      ),
    ).toEqual(['build'])
    // Quoted text is not shell structure.
    expect(
      classifyVerificationCommand(
        'echo "planned && bun run build && tsc --noEmit && bun test && bun run e2e"',
      ),
    ).toEqual([])
  })

  test('zero-test output downgrades a passed row to not established', () => {
    const matrix = requiredCheckMatrix([
      { command: 'bun run build', status: 'passed' },
      { command: 'bunx tsc --noEmit', status: 'passed' },
      { command: 'bun test', status: 'passed', output: '0 pass, 0 fail' },
      { command: 'bun run e2e', status: 'passed', output: 'no tests found' },
    ])
    expect(matrix.satisfied).toBe(false)
    expect(matrix.unestablished).toEqual(['unit', 'ui'])
    // Node TAP count-after-label empty summary (Dot delta2).
    const tap = requiredCheckMatrix([
      { command: 'bun run build', status: 'passed' },
      { command: 'bunx tsc --noEmit', status: 'passed' },
      {
        command: 'node --test test/',
        status: 'passed',
        output: 'TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0',
      },
      { command: 'bun run e2e', status: 'passed', output: '12 passed' },
    ])
    expect(tap.satisfied).toBe(false)
    expect(tap.unestablished).toEqual(['unit'])
    // Non-zero TAP summary still establishes unit.
    const tapOk = requiredCheckMatrix([
      { command: 'node --test test/', status: 'passed', output: '# tests 3\n# pass 3\n# fail 0' },
    ])
    expect(tapOk.checks.find((c) => c.id === 'unit')?.state).toBe('agent-passed')
  })
})


describe('Astra/Dot ff788b2 final-review regressions', () => {
  test('disabled-check, install-suffix, and shell-comment shapes establish nothing', () => {
    expect(classifyVerificationCommand('tsc --noEmit --noCheck')).toEqual([])
    expect(classifyVerificationCommand('tsc --noEmit --unknownFlag')).toEqual([])
    expect(classifyVerificationCommand('bunx tsc --noEmit --skipLibCheck')).toEqual(['typecheck'])
    expect(classifyVerificationCommand('npm run test:e2e:install')).toEqual([])
    expect(classifyVerificationCommand('bun run build:setup')).toEqual([])
    expect(
      classifyVerificationCommand(
        'bun run build # && bunx tsc --noEmit && bun test && bun run e2e',
      ),
    ).toEqual([])
  })

  test('Node spec-reporter zero summary downgrades; 10 tests ran does not', () => {
    const zero = requiredCheckMatrix([
      { command: 'bun run build', status: 'passed' },
      { command: 'bunx tsc --noEmit', status: 'passed' },
      {
        command: 'node --test --test-reporter=spec',
        status: 'passed',
        output: 'ℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0',
      },
      { command: 'bun run e2e', status: 'passed' },
    ])
    expect(zero.satisfied).toBe(false)
    expect(zero.unestablished).toEqual(['unit'])
    const ten = requiredCheckMatrix([
      { command: 'bun test', status: 'passed', output: '10 tests ran, all passed' },
    ])
    expect(ten.checks.find((c) => c.id === 'unit')?.state).toBe('agent-passed')
  })

  test('persisted approvals do not retain Development/Testing checkmarks', async () => {
    const { completedStages } = await import('../src/stage-readiness')
    const done = completedStages({
      approved: [0, 1, 2, 3, 4],
      buildDone: false,
      testsDone: false,
      releaseCurrent: false,
      staleStages: [],
    })
    expect([...done].sort()).toEqual([0, 1, 2])
  })

  test('Astra delta4: script passthrough, zero-test escapes, multiline establish nothing', () => {
    expect(classifyVerificationCommand('bun run typecheck --noCheck')).toEqual([])
    expect(classifyVerificationCommand('npm run build -- --mode development')).toEqual([])
    expect(classifyVerificationCommand('bun run test:e2e:install-deps')).toEqual([])
    expect(classifyVerificationCommand('bun test --pass-with-no-tests missing')).toEqual([])
    expect(classifyVerificationCommand('bun test tests/readiness-truth.test.ts')).toEqual(['unit'])
    expect(classifyVerificationCommand('bun run test')).toEqual([])
    expect(classifyVerificationCommand('bun run test tests/x.test.ts')).toEqual([])
    expect(
      classifyVerificationCommand('tsc --noEmit missing.ts\necho finished'),
    ).toEqual([])
    const base = [
      { command: 'bun run build', status: 'passed' as const },
      { command: 'bunx tsc --noEmit', status: 'passed' as const },
      { command: 'bun run e2e', status: 'passed' as const },
    ]
    for (const output of [
      '\x1b[36mℹ tests 0\x1b[39m\n\x1b[32mℹ pass 0\x1b[39m',
      '<?xml version="1.0"?><testsuites tests="0" failures="0"></testsuites>',
      '<testsuites>\n  <!-- tests 0 -->\n  <!-- pass 0 -->\n</testsuites>',
    ]) {
      const m = requiredCheckMatrix([
        ...base,
        { command: 'node --test', status: 'passed', output },
      ])
      expect(m.satisfied).toBe(false)
      expect(m.unestablished).toEqual(['unit'])
    }
  })
})

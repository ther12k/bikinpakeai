import { describe, expect, test } from 'bun:test'
import {
  createPin,
  evidenceLabel,
  matchResultToRepo,
  resultId,
  bindStrictOnContextChange,
  evidenceGateRequired,
  strictRequired,
  type RepoState,
} from '../src/bridge-evidence'
import { deployReadiness } from '../src/stage-readiness'
import type { ImportedResult } from '../src/result-import'

const HEAD = 'a'.repeat(40)
const result = (over: Partial<ImportedResult> = {}): ImportedResult =>
  ({
    kind: 'bikinpakeai-result',
    schemaVersion: 1,
    ctxId: 'ctx-12345678',
    project: { name: 'Demo' },
    agent: { name: 'Pi' },
    status: 'completed',
    summary: 'done',
    tasks: [],
    changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
    commit: { sha: HEAD, branch: 'main' },
    verification: [{ command: 'bun test', status: 'passed' }],
    artifacts: [],
    notes: [],
    importedAt: '2026-12-14T00:00:00.000Z',
    ...over,
  }) as ImportedResult

const repo = (over: Partial<RepoState> = {}): RepoState => ({
  repoName: 'demo',
  repoId: 'repo-1',
  branch: 'main',
  head: HEAD,
  dirty: false,
  changedFiles: [],
  observedAt: '2026-12-14T00:00:00.000Z',
  ...over,
})

describe('bridge evidence matching', () => {
  test('clean tree at reported commit matches', () => {
    expect(matchResultToRepo(result(), repo()).matched).toBe(true)
  })
  test('short sha prefix matches, wrong/short sha does not', () => {
    expect(
      matchResultToRepo(result({ commit: { sha: HEAD.slice(0, 7) } }), repo())
        .matched,
    ).toBe(true)
    expect(
      matchResultToRepo(result({ commit: { sha: 'b'.repeat(40) } }), repo())
        .matched,
    ).toBe(false)
    expect(
      matchResultToRepo(result({ commit: { sha: 'abc' } }), repo()).matched,
    ).toBe(false)
  })
  test('no commit, wrong branch, dirty differing set do not match', () => {
    expect(matchResultToRepo(result({ commit: null }), repo()).matched).toBe(false)
    expect(matchResultToRepo(result(), repo({ branch: 'feat' })).matched).toBe(false)
    expect(
      matchResultToRepo(
        result(),
        repo({ dirty: true, changedFiles: [{ path: 'src/b.ts', status: 'M' }] }),
      ).matched,
    ).toBe(false)
    // Dirty tree never matches in slice 1, even with the same path set:
    // paths do not bind file contents.
    expect(
      matchResultToRepo(
        result(),
        repo({ dirty: true, changedFiles: [{ path: 'src/a.ts', status: 'M' }] }),
      ).matched,
    ).toBe(false)
  })
})

describe('label pinning and downgrade (G4)', () => {
  const pin = createPin('Demo', result(), repo())
  test('manual ceiling is Agent reported', () => {
    expect(evidenceLabel({ result: result(), repo: null, pin: null })).toMatchObject({
      label: 'Agent reported',
      stale: false,
    })
    expect(evidenceLabel({ result: null, repo: repo(), pin: null }).label).toBe(
      'Simulated',
    )
  })
  test('match -> disconnect downgrades stale -> reconnect same HEAD restores', () => {
    expect(evidenceLabel({ result: result(), repo: repo(), pin }).label).toBe(
      'Repo matched',
    )
    expect(evidenceLabel({ result: result(), repo: null, pin })).toMatchObject({
      label: 'Agent reported',
      stale: true,
    })
    expect(evidenceLabel({ result: result(), repo: repo(), pin }).label).toBe(
      'Repo matched',
    )
  })
  test('HEAD move, branch switch, dirty set change all downgrade', () => {
    for (const moved of [
      repo({ head: 'b'.repeat(40) }),
      repo({ branch: 'feat' }),
      repo({ dirty: true, changedFiles: [{ path: 'src/a.ts', status: 'M' }] }),
      repo({ repoId: 'repo-2' }),
    ])
      expect(evidenceLabel({ result: result(), repo: moved, pin })).toMatchObject({
        label: 'Agent reported',
        stale: true,
      })
  })
  test('pin for another run never labels this run', () => {
    const other = result({ ctxId: 'ctx-87654321' })
    expect(evidenceLabel({ result: other, repo: repo(), pin }).label).toBe(
      'Agent reported',
    )
  })
})

describe('release evidence gate', () => {
  const base = {
    designApproved: true,
    buildDone: true,
    testsDone: true,
    checks: [true, true, true, true, true],
  }
  test('manual mode accepts Agent reported', () => {
    expect(deployReadiness(base).ready).toBe(true)
    expect(
      deployReadiness({
        ...base,
        evidence: { repoMatchRequired: false, label: 'Agent reported' },
      }).ready,
    ).toBe(true)
  })
  test('repo-match requirement (incl. after disconnect) requires current Repo matched', () => {
    expect(
      deployReadiness({
        ...base,
        evidence: { repoMatchRequired: true, label: 'Agent reported' },
      }).ready,
    ).toBe(false)
    expect(
      deployReadiness({
        ...base,
        evidence: { repoMatchRequired: true, label: 'Repo matched' },
      }).ready,
    ).toBe(true)
  })
})

describe('pin run identity', () => {
  test('new result same ctx does not inherit old pin', () => {
    const pin = createPin('Demo', result(), repo())
    const rerun = result({ importedAt: '2026-12-14T01:00:00.000Z' })
    expect(evidenceLabel({ result: rerun, repo: repo(), pin })).toMatchObject({
      label: 'Agent reported',
      stale: false,
    })
  })
})

describe('strict evidence mode (Dot PR#9 round 2)', () => {
  test('disconnect before any match stays strict', () => {
    // Connected with dirty/mismatched repo: strict entered, no pin.
    const strict = { project: 'Demo', resultId: resultId(result()) }
    expect(strictRequired(strict, 'Demo', result())).toBe(true)
  })
  test('strict entered before result import binds project', () => {
    const strict = { project: 'Demo', resultId: null }
    expect(strictRequired(strict, 'Demo', result())).toBe(true)
    expect(strictRequired(strict, 'Other', result())).toBe(false)
  })
  test('explicit manual mode (strict cleared) relaxes; unanchored other claim stays strict', () => {
    expect(strictRequired(null, 'Demo', result())).toBe(false)
    const strict = { project: 'Demo', resultId: resultId(result()) }
    const rerun = result({ importedAt: '2026-12-14T02:00:00.000Z' })
    // No export anchor for the replacement claim (Dot PR #55 P1):
    // strict does not relax on identity inequality alone.
    expect(strictRequired(strict, 'Demo', rerun)).toBe(true)
  })
})

describe('gate transitions (Dot PR#9 round 3)', () => {
  test('run change while connected is gated immediately, before refresh', () => {
    const strict = { project: 'Demo', resultId: resultId(result()) }
    const rerun = result({ importedAt: '2026-12-14T03:00:00.000Z' })
    expect(evidenceGateRequired({ connected: true, strict, project: 'Demo', result: rerun })).toBe(true)
    // After disconnect an unanchored replacement claim stays strict;
    // only an operator-exported new run or explicit manual relaxes.
    expect(evidenceGateRequired({ connected: false, strict, project: 'Demo', result: rerun })).toBe(true)
    expect(evidenceGateRequired({ connected: false, strict, project: 'Demo', result: result() })).toBe(true)
  })
})

describe('import while bridge active (Dot PR#9 round 4)', () => {
  test('import -> disconnect before observation stays blocked', () => {
    const rerun = result({ importedAt: '2026-12-14T04:00:00.000Z' })
    let strict = bindStrictOnContextChange({
      strict: { project: 'Demo', resultId: resultId(result()) },
      connected: true,
      project: 'Demo',
      result: rerun,
    })
    // Disconnect before any refresh/observation of the new run:
    expect(evidenceGateRequired({ connected: false, strict, project: 'Demo', result: rerun })).toBe(true)
    // Only explicit manual mode relaxes:
    strict = null
    expect(evidenceGateRequired({ connected: false, strict, project: 'Demo', result: rerun })).toBe(false)
  })
  test('import while disconnected does not bind strict', () => {
    expect(bindStrictOnContextChange({ strict: null, connected: false, project: 'Demo', result: result() })).toBeNull()
  })
})

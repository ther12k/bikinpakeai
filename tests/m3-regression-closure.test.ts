// PR #21 — M3 regression closure (Astra M3 review, G8/G9).
// Permanent fixtures for the highest-value risks of the expanded
// bridge authority, narrowly scoped (not a P3 sweep):
// - malformed/inconsistent GitHub counts -> incomplete/unknown,
//   never success (bridge pagination + summary + workspace validator)
// - combined verification + GitHub capability: synthetic credentials
//   absent from the EFFECTIVE child environments (verification child
//   prints its env; a PATH git shim dumps the env the bridge's git
//   subprocesses actually received), responses, and logs
// - disconnect/re-pair invalidation (no stale evidence resurrection)
// - freshness after snapshot restore (pin historical until recheck;
//   session evidence never in a snapshot)
// - superseded behavior beyond 20 entries (run history + pending
//   sync edit chain)
// - merge-commit diff semantics (first-parent, incl. evil merge)
// - multi-agent/multi-repo dogfood replay (examples/dogfood-m3)
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createBridge,
  observeGithub,
  readCommitDiff,
  readRepoState,
  validateVerifyCommands,
} from '../bridge/bridge'
import {
  evidenceLabel,
  matchResultToRepo,
  reconcilePin,
  type EvidencePin,
  type RepoState,
} from '../src/bridge-evidence'
import {
  githubEvidence,
  summarizeCi,
  validateGithubObservation,
  type GithubObservation,
} from '../src/github-observation'
import { buildHandoff, validateHandoff, validateResult } from '../src/handoff-contract'
import {
  applyProjectSnapshot,
  defaultStoredEntry,
  parseProjectSnapshot,
  REQUIRED_STATE_BASES,
  type StorageLike,
} from '../src/project-snapshot'
import {
  MemoryBackend,
  ProjectStoreImpl,
  markPendingSync,
  migrateV1Projects,
  readPendingSync,
  reconcileStoreToCache,
  syncProjectToStore,
} from '../src/project-store'
import {
  applyResultImport,
  resultExpiry,
  type ImportedResult,
} from '../src/result-import'
import { exportedRunRecordOf } from '../src/run-contract'
import { projectKey } from '../src/storage-keys'
import { locallyVerified } from '../src/verification'

const SHA = 'a'.repeat(40)
const ORIGIN = 'http://127.0.0.1:5173'

function makeRepo(files: Record<string, string> = { 'a.txt': 'hello\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-m3-'))
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content)
  git('add', '.')
  git('commit', '-m', 'init')
  const head = git('rev-parse', 'HEAD').stdout.trim()
  return { dir, git, head }
}

// --- Malformed GitHub counts --------------------------------------

describe('malformed total_count never becomes success', () => {
  const ok = { name: 'verify', status: 'completed', conclusion: 'success' }

  test('summarizeCi: malformed legacy total_count is incomplete/unknown', () => {
    for (const total_count of ['2', -1, 1.5, Number.NaN, null, undefined]) {
      const ci = summarizeCi([ok], { state: 'success', total_count })
      expect(ci.state).toBe('unknown')
      expect(ci.incomplete).toBe(true)
    }
    // State/count disagreement: failure reported with zero statuses
    // must not be dropped under passing check-runs.
    const dropped = summarizeCi([ok], { state: 'failure', total_count: 0 })
    expect(dropped.state).toBe('unknown')
    expect(dropped.incomplete).toBe(true)
    // The honest shapes still work: pending/0 = no legacy statuses.
    expect(summarizeCi([ok], { state: 'pending', total_count: 0 }).state).toBe('success')
    expect(summarizeCi([ok], { state: 'success', total_count: 0 }).state).toBe('success')
    expect(summarizeCi([ok], { state: 'pending', total_count: 0, statuses: [] }).state).toBe('success')
    // Absent (undefined) is the only "no legacy status" input.
    expect(summarizeCi([ok], undefined).state).toBe('success')
    expect(summarizeCi([ok]).state).toBe('success')
    // Present-but-invalid combined status (Dot PR #21 P2): null,
    // scalar, or array is malformed evidence, never absent — success
    // must not be minted from check-runs alone.
    for (const invalid of [null, 'success', 0, true, [], [{ state: 'success', total_count: 0 }]]) {
      const ci = summarizeCi([ok], invalid)
      expect(ci.state).toBe('unknown')
      expect(ci.incomplete).toBe(true)
    }
    // Missing state / inconsistent statuses list are malformed too.
    expect(summarizeCi([ok], { total_count: 0 }).state).toBe('unknown')
    expect(
      summarizeCi([ok], { state: 'pending', total_count: 0, statuses: [{}] }).state,
    ).toBe('unknown')
    expect(
      summarizeCi([ok], { state: 'success', total_count: 1, statuses: 'nope' }).state,
    ).toBe('unknown')
    // A real legacy failure still dominates.
    expect(summarizeCi([ok], { state: 'failure', total_count: 1 }).state).toBe('failure')
  })

  test('validateGithubObservation: inconsistent counts/state/checks rejected', () => {
    const base: GithubObservation = {
      repository: 'ther12k/bikinpakeai',
      defaultBranch: 'main',
      isPrivate: false,
      commit: SHA,
      localHead: SHA,
      localRemoteMatched: true,
      pullRequests: [],
      branches: [],
      ci: summarizeCi([ok]),
      observedAt: new Date().toISOString(),
    }
    expect(validateGithubObservation(base)).not.toBeNull()
    const withCi = (ci: GithubObservation['ci']) =>
      validateGithubObservation({ ...base, ci })
    // State disagrees with counts.
    expect(withCi({ ...base.ci, state: 'failure' })).toBeNull()
    expect(withCi({ ...base.ci, state: 'pending' })).toBeNull()
    expect(withCi({ ...base.ci, state: 'unknown' })).toBeNull()
    expect(withCi({ ...base.ci, state: 'missing' })).toBeNull()
    // Visible failure hidden under passed=total counts.
    expect(
      withCi({
        ...base.ci,
        checks: [{ name: 'verify', state: 'failure' }],
      }),
    ).toBeNull()
    // Counts do not sum to total.
    expect(withCi({ ...base.ci, total: 2 })).toBeNull()
    // Non-empty total, empty visible list.
    expect(withCi({ ...base.ci, checks: [] })).toBeNull()
    // Incomplete success (already guarded, kept as regression).
    expect(withCi({ ...base.ci, incomplete: true })).toBeNull()
  })

  test('bridge pagination: malformed/changing/short total_count is incomplete', async () => {
    const { dir, git, head } = makeRepo()
    git('remote', 'add', 'origin', 'https://github.com/ther12k/bikinpakeai.git')
    try {
      const fetchWith = (
        checkRuns: (page: number) => unknown,
        status: unknown = { state: 'pending', total_count: 0 },
      ) =>
        (async (input: string | URL | Request) => {
          const url = String(input)
          const json = (body: unknown) =>
            new Response(JSON.stringify(body), { status: 200 })
          if (url.endsWith('/repos/ther12k/bikinpakeai'))
            return json({ full_name: 'ther12k/bikinpakeai', default_branch: 'main', private: false })
          if (url.endsWith(`/commits/${head}`)) return json({ sha: head })
          if (url.includes('/pulls') || url.includes('/branches-where-head'))
            return json([])
          if (url.includes('/check-runs')) {
            const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1)
            return json(checkRuns(page))
          }
          if (url.endsWith('/status')) return json(status)
          return json({}, 404)
        }) as typeof fetch
      const run = { name: 'verify', status: 'completed', conclusion: 'success' }
      const cases: [string, (page: number) => unknown][] = [
        ['missing total_count', () => ({ check_runs: [run] })],
        ['string total_count', () => ({ total_count: '1', check_runs: [run] })],
        ['negative total_count', () => ({ total_count: -1, check_runs: [run] })],
        ['fractional total_count', () => ({ total_count: 1.5, check_runs: [run] })],
        ['null total_count', () => ({ total_count: null, check_runs: [run] })],
        ['total smaller than returned', () => ({ total_count: 0, check_runs: [run] })],
        ['check_runs not an array', () => ({ total_count: 1, check_runs: 'nope' })],
        ['empty page before total reached', () => ({ total_count: 5, check_runs: [] })],
        [
          'total changes between pages',
          (page) =>
            page === 1
              ? { total_count: 150, check_runs: Array.from({ length: 100 }, () => run) }
              : { total_count: 100, check_runs: Array.from({ length: 50 }, () => run) },
        ],
      ]
      for (const [name, checkRuns] of cases) {
        const result = await observeGithub(
          dir, 'ther12k/bikinpakeai', 'synthetic-token', fetchWith(checkRuns),
        )
        expect(result.ci.incomplete, name).toBe(true)
        expect(result.ci.state, name).not.toBe('success')
        expect(validateGithubObservation(result), name).not.toBeNull()
      }
      // Malformed legacy status through the bridge path too.
      const legacy = await observeGithub(
        dir, 'ther12k/bikinpakeai', 'synthetic-token',
        fetchWith(
          () => ({ total_count: 1, check_runs: [run] }),
          { state: 'failure', total_count: 'many' },
        ),
      )
      expect(legacy.ci.incomplete).toBe(true)
      expect(legacy.ci.state).toBe('unknown')
      // Combined-status boundary (Dot PR #21 P2): non-object/null
      // status payloads end-to-end are incomplete/unknown, never
      // normalized to absent under passing check-runs.
      for (const status of [null, 'success', 42, true, []]) {
        const result = await observeGithub(
          dir, 'ther12k/bikinpakeai', 'synthetic-token',
          fetchWith(() => ({ total_count: 1, check_runs: [run] }), status),
        )
        expect(result.ci.incomplete).toBe(true)
        expect(result.ci.state).toBe('unknown')
        expect(validateGithubObservation(result)).not.toBeNull()
      }
      // Zero-count honest combined status end-to-end still succeeds.
      const zeroCount = await observeGithub(
        dir, 'ther12k/bikinpakeai', 'synthetic-token',
        fetchWith(
          () => ({ total_count: 1, check_runs: [run] }),
          { state: 'pending', total_count: 0, statuses: [] },
        ),
      )
      expect(zeroCount.ci.state).toBe('success')
      expect(zeroCount.ci.incomplete).toBe(false)
      // Pagination instability (Dot P3): duplicate run ids across
      // pages (page shift) are incomplete even with stable total.
      const dup = await observeGithub(
        dir, 'ther12k/bikinpakeai', 'synthetic-token',
        fetchWith((page) =>
          page === 1
            ? {
                total_count: 101,
                check_runs: Array.from({ length: 100 }, (_, i) => ({ ...run, id: i + 1 })),
              }
            : { total_count: 101, check_runs: [{ ...run, id: 100 }] },
        ),
      )
      expect(dup.ci.incomplete).toBe(true)
      expect(dup.ci.state).not.toBe('success')
      // Honest complete pagination still succeeds.
      const honest = await observeGithub(
        dir, 'ther12k/bikinpakeai', 'synthetic-token',
        fetchWith(() => ({ total_count: 1, check_runs: [run] })),
      )
      expect(honest.ci.state).toBe('success')
      expect(honest.ci.incomplete).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

// --- Combined capability credential isolation ----------------------

describe('verify + GitHub combined: synthetic credentials reach no child', () => {
  test('effective env of verification child and git subprocesses is scrubbed', async () => {
    const { dir, git, head } = makeRepo()
    git('remote', 'add', 'origin', 'https://github.com/ther12k/bikinpakeai.git')
    const shimDir = mkdtempSync(join(tmpdir(), 'bikinpakeai-gitshim-'))
    const envDump = join(shimDir, 'git-env.txt')
    const realGit = spawnSync('sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).stdout.trim()
    // PATH shim: dumps the environment the bridge's git child
    // actually received, then delegates to the real git. This
    // asserts the effective child env directly, not source text.
    writeFileSync(
      join(shimDir, 'git'),
      `#!/bin/sh\nenv >> ${envDump}\necho --- >> ${envDump}\nexec ${realGit} "$@"\n`,
    )
    chmodSync(join(shimDir, 'git'), 0o755)

    const secrets = {
      BIKINPAKEAI_GITHUB_TOKEN: 'synthetic-github-token-pr21',
      OPENAI_API_KEY: 'synthetic-openai-key-pr21',
      ANTHROPIC_API_KEY: 'synthetic-anthropic-key-pr21',
      AWS_SECRET_ACCESS_KEY: 'synthetic-aws-secret-pr21',
    }
    const savedEnv = { ...process.env }
    Object.assign(process.env, secrets)
    process.env.PATH = `${shimDir}:${savedEnv.PATH ?? ''}`
    const logs: string[] = []
    const authHeaders: (string | null)[] = []
    const fakeGithub = (async (input: string | URL | Request, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get('authorization'))
      const url = String(input)
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url.endsWith('/repos/ther12k/bikinpakeai'))
        return json({ full_name: 'ther12k/bikinpakeai', default_branch: 'main', private: false })
      if (url.endsWith(`/commits/${head}`)) return json({ sha: head })
      if (url.includes('/pulls') || url.includes('/branches-where-head')) return json([])
      if (url.includes('/check-runs'))
        return json({ total_count: 1, check_runs: [{ name: 'verify', status: 'completed', conclusion: 'success' }] })
      if (url.endsWith('/status')) return json({ state: 'pending', total_count: 0 })
      return json({}, 404)
    }) as typeof fetch
    const envPrint =
      'console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).sort())))'
    let bridge: ReturnType<typeof createBridge> | null = null
    try {
      bridge = createBridge({
        repo: dir,
        port: 0,
        pairingCode: '123456',
        allowVerifyTrustedRepo: true,
        verifyCommands: [['bun', '-e', envPrint]],
        githubRepo: 'ther12k/bikinpakeai',
        githubToken: secrets.BIKINPAKEAI_GITHUB_TOKEN,
        githubFetch: fakeGithub,
        log: (line) => logs.push(line),
      })
      const base = `http://127.0.0.1:${bridge.server.port}`
      const pair = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '123456' }),
      })
      const { token, repo } = await pair.json()
      expect(repo.capabilities.verify).toBe(true)
      expect(repo.capabilities.githubReadonly).toBe(true)
      const auth = { origin: ORIGIN, 'content-type': 'application/json', authorization: `Bearer ${token}` }

      // GitHub observation while verification is also enabled.
      const gh = await fetch(`${base}/api/github/observe`, {
        method: 'POST', headers: auth, body: '{}',
      })
      const ghText = await gh.text()
      expect(gh.status).toBe(200)
      expect(JSON.parse(ghText).observation.ci.state).toBe('success')
      // The token's ONLY appearance: Authorization to api.github.com.
      expect(authHeaders.length).toBeGreaterThan(0)
      for (const h of authHeaders)
        expect(h).toBe(`Bearer ${secrets.BIKINPAKEAI_GITHUB_TOKEN}`)

      // Verification child prints its effective environment.
      const commandId = validateVerifyCommands([['bun', '-e', envPrint]])[0].id
      const verify = await fetch(`${base}/api/verify/run`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          confirmed: true,
          commandId,
          runId: 'run-123e4567-e89b-42d3-a456-426614174000',
          ctxId: 'ctx-pr21',
          specDigest: `sha256:${'a'.repeat(64)}`,
          handoffDigest: `sha256:${'b'.repeat(64)}`,
          expectedRepoId: repo.repoId,
          expectedHead: repo.head,
        }),
      })
      const verifyText = await verify.text()
      expect(verify.status).toBe(200)
      const record = JSON.parse(verifyText).verification
      expect(record.outcome).toBe('passed')
      const childEnv = JSON.parse(record.output.trim()) as Record<string, string>
      for (const key of Object.keys(secrets)) expect(childEnv[key]).toBeUndefined()
      expect(childEnv.BIKINPAKEAI_VERIFY).toBe('1')

      // Git subprocess env (pair/state/observe/verify all shell out
      // to git through the shim): no secret key or value anywhere.
      const dump = readFileSync(envDump, 'utf8')
      expect(dump.length).toBeGreaterThan(0)
      for (const [key, value] of Object.entries(secrets)) {
        expect(dump).not.toContain(key)
        expect(dump).not.toContain(value)
        expect(ghText).not.toContain(value)
        expect(verifyText).not.toContain(value)
        expect(logs.join('\n')).not.toContain(value)
      }
      expect(dump).toContain('GIT_TERMINAL_PROMPT=0')
    } finally {
      bridge?.stop()
      process.env = savedEnv
      rmSync(dir, { recursive: true, force: true })
      rmSync(shimDir, { recursive: true, force: true })
    }
  }, 60_000)
})

// --- Disconnect / re-pair invalidation -----------------------------

describe('disconnect/re-pair: no stale evidence resurrection', () => {
  test('bridge token dies terminally; re-pair needs a new bridge process', async () => {
    const { dir } = makeRepo()
    const pairWith = async (base: string) => {
      const res = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '123456' }),
      })
      return { res, body: await res.json() }
    }
    const first = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
    try {
      const base = `http://127.0.0.1:${first.server.port}`
      const { body } = await pairWith(base)
      const auth = { origin: ORIGIN, authorization: `Bearer ${body.token}` }
      expect((await fetch(`${base}/api/repo/state`, { headers: auth })).status).toBe(200)
      const disc = await fetch(`${base}/api/disconnect`, { method: 'POST', headers: auth })
      expect(disc.status).toBe(200)
      // Old token is dead for every endpoint...
      expect((await fetch(`${base}/api/repo/state`, { headers: auth })).status).toBe(401)
      expect(
        (await fetch(`${base}/api/github/observe`, { method: 'POST', headers: auth, body: '{}' })).status,
      ).toBe(401)
      // ...and the same bridge process never mints a second token.
      const repair = await pairWith(base)
      expect(repair.res.status).toBe(409)
      expect(repair.body.token).toBeUndefined()
    } finally {
      first.stop()
    }
    // A restarted bridge pairs fresh and carries no prior evidence:
    // state is a plain repo observation, nothing session-minted.
    const second = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
    try {
      const base = `http://127.0.0.1:${second.server.port}`
      const { res, body } = await pairWith(base)
      expect(res.status).toBe(200)
      expect(body.repo.capabilities.verify).toBe(false)
      expect(body.repo.capabilities.githubReadonly).toBe(false)
      expect(JSON.stringify(body)).not.toContain('verification')
      expect(JSON.stringify(body)).not.toContain('observation')
    } finally {
      second.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  test('workspace judgments: disconnected session evidence is never current', () => {
    // Pure-logic half of the UI clearing (connect/disconnect clear
    // verification + GitHub observation state in BridgePanel): with
    // no connected repo / no observation, nothing reads current.
    expect(githubEvidence(null, SHA).current).toBe(false)
    expect(
      locallyVerified({
        record: null, repo: null, result: null, activeRun: null,
      }).verified,
    ).toBe(false)
  })
})

// --- Freshness after snapshot restore ------------------------------

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>()
  get length() { return this.map.size }
  key(index: number) { return [...this.map.keys()][index] ?? null }
  getItem(key: string) { return this.map.get(key) ?? null }
  setItem(key: string, value: string) { this.map.set(key, value) }
  removeItem(key: string) { this.map.delete(key) }
}

const handoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic' as const,
  agent: 'Pi',
  branch: 'main',
  stack: ['React + Vite'],
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'], requirements: [], flows: [], scope: [] },
  boardTasks: [{
    id: 'task-1', number: 1, title: 'Build booking flow',
    description: 'Service, schedule, details, confirm.', status: 'todo' as const,
    priority: 'High' as const, area: 'Development', assignee: 'agent' as const,
    checklist: [{ id: 'a', text: 'Booking form validates input', done: false }],
  }],
  implementationTasks: [{ name: 'Set up project', done: true }],
  screens: [{ id: 'home', name: 'Landing / Home', kind: 'home' }],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' },
  exportedAt: new Date('2026-12-15T00:00:00.000Z'),
  baseCommit: 'b'.repeat(40),
  repositoryId: 'repo-1',
}

function importedFor(runId: string): { handoff: ReturnType<typeof buildHandoff>; result: ImportedResult } {
  const handoff = buildHandoff({ ...handoffInput, runId })
  const applied = applyResultImport({
    text: JSON.stringify({
      kind: 'bikinpakeai-result', schemaVersion: 3, ctxId: handoff.ctxId,
      run: {
        runId, specDigest: handoff.run.specDigest,
        handoffDigest: handoff.run.handoffDigest,
        baseCommit: handoff.run.baseCommit, headCommit: SHA,
      },
      project: { name: 'Klinik Gigi' }, agent: { name: 'Pi' },
      status: 'completed', summary: 'Done.',
      tasks: [{ id: 'task-1', status: 'done' }],
      changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
      commit: { sha: SHA, branch: 'main' },
      verification: [{ command: 'bun test', status: 'passed' }],
      artifacts: [], notes: [],
    }),
    expectedCtxId: handoff.ctxId,
    expectedSpecDigest: handoff.run.specDigest,
    expectedRunId: runId,
    expectedHandoffDigest: handoff.run.handoffDigest,
    expectedBaseCommit: handoff.run.baseCommit,
    projectName: 'Klinik Gigi',
    boardTaskIds: ['task-1'],
    implementation: [true],
    importedAt: new Date('2026-12-15T01:00:00.000Z'),
  })
  if (!applied.ok) throw new Error(applied.errors.join('; '))
  return { handoff, result: applied.value.result }
}

const repoState = (over: Partial<RepoState> = {}): RepoState => ({
  repoName: 'demo', repoId: 'repo-1', branch: 'main', head: SHA,
  dirty: false, changedFiles: [],
  observedAt: '2026-12-15T02:00:00.000Z', ...over,
})

describe('freshness after snapshot restore', () => {
  test('restored pin is historical/partial until a live recheck re-earns it', () => {
    const { handoff, result } = importedFor('run-11111111-2222-4333-8444-555555555555')
    const record = exportedRunRecordOf(handoff)
    const diff = {
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0, binary: false }],
      totalFiles: 1, additions: 1, deletions: 0, truncated: false,
      paths: ['src/a.ts'], commit: SHA,
      baseCommit: 'b'.repeat(40), baseKind: 'range' as const,
    }
    const earned = reconcilePin({
      pin: null, project: 'Klinik Gigi', result, repo: repoState(),
      expected: { runId: record.runId, baseCommit: record.baseCommit, repositoryId: 'repo-1' },
      observedDiff: diff,
    })!
    expect(earned.binding).toBe('full')
    expect(earned.pathVerification).toBe('complete')

    // Snapshot carrying the full pin + strict mode + result.
    const name = 'Klinik Gigi'
    const state: Record<string, unknown> = {}
    for (const base of REQUIRED_STATE_BASES)
      state[projectKey(base, name)] = defaultStoredEntry(base)
    state[projectKey('evidence-pin', name)] = earned
    state[projectKey('evidence-strict', name)] = {
      project: name, resultId: earned.resultId,
    }
    state[projectKey('imported-result', name)] = result
    state[projectKey('handoff-run', name)] = record
    const snapshot = parseProjectSnapshot(JSON.stringify({
      app: 'bikinpakeai', schemaVersion: 1,
      exportedAt: '2026-12-15T03:00:00.000Z',
      project: { name, template: 'clinic' }, state,
    }))
    // Session evidence has no snapshot key at all: a snapshot
    // smuggling verification/GitHub/token entries is refused.
    for (const smuggled of ['verification', 'github-observation', 'bridge-token']) {
      expect(() =>
        parseProjectSnapshot(JSON.stringify({
          app: 'bikinpakeai', schemaVersion: 1,
          exportedAt: '2026-12-15T03:00:00.000Z',
          project: { name, template: 'clinic' },
          state: { ...state, [projectKey(smuggled, name)]: { outcome: 'passed' } },
        })),
      ).toThrow('unexpected state key')
    }

    const storage = new MemoryStorage()
    applyProjectSnapshot(storage, snapshot)
    const restoredPin = JSON.parse(
      storage.getItem(`studio-v1:${projectKey('evidence-pin', name)}`)!,
    ) as EvidencePin
    // Downgraded on restore: no fresh/full claim survives.
    expect(restoredPin.binding).toBe('partial')
    expect(restoredPin.pathVerification).toBeUndefined()
    // Disconnected after restore: label is stale Agent reported,
    // strict gate still applies (checked via label + strict record).
    const disconnected = evidenceLabel({
      result, repo: null, pin: restoredPin, activeRun: record,
    })
    expect(disconnected.label).toBe('Agent reported')
    expect(disconnected.stale).toBe(true)
    // Reconnected to the same repo/head before any diff recheck:
    // at most partial/historical, never full.
    const reconnected = evidenceLabel({
      result, repo: repoState(), pin: restoredPin, activeRun: record,
    })
    expect(reconnected.binding).not.toBe('full')
    expect(reconnected.bindingNote).toContain('historical')
    // Live recheck against the observed run diff re-earns full.
    const rechecked = reconcilePin({
      pin: restoredPin, project: name, result, repo: repoState(),
      expected: { runId: record.runId, baseCommit: record.baseCommit, repositoryId: 'repo-1' },
      observedDiff: diff,
    })!
    expect(rechecked.binding).toBe('full')
    expect(rechecked.pathVerification).toBe('complete')
    expect(
      evidenceLabel({ result, repo: repoState(), pin: rechecked, activeRun: record }).binding,
    ).toBe('full')
  })
})

// --- Superseded beyond 20 entries ----------------------------------

describe('superseded behavior beyond 20 entries', () => {
  test('run #1 result stays superseded history against active run #25', () => {
    const runId = (n: number) =>
      `run-${String(n).padStart(8, '0')}-2222-4333-8444-555555555555`
    const first = importedFor(runId(1))
    let active = exportedRunRecordOf(first.handoff)
    for (let n = 2; n <= 25; n++)
      active = exportedRunRecordOf(buildHandoff({ ...handoffInput, runId: runId(n) }))
    expect(resultExpiry(first.result, first.handoff.ctxId, active)).toBe('superseded-run')
    const label = evidenceLabel({
      result: first.result, repo: repoState(), pin: null, activeRun: active,
    })
    expect(label.label).toBe('Agent reported')
    expect(label.stale).toBe(true)
    const match = matchResultToRepo(first.result, repoState(), {
      runId: active.runId, baseCommit: active.baseCommit, repositoryId: 'repo-1',
    }, null)
    expect(match.matched).toBe(false)
    expect(match.reasons.join(' ')).toContain('superseded')
  })

  test('pending-sync chain with >20 edits during a save settles, not conflicts', async () => {
    const storage = new MemoryStorage()
    const set = (key: string, value: unknown) =>
      storage.setItem(`studio-v1:${key}`, JSON.stringify(value))
    set('projects', ['demo'])
    set('active-project', 'demo')
    set('project-templates', { demo: 'blank' })
    for (const base of REQUIRED_STATE_BASES)
      set(projectKey(base, 'demo'), defaultStoredEntry(base))
    const backend = new MemoryBackend()
    let hook: (() => void) | null = null
    const hooked = {
      get: (s: never, k: string) => backend.get(s, k),
      all: (s: never) => backend.all(s),
      putMany: async (...args: Parameters<MemoryBackend['putMany']>) => { const r = await backend.putMany(...args); hook?.(); hook = null; return r },
      deleteMany: (e: never) => backend.deleteMany(e),
    }
    const store = new ProjectStoreImpl(hooked as never)
    await migrateV1Projects(storage, store)
    await syncProjectToStore(storage, 'demo', 'blank', store)
    // Edit chain starts; the save captures its first revision, then
    // 25 more edits land while the save is in flight — beyond the
    // 20-entry superseded list cap.
    set(projectKey('branch', 'demo'), 'edit-1')
    set(projectKey('branches', 'demo'), ['edit-1'])
    markPendingSync(storage, 'demo')
    hook = () => {
      for (let n = 2; n <= 26; n++) {
        set(projectKey('branch', 'demo'), `edit-${n}`)
        set(projectKey('branches', 'demo'), [`edit-${n}`])
        markPendingSync(storage, 'demo')
      }
    }
    await syncProjectToStore(storage, 'demo', 'blank', store)
    const pending = readPendingSync(storage, 'demo')
    expect(pending).not.toBeNull()
    expect(pending!.superseded.length).toBeLessThanOrEqual(20)
    // Boot recovery: sequential edit recovered, no false conflict clone.
    const report = await reconcileStoreToCache(storage, store)
    expect(report.conflicts).toEqual([])
    expect(report.recovered).toEqual(['demo'])
    const [summary] = await store.list()
    expect((await store.load(summary.projectId))!.state['branch']).toBe('edit-26')
    expect(readPendingSync(storage, 'demo')).toBeNull()
  }, 60_000)
})

// --- Merge-commit diff semantics -----------------------------------

describe('merge-commit diff semantics', () => {
  test('single-commit merge diff is first-parent; evil merge cannot hide', () => {
    const { dir, git } = makeRepo({ 'a.txt': 'base\n' })
    try {
      const base = git('rev-parse', 'HEAD').stdout.trim()
      git('checkout', '-qb', 'feature')
      writeFileSync(join(dir, 'feature.txt'), 'feature\n')
      git('add', '.')
      git('commit', '-qm', 'feature work')
      const featureHead = git('rev-parse', 'HEAD').stdout.trim()
      git('checkout', '-q', 'main')
      writeFileSync(join(dir, 'main.txt'), 'main\n')
      git('add', '.')
      git('commit', '-qm', 'main work')
      const mainHead = git('rev-parse', 'HEAD').stdout.trim()
      git('merge', '-q', '--no-ff', 'feature', '-m', 'merge feature')
      const merge = git('rev-parse', 'HEAD').stdout.trim()

      // Legacy single-commit: first-parent diff = what the merge
      // brought to main (feature.txt), not empty, not main.txt.
      const single = readCommitDiff(dir, merge)
      expect(single.diff.baseKind).toBe('single-commit')
      expect(single.diff.paths).toEqual(['feature.txt'])
      // v3 range from the pre-branch base sees both sides' work.
      const range = readCommitDiff(dir, merge, base)
      expect(range.diff.paths?.sort()).toEqual(['feature.txt', 'main.txt'])
      // Range from feature head sees only main-side work.
      expect(readCommitDiff(dir, merge, featureHead).diff.paths).toEqual(['main.txt'])
      expect(mainHead).not.toBe(merge)

      // Evil merge: conflict resolution introduces a change present
      // in neither parent. First-parent diff must expose it.
      git('checkout', '-qb', 'evil', base)
      writeFileSync(join(dir, 'a.txt'), 'evil side\n')
      git('add', '.')
      git('commit', '-qm', 'evil side')
      git('checkout', '-q', 'main')
      writeFileSync(join(dir, 'a.txt'), 'main side\n')
      git('add', '.')
      git('commit', '-qm', 'main side')
      const conflict = git('merge', '--no-ff', 'evil', '-m', 'merge evil')
      expect(conflict.status).not.toBe(0) // conflict expected
      writeFileSync(join(dir, 'a.txt'), 'resolved with extra change\n')
      writeFileSync(join(dir, 'sneaky.txt'), 'not in either parent\n')
      git('add', '.')
      git('commit', '-qm', 'merge evil resolved')
      const evilMerge = git('rev-parse', 'HEAD').stdout.trim()
      const evilDiff = readCommitDiff(dir, evilMerge)
      expect(evilDiff.diff.paths?.sort()).toEqual(['a.txt', 'sneaky.txt'])
      // A legacy result claiming no changed files for this merge
      // cannot match: observed set is non-empty.
      expect(evilDiff.diff.totalFiles).toBe(2)
      // Root commit still diffs against the empty tree via show.
      expect(readCommitDiff(dir, base).diff.paths).toEqual(['a.txt'])
      expect(readRepoState(dir).head).toBe(evilMerge)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

// --- Multi-agent / multi-repo dogfood replay (G9) ------------------

describe('dogfood-m3 artifacts replay', () => {
  const read = (name: string) =>
    readFileSync(new URL(`../examples/dogfood-m3/${name}`, import.meta.url), 'utf8')
  const readJson = (name: string) => JSON.parse(read(name))

  test('two agent families, two materially different repos, M3 workflow', () => {
    const results = readJson('results.json')
    expect(results.scenarios).toHaveLength(2)
    const agents = new Set(results.scenarios.map((s: any) => s.agent))
    const repos = new Set(results.scenarios.map((s: any) => s.repository))
    expect(agents.size).toBeGreaterThanOrEqual(2)
    expect(repos.size).toBeGreaterThanOrEqual(2)
    for (const scenario of results.scenarios) {
      expect(scenario.pass).toBe(true)
      // Honest execution labels are mandatory, never implied users.
      expect(typeof scenario.agentExecution).toBe('string')
      expect(scenario.agentExecution.length).toBeGreaterThan(10)
      const handoff = validateHandoff(readJson(scenario.handoff))
      expect(handoff.ok, scenario.handoff).toBe(true)
      const result = validateResult(readJson(scenario.result))
      expect(result.ok, scenario.result).toBe(true)
      if (!handoff.ok || !result.ok) continue
      expect(handoff.value.schemaVersion).toBe(3)
      expect(result.value.schemaVersion).toBe(3)
      if (handoff.value.schemaVersion !== 3 || result.value.schemaVersion !== 3)
        continue
      // Run binding echoed exactly; head/base match recorded commits.
      expect(result.value.run.runId).toBe(handoff.value.run.runId)
      expect(result.value.run.specDigest).toBe(handoff.value.run.specDigest)
      expect(result.value.run.handoffDigest).toBe(handoff.value.run.handoffDigest)
      expect(result.value.run.baseCommit).toBe(scenario.baseCommit)
      expect(result.value.run.headCommit).toBe(scenario.headCommit)
      expect(result.value.agent.name).toBe(scenario.agent)
      expect(result.value.changedFiles.map((f) => f.path).sort()).toEqual(
        [...scenario.changedFiles].sort(),
      )
      // Bridge-minted verification record (historical copy): passed,
      // bound to the same run/head. It is replayed as documentation,
      // never imported as live evidence.
      const verification = readJson(scenario.verification)
      expect(verification.outcome).toBe('passed')
      expect(verification.runId).toBe(handoff.value.run.runId)
      expect(verification.head).toBe(scenario.headCommit)
      expect(verification.ctxId).toBe(handoff.value.ctxId)
    }
    // Real GitHub observation of this repo (operator token via env,
    // read-only): shape-valid, CI success at the recorded commit.
    const github = readJson('github-observation.json')
    expect(validateGithubObservation(github)).not.toBeNull()
    expect(github.repository).toBe('ther12k/bikinpakeai')
    expect(github.commit).toBe(results.githubObservation.commit)
    expect(github.ci.state).toBe('success')
    expect(github.ci.incomplete).toBe(false)
    // No credential material in any committed artifact.
    for (const name of [
      'results.json', 'github-observation.json',
      ...results.scenarios.flatMap((s: any) => [s.handoff, s.result, s.verification]),
    ]) {
      const text = read(name)
      expect(text).not.toContain('ghp_')
      expect(text).not.toContain('github_pat_')
      expect(text).not.toContain('BIKINPAKEAI_GITHUB_TOKEN=')
    }
  })
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge, observeGithub } from '../bridge/bridge'
import {
  githubEvidence,
  parseGithubRemote,
  parseGithubRepoSlug,
  summarizeCi,
  validateGithubObservation,
  type GithubObservation,
} from '../src/github-observation'

const SHA = 'a'.repeat(40)

describe('slug + remote parsing', () => {
  test('explicit owner/name only', () => {
    expect(parseGithubRepoSlug('ther12k/bikinpakeai')).toBe('ther12k/bikinpakeai')
    expect(parseGithubRepoSlug('https://github.com/ther12k/bikinpakeai')).toBeNull()
    expect(parseGithubRepoSlug('../etc')).toBeNull()
    expect(parseGithubRepoSlug('owner/name/extra')).toBeNull()
    expect(parseGithubRepoSlug('owner/..')).toBeNull()
    expect(parseGithubRepoSlug('')).toBeNull()
  })
  test('github.com remotes only, never guessed', () => {
    expect(parseGithubRemote('https://github.com/ther12k/bikinpakeai.git')).toBe('ther12k/bikinpakeai')
    expect(parseGithubRemote('git@github.com:ther12k/bikinpakeai.git')).toBe('ther12k/bikinpakeai')
    expect(parseGithubRemote('ssh://git@github.com/ther12k/bikinpakeai')).toBe('ther12k/bikinpakeai')
    expect(parseGithubRemote('https://gitlab.com/ther12k/bikinpakeai')).toBeNull()
    expect(parseGithubRemote('https://github.com.evil.example/ther12k/bikinpakeai')).toBeNull()
  })
})

describe('CI summary honesty', () => {
  const run = (status: string, conclusion: string | null, name = 'verify') =>
    ({ name, status, conclusion })
  test('missing checks never count as passed', () => {
    expect(summarizeCi([]).state).toBe('missing')
    expect(summarizeCi([], { state: 'pending', total_count: 0 }).state).toBe('missing')
  })
  test('success only when every check passed', () => {
    expect(summarizeCi([run('completed', 'success')]).state).toBe('success')
    expect(summarizeCi([run('completed', 'success'), run('in_progress', null)]).state).toBe('pending')
    expect(summarizeCi([run('completed', 'success'), run('completed', 'cancelled')]).state).toBe('cancelled')
    expect(summarizeCi([run('completed', 'success'), run('completed', 'weird')]).state).toBe('unknown')
  })
  test('failure dominates pending', () => {
    const ci = summarizeCi([run('completed', 'failure'), run('queued', null)])
    expect(ci.state).toBe('failure')
    expect(ci.failed).toBe(1)
    expect(ci.pending).toBe(1)
  })
  test('skipped/neutral never pass; incomplete never succeeds', () => {
    expect(summarizeCi([run('completed', 'skipped')]).state).toBe('unknown')
    expect(summarizeCi([run('completed', 'neutral')]).state).toBe('unknown')
    expect(summarizeCi([run('completed', 'success')], null, true).state).toBe('unknown')
    expect(summarizeCi([], null, true).state).toBe('unknown')
  })
  test('legacy combined status counts, error is failure', () => {
    expect(summarizeCi([], { state: 'error', total_count: 2 }).state).toBe('failure')
    expect(summarizeCi([run('completed', 'success')], { state: 'pending', total_count: 1 }).state).toBe('pending')
  })
})

const obs = (over: Partial<GithubObservation> = {}): GithubObservation => ({
  repository: 'ther12k/bikinpakeai',
  defaultBranch: 'main',
  isPrivate: false,
  commit: SHA,
  localHead: SHA,
  localRemoteMatched: true,
  pullRequests: [{ number: 20, state: 'open' }],
  branches: ['feat/github-readonly'],
  ci: summarizeCi([{ name: 'verify', status: 'completed', conclusion: 'success' }]),
  observedAt: new Date().toISOString(),
  ...over,
})

describe('observation validation + evidence downgrade', () => {
  test('valid observation passes; forged success rejected', () => {
    expect(validateGithubObservation(obs())).not.toBeNull()
    const forged = obs({ ci: { ...summarizeCi([]), state: 'success' } })
    expect(validateGithubObservation(forged)).toBeNull()
    expect(validateGithubObservation({ ...obs(), commit: 'xyz' })).toBeNull()
    expect(validateGithubObservation(null)).toBeNull()
  })
  test('current only for exact head, fresh, matched remote', () => {
    expect(githubEvidence(obs(), SHA).current).toBe(true)
    expect(githubEvidence(obs(), 'b'.repeat(40)).current).toBe(false)
    const old = obs({ observedAt: new Date(Date.now() - 16 * 60_000).toISOString() })
    expect(githubEvidence(old, SHA).label).toContain('stale')
    expect(githubEvidence(obs({ localRemoteMatched: false }), SHA).current).toBe(false)
    expect(githubEvidence(null, SHA).label).toBe('Not observed')
  })
})

// --- Bridge integration with a fake api.github.com -----------------

let dir: string
let head: string
const TOKEN = 'ghp_TESTTOKEN_never_leak_me'
const calls: { url: string; method: string; auth: string | null }[] = []

const fakeGithub = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  calls.push({
    url,
    method: init?.method ?? 'GET',
    auth: new Headers(init?.headers).get('authorization'),
  })
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  if (url.endsWith('/repos/ther12k/bikinpakeai'))
    return json({ full_name: 'ther12k/bikinpakeai', default_branch: 'main', private: false })
  if (url.endsWith(`/commits/${head}`)) return json({ sha: head })
  if (url.includes('/pulls')) return json([{ number: 20, state: 'open' }])
  if (url.includes('/branches-where-head')) return json([{ name: 'feat/github-readonly' }])
  if (url.includes('/check-runs'))
    return json({ total_count: 1, check_runs: [{ name: 'verify', status: 'completed', conclusion: 'success' }] })
  if (url.endsWith('/status')) return json({ state: 'success', total_count: 0 })
  return json({ message: `nope ${TOKEN}` }, 404)
}) as typeof fetch

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-github-'))
  const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('remote', 'add', 'origin', 'https://github.com/ther12k/bikinpakeai.git')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.')
  git('commit', '-m', 'init')
  head = git('rev-parse', 'HEAD').stdout.trim()
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('bridge GitHub observation', () => {
  test('GET-only fixed host, exact commit, token never in result', async () => {
    calls.length = 0
    const result = await observeGithub(dir, 'ther12k/bikinpakeai', TOKEN, fakeGithub)
    expect(result.commit).toBe(head)
    expect(result.localRemoteMatched).toBe(true)
    expect(result.ci.state).toBe('success')
    expect(result.pullRequests).toEqual([{ number: 20, state: 'open' }])
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(calls.length).toBe(6)
    expect(result.branches).toEqual(['feat/github-readonly'])
    for (const call of calls) {
      expect(call.method).toBe('GET')
      expect(call.url.startsWith('https://api.github.com/repos/ther12k/bikinpakeai')).toBe(true)
      expect(call.auth).toBe(`Bearer ${TOKEN}`)
    }
  })

  test('mismatched local remote refuses before any request', async () => {
    calls.length = 0
    await expect(
      observeGithub(dir, 'someone/else', TOKEN, fakeGithub),
    ).rejects.toThrow('does not match')
    expect(calls.length).toBe(0)
  })

  test('GitHub error body (and token in it) never echoed', async () => {
    const failing = (async () =>
      new Response(JSON.stringify({ message: `bad ${TOKEN}` }), { status: 500 })) as typeof fetch
    const err = await observeGithub(dir, 'ther12k/bikinpakeai', TOKEN, failing).catch(
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain(TOKEN)
    expect((err as Error).message).toContain('500')
  })

  test('check-runs paginate; truncated total is incomplete, never success', async () => {
    const page = (n: number, total: number) =>
      Array.from({ length: n }, (_, i) => ({
        name: `check-${i}`, status: 'completed', conclusion: 'success',
      }))
    const paged = (async (input: string | URL | Request) => {
      const url = String(input)
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url.endsWith('/repos/ther12k/bikinpakeai'))
        return json({ full_name: 'ther12k/bikinpakeai', default_branch: 'main', private: false })
      if (url.endsWith(`/commits/${head}`)) return json({ sha: head })
      if (url.includes('/pulls') || url.includes('/branches-where-head')) return json([])
      if (url.includes('&page=1')) return json({ total_count: 150, check_runs: page(100, 150) })
      if (url.includes('&page=2')) return json({ total_count: 150, check_runs: page(50, 150) })
      if (url.endsWith('/status')) return json({ state: 'success', total_count: 0 })
      return json({}, 404)
    }) as typeof fetch
    const result = await observeGithub(dir, 'ther12k/bikinpakeai', TOKEN, paged)
    expect(result.ci.incomplete).toBe(false)
    expect(result.ci.total).toBe(150)
    expect(result.ci.checks.length).toBe(100) // display cap only
    const truncated = (async (input: string | URL | Request) => {
      const url = String(input)
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url.includes('/check-runs'))
        return json({ total_count: 5000, check_runs: page(100, 5000) })
      if (url.endsWith('/repos/ther12k/bikinpakeai'))
        return json({ full_name: 'ther12k/bikinpakeai', default_branch: 'main', private: false })
      if (url.endsWith(`/commits/${head}`)) return json({ sha: head })
      if (url.includes('/pulls') || url.includes('/branches-where-head')) return json([])
      if (url.endsWith('/status')) return json({ state: 'success', total_count: 0 })
      return json({}, 404)
    }) as typeof fetch
    const partial = await observeGithub(dir, 'ther12k/bikinpakeai', TOKEN, truncated)
    expect(partial.ci.incomplete).toBe(true)
    expect(partial.ci.state).toBe('unknown')
  })

  test('git subprocesses never inherit the token (sentinel env)', async () => {
    // A credential-helper-style probe: git config in the bound repo
    // cannot observe the bridge env; assert via observeGithub with
    // the token present in this process env — result/logs clean and
    // git() uses a scrubbed env (regression: Dot PR #20 P1).
    process.env.BIKINPAKEAI_GITHUB_TOKEN = TOKEN
    try {
      const result = await observeGithub(dir, 'ther12k/bikinpakeai', TOKEN, fakeGithub)
      expect(JSON.stringify(result)).not.toContain(TOKEN)
    } finally {
      delete process.env.BIKINPAKEAI_GITHUB_TOKEN
    }
    const src = await Bun.file(new URL('../bridge/bridge.ts', import.meta.url)).text()
    expect(src).toContain('env: gitEnv()')
    expect(src).toContain('delete process.env.BIKINPAKEAI_GITHUB_TOKEN')
  })

  test('capability off by default; binding requires token and vice versa', () => {
    expect(() =>
      createBridge({ repo: dir, port: 0, githubRepo: 'ther12k/bikinpakeai', log: () => {} }),
    ).toThrow('BIKINPAKEAI_GITHUB_TOKEN')
    expect(() =>
      createBridge({ repo: dir, port: 0, githubToken: TOKEN, log: () => {} }),
    ).toThrow('without --github-repo')
    expect(() =>
      createBridge({ repo: dir, port: 0, githubRepo: 'not a slug', githubToken: TOKEN, log: () => {} }),
    ).toThrow('owner/name')
  })

  test('endpoint: 403 when disabled, observation when enabled, token absent', async () => {
    const origin = 'http://127.0.0.1:5173'
    const run = async (bridge: ReturnType<typeof createBridge>) => {
      const base = `http://127.0.0.1:${bridge.server.port}`
      const pair = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '123456' }),
      })
      const { token } = (await pair.json()) as { token: string }
      const res = await fetch(`${base}/api/github/observe`, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ confirmed: true }),
      })
      return { res, text: await res.text() }
    }
    const off = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
    try {
      const { res } = await run(off)
      expect(res.status).toBe(403)
    } finally {
      off.stop()
    }
    const logs: string[] = []
    const on = createBridge({
      repo: dir,
      port: 0,
      pairingCode: '123456',
      githubRepo: 'ther12k/bikinpakeai',
      githubToken: TOKEN,
      githubFetch: fakeGithub,
      log: (line) => logs.push(line),
    })
    try {
      const { res, text } = await run(on)
      expect(res.status).toBe(200)
      expect(text).not.toContain(TOKEN)
      expect(logs.join('\n')).not.toContain(TOKEN)
      const body = JSON.parse(text)
      expect(body.observation.ci.state).toBe('success')
      expect(body.repo.capabilities.githubReadonly).toBe(true)
      expect(body.repo.capabilities.githubRepo).toBe('ther12k/bikinpakeai')
    } finally {
      on.stop()
    }
  })
})

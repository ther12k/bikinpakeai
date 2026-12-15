import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createBridge,
  parseVerifyCommandFlag,
  startVerification,
  validateVerifyCommands,
} from '../bridge/bridge'
import {
  locallyVerified,
  validateVerificationRecord,
  type VerificationRecord,
} from '../src/verification'

const ORIGIN = 'http://127.0.0.1:5173'
const RUN_ID = 'run-123e4567-e89b-42d3-a456-426614174000'
const DIGEST = `sha256:${'a'.repeat(64)}`
const DIGEST2 = `sha256:${'b'.repeat(64)}`

const binding = (repo: { repoId: string; head: string }) => ({
  confirmed: true,
  runId: RUN_ID,
  ctxId: 'ctx-test',
  specDigest: DIGEST,
  handoffDigest: DIGEST2,
  expectedRepoId: repo.repoId,
  expectedHead: repo.head,
})

async function withBridge(
  options: Parameters<typeof createBridge>[0],
  fn: (ctx: {
    base: string
    token: string
    repo: { repoId: string; head: string; capabilities: any }
    dir: string
  }) => Promise<void>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-verify-'))
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.')
  git('commit', '-m', 'init')
  const bridge = createBridge({
    repo: dir, port: 0, pairingCode: '123456', log: () => {},
    allowVerifyTrustedRepo: true, ...options,
  })
  const base = `http://127.0.0.1:${bridge.server.port}`
  try {
    const pair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    })
    const { token, repo } = await pair.json()
    await fn({ base, token, repo, dir })
  } finally {
    bridge.stop()
    rmSync(dir, { recursive: true, force: true })
  }
}

const run = (
  base: string,
  token: string,
  body: Record<string, unknown>,
) =>
  fetch(`${base}/api/verify/run`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })

describe('verify command allowlist validation', () => {
  test('argv arrays only; shell strings and bad args refused', () => {
    expect(parseVerifyCommandFlag('["bun","test","tests/"]')).toEqual([
      'bun', 'test', 'tests/',
    ])
    expect(() => parseVerifyCommandFlag('bun test')).toThrow('JSON argv')
    expect(() => parseVerifyCommandFlag('[]')).toThrow()
    expect(() => validateVerifyCommands([['']])).toThrow()
    expect(() => validateVerifyCommands([['bun', 'a\0b']])).toThrow()
    expect(() =>
      validateVerifyCommands(Array.from({ length: 9 }, (_, i) => ['x', `${i}`])),
    ).toThrow()
    const [cmd] = validateVerifyCommands([['bun', 'test']])
    expect(cmd.id).toMatch(/^[0-9a-f]{16}$/)
    // Duplicates collapse to one command.
    expect(validateVerifyCommands([['bun', 'test'], ['bun', 'test']])).toHaveLength(1)
  })
})

describe('verification runner endpoint', () => {
  test('capability off by default: paired workspace refused', async () => {
    await withBridge({}, async ({ base, token, repo }) => {
      expect(repo.capabilities.verify).toBe(false)
      const res = await run(base, token, { ...binding(repo), commandId: 'x' })
      expect(res.status).toBe(403)
      expect((await res.json()).error).toContain('--verify-command')
    })
  }, 60_000)

  test('passed run mints bound record; argv/env/shell supply refused; env scrubbed', async () => {
    process.env.BIKINPAKEAI_TEST_SECRET = 'should-not-leak'
    try {
      await withBridge(
        {
          verifyCommands: [
            ['bun', '-e', 'console.log(JSON.stringify({secret: process.env.BIKINPAKEAI_TEST_SECRET ?? null, cwd: process.cwd(), arg: process.argv[1]}))', '; echo hacked'],
          ],
        },
        async ({ base, token, repo, dir }) => {
          expect(repo.capabilities.verify).toBe(true)
          const [command] = repo.capabilities.verifyCommands
          // Browser-supplied command shapes are refused, not ignored.
          for (const extra of [
            { argv: ['rm', '-rf', '/'] },
            { command: 'rm -rf /' },
            { cwd: '/etc' },
            { env: { X: '1' } },
            { shell: true },
            { args: ['--evil'] },
            { timeoutMs: 999999 },
          ]) {
            const res = await run(base, token, {
              ...binding(repo), commandId: command.id, ...extra,
            })
            expect(res.status).toBe(400)
          }
          expect(
            (await run(base, token, { ...binding(repo), commandId: 'f'.repeat(16) })).status,
          ).toBe(400)
          expect(
            (await run(base, token, { ...binding(repo), commandId: command.id, confirmed: false })).status,
          ).toBe(400)
          const res = await run(base, token, {
            ...binding(repo), commandId: command.id,
          })
          expect(res.status).toBe(200)
          const { verification } = await res.json()
          expect(verification.outcome).toBe('passed')
          expect(verification.exitCode).toBe(0)
          expect(verification.runId).toBe(RUN_ID)
          expect(verification.head).toBe(repo.head)
          expect(verification.repoId).toBe(repo.repoId)
          expect(verification.output).toContain('"secret":null')
          expect(verification.output).not.toContain('should-not-leak')
          expect(verification.output).toContain(dir)
          // Shell metacharacters are a literal argv entry, not executed.
          expect(verification.output).toContain('; echo hacked')
          expect(validateVerificationRecord(verification)).not.toBeNull()
        },
      )
    } finally {
      delete process.env.BIKINPAKEAI_TEST_SECRET
    }
  }, 60_000)

  test('failed, dirty, head-mismatch, and drift outcomes', async () => {
    await withBridge(
      {
        verifyCommands: [
          ['bun', '-e', 'process.exit(3)'],
          ['bun', '-e', "require('fs').writeFileSync('drift.txt','x')"],
        ],
      },
      async ({ base, token, repo, dir }) => {
        const [failCmd, driftCmd] = repo.capabilities.verifyCommands
        const failed = await (
          await run(base, token, { ...binding(repo), commandId: failCmd.id })
        ).json()
        expect(failed.verification.outcome).toBe('failed')
        expect(failed.verification.exitCode).toBe(3)

        const mismatch = await run(base, token, {
          ...binding(repo), commandId: failCmd.id, expectedHead: 'f'.repeat(40),
        })
        expect(mismatch.status).toBe(409)

        const drift = await (
          await run(base, token, { ...binding(repo), commandId: driftCmd.id })
        ).json()
        expect(drift.verification.outcome).toBe('unknown')
        expect(drift.verification.drift).toBe(true)

        // Now dirty: further runs refused until clean.
        const dirty = await run(base, token, {
          ...binding(repo), commandId: failCmd.id,
        })
        expect(dirty.status).toBe(409)
        rmSync(join(dir, 'drift.txt'))
      },
    )
  }, 60_000)

  test('timeout, output cap, concurrent refusal, and cancel', async () => {
    await withBridge(
      {
        verifyCommands: [
          ['bun', '-e', 'setTimeout(() => {}, 30000)'],
          ['bun', '-e', 'console.log("x".repeat(100000))'],
        ],
        verifyTimeoutMs: 300,
        verifyOutputBytes: 1024,
      },
      async ({ base, token, repo }) => {
        const [sleepCmd, loudCmd] = repo.capabilities.verifyCommands
        const timed = await (
          await run(base, token, { ...binding(repo), commandId: sleepCmd.id })
        ).json()
        expect(timed.verification.outcome).toBe('interrupted')
        expect(timed.verification.timedOut).toBe(true)

        const loud = await (
          await run(base, token, { ...binding(repo), commandId: loudCmd.id })
        ).json()
        expect(loud.verification.outcome).toBe('passed')
        expect(loud.verification.truncated).toBe(true)
        expect(loud.verification.output.length).toBeLessThanOrEqual(8192)
      },
    )

    await withBridge(
      { verifyCommands: [['bun', '-e', 'setTimeout(() => {}, 30000)']] },
      async ({ base, token, repo }) => {
        const [sleepCmd] = repo.capabilities.verifyCommands
        const pending = run(base, token, {
          ...binding(repo), commandId: sleepCmd.id,
        })
        // Give the bridge a tick to register the active run.
        await new Promise((r) => setTimeout(r, 150))
        const concurrent = await run(base, token, {
          ...binding(repo), commandId: sleepCmd.id,
        })
        expect(concurrent.status).toBe(409)
        const cancel = await fetch(`${base}/api/verify/cancel`, {
          method: 'POST',
          headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
        })
        expect(cancel.status).toBe(200)
        const body = await (await pending).json()
        expect(body.verification.outcome).toBe('interrupted')
        expect(body.verification.cancelled).toBe(true)
      },
    )
  }, 60_000)
})

describe('trusted-code gate + descendant cleanup (Dot PR #19)', () => {
  test('commands without trusted-repo acknowledgement refuse to start', async () => {
    await withBridge(
      { verifyCommands: [['bun', '-e', 'console.log(1)']], allowVerifyTrustedRepo: false },
      async () => { throw new Error('bridge should not have started') },
    ).catch((e) => {
      expect(String(e)).toContain('--allow-verify-trusted-repo')
    })
  }, 60_000)

  test('leader exit leaving a descendant: group killed, outcome unknown, no late write', async () => {
    const childScript =
      "const {spawn}=require('child_process');" +
      "const c=spawn(process.execPath,['-e',\"setTimeout(()=>require('fs').writeFileSync('late.txt','x'),1200)\"],{stdio:'ignore'});c.unref();" +
      "console.log('leader done')"
    await withBridge(
      { verifyCommands: [['bun', '-e', childScript]] },
      async ({ base, token, repo, dir }) => {
        const [command] = repo.capabilities.verifyCommands
        expect(repo.capabilities.verifyTrustedCodeOnly).toBe(true)
        const body = await (
          await run(base, token, { ...binding(repo), commandId: command.id })
        ).json()
        expect(body.verification.outcome).toBe('unknown')
        await new Promise((r) => setTimeout(r, 1800))
        const { existsSync } = await import('node:fs')
        expect(existsSync(join(dir, 'late.txt'))).toBe(false)
      },
    )
  }, 60_000)
})

describe('descendant pipe lifecycle (Dot PR #19 89)', () => {
  test('descendant holding stdout open does not stall completion; group killed', async () => {
    const childScript =
      "const {spawn}=require('child_process');" +
      "const c=spawn(process.execPath,['-e',\"setTimeout(()=>require('fs').writeFileSync('late2.txt','x'),1500)\"],{stdio:'inherit'});c.unref();" +
      "console.log('leader done')"
    await withBridge(
      { verifyCommands: [['bun', '-e', childScript]] },
      async ({ base, token, repo, dir }) => {
        const [command] = repo.capabilities.verifyCommands
        const started = Date.now()
        const body = await (
          await run(base, token, { ...binding(repo), commandId: command.id })
        ).json()
        // Completion driven by leader exit + bounded cleanup, not
        // by the descendant closing the inherited pipe (~1.5s) —
        // and the descendant is killed before its late write.
        expect(Date.now() - started).toBeLessThan(10_000)
        expect(body.verification.outcome).toBe('unknown')
        expect(body.verification.cleanupUnverified).toBe(false)
        await new Promise((r) => setTimeout(r, 2000))
        const { existsSync } = await import('node:fs')
        expect(existsSync(join(dir, 'late2.txt'))).toBe(false)
      },
    )
  }, 60_000)
})

describe('cleanup-unverified latch (Dot PR #19 89)', () => {
  test('unverified cleanup + disconnect mid-run: record withheld, runner latched 503', async () => {
    await withBridge(
      {
        verifyCommands: [['bun', '-e', 'console.log(1)']],
        startVerificationOverride: (_repo, command, bind) => ({
          promise: new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  commandId: command.id, argv: command.argv,
                  outcome: 'unknown', exitCode: null, signal: null,
                  timedOut: false, cancelled: true, drift: false,
                  cleanupUnverified: true, truncated: false,
                  durationMs: 300,
                  startedAt: new Date().toISOString(),
                  finishedAt: new Date().toISOString(),
                  repoId: bind.expectedRepoId, branch: 'main',
                  head: bind.expectedHead, runId: bind.runId,
                  ctxId: bind.ctxId, specDigest: bind.specDigest,
                  handoffDigest: bind.handoffDigest, output: '',
                }),
              300,
            ),
          ),
          cancel: () => {},
        }),
      },
      async ({ base, token, repo }) => {
        const [command] = repo.capabilities.verifyCommands
        const pending = run(base, token, {
          ...binding(repo), commandId: command.id,
        })
        await new Promise((r) => setTimeout(r, 100))
        await fetch(`${base}/api/disconnect`, {
          method: 'POST',
          headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
        })
        const old = await pending
        // Evidence withheld from the changed session...
        expect(old.status).toBe(401)
        expect((await old.json()).verification).toBeUndefined()
        // ...but the bridge-wide latch still blocks any new run.
        const next = await run(base, token, {
          ...binding(repo), commandId: command.id,
        })
        expect(next.status).toBe(503)
        expect((await next.json()).error).toContain('confirm the previous job stopped')
      },
    )
  }, 60_000)
})

describe('verification race + bounds (Gemini PR #19)', () => {
  test('two same-tick runs: exactly one spawns, other 409; oversized body 413', async () => {
    await withBridge(
      { verifyCommands: [['bun', '-e', 'setTimeout(() => {}, 30000)']] },
      async ({ base, token, repo }) => {
        const [sleepCmd] = repo.capabilities.verifyCommands
        const both = Promise.all([
          run(base, token, { ...binding(repo), commandId: sleepCmd.id }),
          run(base, token, { ...binding(repo), commandId: sleepCmd.id }),
        ])
        await new Promise((r) => setTimeout(r, 300))
        await fetch(`${base}/api/verify/cancel`, {
          method: 'POST',
          headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
        })
        const statuses = (await both).map((r) => r.status).sort()
        expect(statuses).toEqual([200, 409])
        const big = await run(base, token, {
          ...binding(repo), commandId: sleepCmd.id,
          ctxId: 'x'.repeat(20_000),
        })
        expect(big.status).toBe(413)
      },
    )
  }, 60_000)

  test('pre-spawn drift is unknown with drift true, never failed', async () => {
    await withBridge(
      { verifyCommands: [['bun', '-e', 'console.log(1)']] },
      async ({ repo, dir }) => {
        const [command] = validateVerifyCommands([['bun', '-e', 'console.log(1)']])
        const handle = startVerification(
          dir,
          command,
          {
            runId: RUN_ID, ctxId: 'ctx-test', specDigest: DIGEST,
            handoffDigest: DIGEST2, expectedRepoId: repo.repoId,
            expectedHead: 'f'.repeat(40),
          },
          { timeoutMs: 5000, outputBytes: 1024 },
        )
        const record = await handle.promise
        expect(record.outcome).toBe('unknown')
        expect(record.drift).toBe(true)
        expect(record.exitCode).toBeNull()
      },
    )
  }, 60_000)
})

describe('locallyVerified binding', () => {
  const head = 'c'.repeat(40)
  const record: VerificationRecord = {
    commandId: 'd'.repeat(16),
    argv: ['bun', 'test'],
    outcome: 'passed',
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    drift: false,
    cleanupUnverified: false,
    truncated: false,
    durationMs: 10,
    startedAt: '2026-12-15T00:00:00.000Z',
    finishedAt: '2026-12-15T00:00:01.000Z',
    repoId: 'e'.repeat(16),
    branch: 'main',
    head,
    runId: RUN_ID,
    ctxId: 'ctx-test',
    specDigest: DIGEST,
    handoffDigest: DIGEST2,
    output: 'ok',
  }
  const result = {
    schemaVersion: 3,
    ctxId: 'ctx-test',
    commit: { sha: head },
    run: {
      runId: RUN_ID, specDigest: DIGEST, handoffDigest: DIGEST2,
      baseCommit: null, headCommit: head,
    },
  } as any
  const activeRun = {
    ctxId: 'ctx-test', runId: RUN_ID, specDigest: DIGEST,
    handoffDigest: DIGEST2, baseCommit: null, repositoryId: 'e'.repeat(16),
  }
  const repo = {
    repoId: 'e'.repeat(16), head, dirty: false,
  } as any

  test('verified only while every binding holds; drift downgrades', () => {
    expect(locallyVerified({ record, repo, result, activeRun }).verified).toBe(true)
    expect(locallyVerified({ record, repo: null, result, activeRun }).verified).toBe(false)
    expect(locallyVerified({ record, repo: { ...repo, dirty: true }, result, activeRun }).reason).toContain('changed')
    expect(locallyVerified({ record, repo: { ...repo, head: 'f'.repeat(40) }, result, activeRun }).reason).toContain('HEAD')
    expect(locallyVerified({ record: { ...record, outcome: 'failed', exitCode: 1 }, repo, result, activeRun }).verified).toBe(false)
    expect(locallyVerified({ record, repo, result: { ...result, schemaVersion: 1 }, activeRun }).verified).toBe(false)
    expect(locallyVerified({ record, repo, result, activeRun: null }).verified).toBe(false)
    expect(locallyVerified({ record: null, repo, result, activeRun })).toEqual({
      verified: false, reason: null,
    })
  })

  test('incoherent forged records are rejected', () => {
    expect(validateVerificationRecord(record)).not.toBeNull()
    expect(validateVerificationRecord({ ...record, exitCode: 1 })).toBeNull()
    expect(validateVerificationRecord({ ...record, drift: true })).toBeNull()
    expect(validateVerificationRecord({ ...record, runId: 'run-x' })).toBeNull()
    expect(validateVerificationRecord(null)).toBeNull()
  })
})

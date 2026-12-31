import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge, isAllowedOrigin } from '../bridge/bridge'

let dir: string
let bridge: ReturnType<typeof createBridge>
let base: string
const ORIGIN = 'http://127.0.0.1:5173'

const call = (path: string, init: RequestInit = {}, origin: string | null = ORIGIN) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(origin ? { origin } : {}),
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  })

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-bridge-'))
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.')
  git('commit', '-m', 'init')
  bridge = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
  base = `http://127.0.0.1:${bridge.server.port}`
})

afterAll(() => {
  bridge.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('origin policy', () => {
  test('loopback http origins allowed; opaque/remote refused', () => {
    expect(isAllowedOrigin('http://127.0.0.1:5173')).toBe(true)
    expect(isAllowedOrigin('http://localhost:4317')).toBe(true)
    expect(isAllowedOrigin('null')).toBe(false)
    expect(isAllowedOrigin(null)).toBe(false)
    expect(isAllowedOrigin('https://evil.example.com')).toBe(false)
    expect(isAllowedOrigin('file://')).toBe(false)
  })
})

describe('pairing negative matrix', () => {
  test('opaque origin refused even with correct code', async () => {
    const res = await call(
      '/api/pair',
      { method: 'POST', body: JSON.stringify({ code: '123456' }) },
      'null',
    )
    expect(res.status).toBe(403)
  })
  test('missing origin and remote origin refused', async () => {
    for (const origin of [null, 'https://evil.example.com']) {
      const res = await call(
        '/api/pair',
        { method: 'POST', body: JSON.stringify({ code: '123456' }) },
        origin,
      )
      expect(res.status).toBe(403)
    }
  })
  test('state without token refused; no command/fs endpoints', async () => {
    expect((await call('/api/repo/state')).status).toBe(401)
    expect((await call('/api/exec', { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await call('/etc/passwd')).status).toBe(404)
  })
  test('wrong code refused, right code pairs once, code consumed', async () => {
    const wrong = await call('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '000000' }),
    })
    expect(wrong.status).toBe(401)
    const ok = await call('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '123456' }),
    })
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(body.repo.branch).toBe('main')
    expect(body.repo.dirty).toBe(false)
    expect(body.repo.head).toMatch(/^[0-9a-f]{40}$/)
    const again = await call('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '123456' }),
    })
    // Terminal consumed state: second pairing never mints a token.
    expect(again.status).toBe(409)
    // Neon P1: empty code after consumption must never pair.
    const empty = await call('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '' }),
    })
    expect(empty.status).toBe(409)
    expect((await empty.json()).token).toBeUndefined()
    expect((await again.json()).token).toBeUndefined()
    // Token is bound to the exact paired origin: another loopback
    // origin with the same token is rejected.
    const otherOrigin = await call(
      '/api/repo/state',
      { headers: { authorization: `Bearer ${body.token}` } },
      'http://127.0.0.1:9999',
    )
    expect(otherOrigin.status).toBe(401)

    const auth = { authorization: `Bearer ${body.token}` }
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.dirty).toBe(true)
    expect(state.repo.changedFiles).toEqual([{ path: 'a.txt', status: 'M' }])

    expect(
      (await call('/api/disconnect', { method: 'POST', headers: auth })).status,
    ).toBe(200)
    // Token invalidated on disconnect.
    expect((await call('/api/repo/state', { headers: auth })).status).toBe(401)
  })
})

describe('handoff write capability (PR #18)', () => {
  test('read-only bridge refuses write even paired; capability advertised false', async () => {
    // `bridge` above was disconnected in the pairing test; use a fresh
    // read-only bridge so the refusal is the capability, not auth.
    const ro = createBridge({ repo: dir, port: 0, pairingCode: '654321', log: () => {} })
    try {
      const roBase = `http://127.0.0.1:${ro.server.port}`
      const pair = await fetch(`${roBase}/api/pair`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '654321' }),
      })
      const { token, repo } = await pair.json()
      expect(repo.capabilities.handoffWrite).toBe(false)
      const res = await fetch(`${roBase}/api/handoff/write`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ confirmed: true, markdown: 'x', json: '{}', expectedExisting: {} }),
      })
      expect(res.status).toBe(403)
      expect((await res.json()).error).toContain('--allow-handoff-write')
    } finally {
      ro.stop()
    }
  })

  test('explicit write, overwrite digest gate, symlink/traversal/content guards', async () => {
    const { buildHandoff, renderHandoffMarkdown } = await import('../src/handoff-contract')
    const { createHash } = await import('node:crypto')
    const { existsSync, readFileSync, symlinkSync, unlinkSync } = await import('node:fs')
    const sha = (s: string) => createHash('sha256').update(s).digest('hex')
    const handoff = buildHandoff({
      project: 'Write Test', template: 'blank', agent: 'Pi', branch: 'main',
      stack: ['React + Vite'], plan: { overview: 'O', criteria: ['C'], requirements: [], flows: [], scope: [] },
      boardTasks: [], implementationTasks: [{ name: 'Do it', done: false }],
      screens: [], settings: { accent: '#000000', typography: 'Editorial', headline: 'H' },
      exportedAt: new Date('2026-12-15T00:00:00.000Z'),
    })
    const markdown = renderHandoffMarkdown(handoff)
    const json = JSON.stringify(handoff, null, 2)
    const wb = createBridge({
      repo: dir, port: 0, pairingCode: '111111', allowHandoffWrite: true, log: () => {},
    })
    try {
      const wBase = `http://127.0.0.1:${wb.server.port}`
      const pair = await fetch(`${wBase}/api/pair`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '111111' }),
      })
      const { token, repo } = await pair.json()
      expect(repo.capabilities.handoffWrite).toBe(true)
      expect(repo.handoffFiles.map((f: { name: string }) => f.name)).toEqual([
        'handoff.md', 'bikinpakeai-handoff.v3.json',
      ])
      const write = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
        fetch(`${wBase}/api/handoff/write`, {
          method: 'POST',
          headers: {
            origin: ORIGIN, 'content-type': 'application/json',
            authorization: `Bearer ${token}`, ...headers,
          },
          body: JSON.stringify({
            expectedRepoId: repo.repoId, expectedHead: repo.head, ...body,
          }),
        })
      const absent = { 'handoff.md': null, 'bikinpakeai-handoff.v3.json': null }
      // No confirmation, traversal field, arbitrary markdown, bad JSON.
      expect((await write({ markdown, json, expectedExisting: absent })).status).toBe(400)
      expect((await write({
        confirmed: true, markdown, json, expectedExisting: absent, path: '../evil.md',
      })).status).toBe(400)
      expect((await write({
        confirmed: true, markdown: '# arbitrary\n', json, expectedExisting: absent,
      })).status).toBe(400)
      expect((await write({
        confirmed: true, markdown, json: '{"kind":"x"}', expectedExisting: absent,
      })).status).toBe(400)
      expect(existsSync(join(dir, 'handoff.md'))).toBe(false)
      expect(existsSync(join(dir, '..', 'evil.md'))).toBe(false)
      // Wrong origin / no token never write.
      expect((await write(
        { confirmed: true, markdown, json, expectedExisting: absent },
        { origin: 'http://127.0.0.1:9999' },
      )).status).toBe(401)
      // Explicit confirmed write lands exact files; tree stays clean
      // (transport files are not source changes).
      const ok = await write({ confirmed: true, markdown, json, expectedExisting: absent })
      expect(ok.status).toBe(200)
      const okBody = await ok.json()
      expect(okBody.handoffDigest).toBe(handoff.run.handoffDigest)
      expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(markdown)
      expect(readFileSync(join(dir, 'bikinpakeai-handoff.v3.json'), 'utf8')).toBe(json)
      expect(okBody.repo.changedFiles.map((f: { path: string }) => f.path)).not.toContain('handoff.md')
      // Overwrite without previewed digests conflicts; with them succeeds.
      const handoff2 = buildHandoff({
        project: 'Write Test', template: 'blank', agent: 'Pi', branch: 'main',
        stack: ['React + Vite'], plan: { overview: 'O2', criteria: ['C'], requirements: [], flows: [], scope: [] },
        boardTasks: [], implementationTasks: [{ name: 'Do it', done: false }],
        screens: [], settings: { accent: '#000000', typography: 'Editorial', headline: 'H' },
        exportedAt: new Date('2026-12-15T01:00:00.000Z'),
      })
      const md2 = renderHandoffMarkdown(handoff2)
      const json2 = JSON.stringify(handoff2, null, 2)
      expect((await write({
        confirmed: true, markdown: md2, json: json2, expectedExisting: absent,
      })).status).toBe(409)
      expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(markdown)
      const ok2 = await write({
        confirmed: true, markdown: md2, json: json2,
        expectedExisting: { 'handoff.md': sha(markdown), 'bikinpakeai-handoff.v3.json': sha(json) },
      })
      expect(ok2.status).toBe(200)
      expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(md2)
      // HEAD moved since preview (ordinary checkout change): the
      // bridge itself conflicts, nothing written (Dot PR #18 P2).
      const staleHead = await write({
        confirmed: true, markdown: md2, json: json2,
        expectedHead: '0'.repeat(40),
        expectedExisting: { 'handoff.md': sha(md2), 'bikinpakeai-handoff.v3.json': sha(json2) },
      })
      expect(staleHead.status).toBe(409)
      expect((await staleHead.json()).outcome).toBe('not-written')
      expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(md2)
      // Oversize wire body rejected by bounded read, not parsed.
      const huge = await fetch(`${wBase}/api/handoff/write`, {
        method: 'POST',
        headers: {
          origin: ORIGIN, 'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          confirmed: true, markdown: 'x'.repeat(26 * 1024 * 1024), json,
          expectedExisting: absent,
          expectedRepoId: repo.repoId, expectedHead: repo.head,
        }),
      })
      expect(huge.status).toBe(413)
      // Handoff exported for another baseCommit conflicts at the
      // bridge even when expectedHead matches (Gemini P3).
      const { buildHandoff: buildHandoff3 } = await import('../src/handoff-contract')
      const wrongBase = buildHandoff3({
        project: 'Write Test', template: 'blank', agent: 'Pi', branch: 'main',
        stack: ['React + Vite'], plan: { overview: 'O2', criteria: ['C'], requirements: [], flows: [], scope: [] },
        boardTasks: [], implementationTasks: [{ name: 'Do it', done: false }],
        screens: [], settings: { accent: '#000000', typography: 'Editorial', headline: 'H' },
        exportedAt: new Date('2026-12-15T02:00:00.000Z'),
        baseCommit: '0'.repeat(40),
      })
      const wbRes = await write({
        confirmed: true,
        markdown: renderHandoffMarkdown(wrongBase),
        json: JSON.stringify(wrongBase, null, 2),
        expectedExisting: { 'handoff.md': sha(md2), 'bikinpakeai-handoff.v3.json': sha(json2) },
      })
      expect(wbRes.status).toBe(409)
      expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(md2)
      // Symlink destination refused, target untouched.
      unlinkSync(join(dir, 'handoff.md'))
      symlinkSync(join(dir, 'a.txt'), join(dir, 'handoff.md'))
      const before = readFileSync(join(dir, 'a.txt'), 'utf8')
      const sym = await write({
        confirmed: true, markdown: md2, json: json2,
        expectedExisting: { 'handoff.md': sha(before), 'bikinpakeai-handoff.v3.json': sha(json2) },
      })
      expect(sym.status).toBe(409)
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe(before)
      unlinkSync(join(dir, 'handoff.md'))
    } finally {
      wb.stop()
    }
  }, 30_000)
})

describe('handoff write recovery (Gemini P3)', () => {
  test('mid-write local change: pair rolled back, local file untouched', async () => {
    const { writeHandoffFiles } = await import('../bridge/bridge')
    const { buildHandoff, renderHandoffMarkdown } = await import('../src/handoff-contract')
    const { createHash } = await import('node:crypto')
    const { readFileSync, writeFileSync: writeFs } = await import('node:fs')
    const sha = (s: string) => createHash('sha256').update(s).digest('hex')
    // Current on-disk pair from the previous describe: md2/json2 may
    // have been replaced by the symlink case cleanup; normalize.
    const mk = (overview: string) => buildHandoff({
      project: 'Write Test', template: 'blank', agent: 'Pi', branch: 'main',
      stack: ['React + Vite'], plan: { overview, criteria: ['C'], requirements: [], flows: [], scope: [] },
      boardTasks: [], implementationTasks: [{ name: 'Do it', done: false }],
      screens: [], settings: { accent: '#000000', typography: 'Editorial', headline: 'H' },
      exportedAt: new Date('2026-12-15T03:00:00.000Z'),
    })
    const prior = mk('prior')
    writeFs(join(dir, 'handoff.md'), renderHandoffMarkdown(prior))
    writeFs(join(dir, 'bikinpakeai-handoff.v3.json'), JSON.stringify(prior, null, 2))
    const next = mk('next')
    const head = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
    const repoId = createHash('sha256').update(dir).digest('hex').slice(0, 16)
    // Note: bridge repoId hashes the canonical root; dir is canonical here.
    const result = writeHandoffFiles(dir, {
      confirmed: true,
      markdown: renderHandoffMarkdown(next),
      json: JSON.stringify(next, null, 2),
      expectedExisting: {
        'handoff.md': sha(renderHandoffMarkdown(prior)),
        'bikinpakeai-handoff.v3.json': sha(JSON.stringify(prior, null, 2)),
      },
      expectedRepoId: repoId,
      expectedHead: head,
    }, {
      beforeCommit: (name) => {
        // Local writer replaces the JSON after md landed.
        if (name === 'bikinpakeai-handoff.v3.json')
          writeFs(join(dir, name), '{"local":true}\n')
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.recovery?.landed).toContain('handoff.md')
      expect(result.recovery?.rolledBack).toContain('handoff.md')
      expect(result.recovery?.needsRecovery).toEqual([])
    }
    // md restored to prior, local JSON untouched.
    expect(readFileSync(join(dir, 'handoff.md'), 'utf8')).toBe(renderHandoffMarkdown(prior))
    expect(readFileSync(join(dir, 'bikinpakeai-handoff.v3.json'), 'utf8')).toBe('{"local":true}\n')
  }, 30_000)
})

describe('handoff write original-inode rollback (Dot 89)', () => {
  test('fault after first commit restores exact bytes and mode', async () => {
    const { writeHandoffFiles } = await import('../bridge/bridge')
    const { buildHandoff, renderHandoffMarkdown } = await import('../src/handoff-contract')
    const { createHash } = await import('node:crypto')
    const fs = await import('node:fs')
    const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
    const priorBytes = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x00, 0x61, 0x0a])
    fs.writeFileSync(join(dir, 'handoff.md'), priorBytes)
    fs.chmodSync(join(dir, 'handoff.md'), 0o640)
    const priorJson = fs.readFileSync(join(dir, 'bikinpakeai-handoff.v3.json'))
    const next = buildHandoff({
      project: 'Write Test', template: 'blank', agent: 'Pi', branch: 'main',
      stack: ['React + Vite'], plan: { overview: 'next2', criteria: ['C'], requirements: [], flows: [], scope: [] },
      boardTasks: [], implementationTasks: [{ name: 'Do it', done: false }],
      screens: [], settings: { accent: '#000000', typography: 'Editorial', headline: 'H' },
      exportedAt: new Date('2026-12-15T04:00:00.000Z'),
    })
    const head = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
    const repoId = createHash('sha256').update(dir).digest('hex').slice(0, 16)
    const result = writeHandoffFiles(dir, {
      confirmed: true,
      markdown: renderHandoffMarkdown(next),
      json: JSON.stringify(next, null, 2),
      expectedExisting: {
        'handoff.md': sha(priorBytes),
        'bikinpakeai-handoff.v3.json': sha(priorJson),
      },
      expectedRepoId: repoId,
      expectedHead: head,
    }, {
      beforeCommit: (name) => {
        if (name === 'bikinpakeai-handoff.v3.json')
          fs.writeFileSync(join(dir, name), '{"local":2}\n')
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.recovery?.rolledBack).toContain('handoff.md')
    expect(fs.readFileSync(join(dir, 'handoff.md'))).toEqual(priorBytes)
    expect(fs.statSync(join(dir, 'handoff.md')).mode & 0o777).toBe(0o640)
    expect(fs.readFileSync(join(dir, 'bikinpakeai-handoff.v3.json'), 'utf8')).toBe('{"local":2}\n')
  }, 30_000)
})

describe('startup failure cleanup', () => {
  test('occupied main port throws, first bridge intact, zero watcher acquisition on failed bind', async () => {
    let watcherStarts = 0
    expect(() =>
      createBridge({ repo: dir, port: bridge.server.port, pairingCode: '999999', log: () => {}, onWatcherStart: () => watcherStarts++ }),
    ).toThrow()
    expect(watcherStarts).toBe(0)
    const res = await call('/api/pair', { method: 'POST', body: JSON.stringify({ code: '000000' }) })
    expect(res.status).not.toBe(404) // first bridge still serving
  })
})

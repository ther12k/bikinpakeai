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

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge, probePreview } from '../bridge/bridge'
import {
  extractTitle,
  previewEvidence,
  validatePreviewUrl,
  validateRedirect,
  type PreviewProbe,
} from '../src/preview-probe'

describe('preview URL guard (SSRF)', () => {
  test('loopback with explicit port accepted', () => {
    for (const url of [
      'http://127.0.0.1:5173/',
      'http://localhost:3000/app?x=1',
      'http://[::1]:8080/',
      'https://127.0.0.1:8443/',
    ])
      expect(validatePreviewUrl(url).ok).toBe(true)
  })
  test('non-loopback, missing port, credentials, fragment, scheme refused', () => {
    for (const url of [
      'http://example.com:80/',
      'http://192.168.1.10:5173/',
      'http://0.0.0.0:5173/',
      'http://127.0.0.1/', // no explicit port
      'http://user:pass@127.0.0.1:5173/',
      'http://127.0.0.1:5173/#frag',
      'file:///etc/passwd',
      'ftp://127.0.0.1:21/',
      'not a url',
      '',
      42,
      null,
    ])
      expect(validatePreviewUrl(url).ok).toBe(false)
  })
  test('redirects same-origin only', () => {
    const from = new URL('http://127.0.0.1:5173/')
    expect(validateRedirect(from, '/app').ok).toBe(true)
    expect(validateRedirect(from, 'http://127.0.0.1:5173/app').ok).toBe(true)
    // Different loopback port = different service: refused.
    expect(validateRedirect(from, 'http://127.0.0.1:9999/').ok).toBe(false)
    expect(validateRedirect(from, 'https://evil.example.com/').ok).toBe(false)
    expect(validateRedirect(from, 'http://localhost:5173/').ok).toBe(false)
  })
  test('title extraction bounded and decoded', () => {
    expect(extractTitle('<html><title> My &amp; App </title>')).toBe('My & App')
    expect(extractTitle('<html>no title')).toBeNull()
  })
})

const probe = (over: Partial<PreviewProbe>): PreviewProbe => ({
  url: 'http://127.0.0.1:5173/',
  finalUrl: 'http://127.0.0.1:5173/',
  reachable: true,
  status: 200,
  title: 'App',
  contentType: 'text/html',
  redirects: 0,
  latencyMs: 5,
  checkedAt: '2026-12-14T00:00:00.000Z',
  repoHead: 'a'.repeat(40),
  branch: 'main',
  dirty: false,
  ...over,
})

describe('preview evidence label', () => {
  test('transport probe ceiling is Preview reachable, never Locally verified', () => {
    expect(
      previewEvidence({ probe: probe({}), repoHead: 'a'.repeat(40), evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview reachable')
    // Unmatched run: reachable, never verified.
    expect(
      previewEvidence({ probe: probe({}), repoHead: 'a'.repeat(40), evidenceLabel: 'Agent reported' }).label,
    ).toBe('Preview reachable')
    // HEAD moved since probe: stale.
    expect(
      previewEvidence({ probe: probe({}), repoHead: 'b'.repeat(40), evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview reachable')
    // Dirty tree at probe: not verified.
    expect(
      previewEvidence({ probe: probe({ dirty: true }), repoHead: 'a'.repeat(40), evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview reachable')
  })
  test('offline / error status / not probed', () => {
    expect(previewEvidence({ probe: null, repoHead: null, evidenceLabel: 'Simulated' }).label).toBe('Not probed')
    expect(
      previewEvidence({ probe: probe({ reachable: false, status: null, error: 'refused' }), repoHead: null, evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview offline')
    expect(
      previewEvidence({ probe: probe({ status: 500 }), repoHead: 'a'.repeat(40), evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview offline')
    // Final 3xx without usable Location is not a working preview.
    expect(
      previewEvidence({ probe: probe({ status: 302 }), repoHead: 'a'.repeat(40), evidenceLabel: 'Repo matched' }).label,
    ).toBe('Preview offline')
  })
})

describe('bridge preview probe endpoint', () => {
  let dir: string
  let bridge: ReturnType<typeof createBridge>
  let preview: ReturnType<typeof Bun.serve>
  let token: string
  const ORIGIN = 'http://127.0.0.1:5173'
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${bridge.server.port}${path}`, {
      ...init,
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(init.headers ?? {}) },
    })

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-preview-'))
    const git = (...args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
    git('init', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'a.txt'), 'hello\n')
    git('add', '.')
    git('commit', '-m', 'init')
    preview = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/redir-ok') return Response.redirect('/app', 302)
        if (url.pathname === '/redir-evil')
          return Response.redirect('https://evil.example.com/', 302)
        if (url.pathname === '/redir-other-port')
          return Response.redirect('http://127.0.0.1:9/', 302)
        return new Response('<html><title>Preview App</title><body>hi</body></html>', {
          headers: { 'content-type': 'text/html' },
        })
      },
    })
    bridge = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
    const paired = await call('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '123456' }),
    })
    token = (await paired.json()).token
  })
  afterAll(() => {
    bridge.stop()
    preview.stop(true)
    rmSync(dir, { recursive: true, force: true })
  })

  const probeCall = (body: unknown, auth = true) =>
    call('/api/preview/probe', {
      method: 'POST',
      headers: auth ? { authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    })

  test('unauthenticated probe refused', async () => {
    expect((await probeCall({ url: `http://127.0.0.1:${preview.port}/`, confirmed: true }, false)).status).toBe(401)
  })
  test('unconfirmed and non-loopback probes refused', async () => {
    expect((await probeCall({ url: `http://127.0.0.1:${preview.port}/` })).status).toBe(400)
    expect((await probeCall({ url: 'http://example.com:80/', confirmed: true })).status).toBe(400)
    expect(
      (await probeCall({ url: `http://127.0.0.1:${bridge.server.port}/`, confirmed: true })).status,
    ).toBe(400)
  })
  test('confirmed loopback probe returns status/title/head, no body', async () => {
    const res = await probeCall({ url: `http://127.0.0.1:${preview.port}/`, confirmed: true })
    expect(res.status).toBe(200)
    const { probe: result } = await res.json()
    expect(result.reachable).toBe(true)
    expect(result.status).toBe(200)
    expect(result.title).toBe('Preview App')
    expect(result.repoHead).toMatch(/^[0-9a-f]{40}$/)
    expect(result.dirty).toBe(false)
    expect(JSON.stringify(result)).not.toContain('<body>')
  })
  test('same-origin redirect followed; cross-origin refused', async () => {
    const ok = await (await probeCall({ url: `http://127.0.0.1:${preview.port}/redir-ok`, confirmed: true })).json()
    expect(ok.probe.status).toBe(200)
    expect(ok.probe.redirects).toBe(1)
    expect(ok.probe.finalUrl).toContain('/app')
    for (const path of ['/redir-evil', '/redir-other-port']) {
      const bad = await (await probeCall({ url: `http://127.0.0.1:${preview.port}${path}`, confirmed: true })).json()
      expect(bad.probe.reachable).toBe(false)
      expect(bad.probe.error).toContain('refused')
    }
  })
  test('offline preview reported honestly', async () => {
    const result = await probePreview(dir, 'http://127.0.0.1:9/')
    expect(result.reachable).toBe(false)
    expect(result.error).toBeTruthy()
  })
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createBridge, parseNumstat, readResultFile, RESULT_FILENAME,
  RESULT_FILENAME_V1, RESULT_FILENAME_V3,
} from '../bridge/bridge'
import {
  compareChangedFiles, resultFileKey, revalidatePending, sameResultContent,
} from '../src/result-watch'
import { applyResultImport, type ImportedResult } from '../src/result-import'

let dir: string
let bridge: ReturnType<typeof createBridge>
let base: string
let auth: Record<string, string>
const ORIGIN = 'http://127.0.0.1:5173'

const call = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
const git = (...args: string[]) =>
  spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bikinpakeai-bridge-watch-'))
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git('add', '.')
  git('commit', '-m', 'init')
  bridge = createBridge({ repo: dir, port: 0, pairingCode: '123456', log: () => {} })
  base = `http://127.0.0.1:${bridge.server.port}`
  const paired = await (await call('/api/pair', {
    method: 'POST', body: JSON.stringify({ code: '123456' }),
  })).json()
  auth = { authorization: `Bearer ${paired.token}` }
  expect(paired.repo.resultFile.exists).toBe(false)
  expect(paired.repo.diff.totalFiles).toBe(0)
})

afterAll(() => {
  bridge.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('result watching + real diff', () => {
  test('result endpoints require pairing', async () => {
    expect((await call('/api/result')).status).toBe(401)
    expect((await call('/api/repo/commit-diff?sha=abcdef1')).status).toBe(401)
  })

  test('same-origin GET without Origin works with token; rebinding refused', async () => {
    const sameOrigin = await fetch(`${base}/api/repo/state`, {
      headers: { ...auth, 'sec-fetch-site': 'same-origin' },
    })
    // Paired origin was http://127.0.0.1:5173, so the bridge-served
    // origin is a different workspace: token binding still refuses.
    expect(sameOrigin.status).toBe(401)
    const noOrigin = await fetch(`${base}/api/repo/state`, { headers: auth })
    expect(noOrigin.status).toBe(403)
    const rebind = await fetch(`${base}/api/repo/state`, {
      headers: { ...auth, 'sec-fetch-site': 'same-origin', host: 'evil.example.com' },
    })
    expect(rebind.status).toBe(403)
  })

  test('untracked result file is watched, not a dirty source change', async () => {
    writeFileSync(join(dir, RESULT_FILENAME), '{"partial":')
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.dirty).toBe(false)
    expect(state.repo.changedFiles).toEqual([])
    expect(state.repo.resultFile.exists).toBe(true)
    expect(state.repo.resultFile.sha256).toMatch(/^[0-9a-f]{64}$/)
    const fetched = await (await call('/api/result', { headers: auth })).json()
    expect(fetched.content).toBe('{"partial":')
    expect(fetched.resultFile.sha256).toBe(state.repo.resultFile.sha256)
    // Partial JSON is transported; workspace validation quarantines it.
    const applied = applyResultImport({
      text: fetched.content, expectedCtxId: 'ctx-x', projectName: 'P',
      boardTaskIds: [], implementation: [],
    })
    expect(applied.ok).toBe(false)
  })

  test('observed working diff is numstat vs HEAD, result file excluded', async () => {
    writeFileSync(join(dir, 'a.txt'), 'hello\nworld\n')
    writeFileSync(join(dir, 'b.txt'), 'new\n')
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.dirty).toBe(true)
    expect(state.repo.diff.files).toEqual([
      { path: 'a.txt', additions: 1, deletions: 0, binary: false },
    ])
    expect(state.repo.changedFiles.map((f: { path: string }) => f.path).sort())
      .toEqual(['a.txt', 'b.txt'])
  })

  test('commit diff by short sha; invalid/unknown/traversal refused', async () => {
    git('add', 'a.txt', 'b.txt')
    git('commit', '-m', 'change')
    const head = git('rev-parse', 'HEAD').stdout.trim()
    const ok = await call(`/api/repo/commit-diff?sha=${head.slice(0, 7)}`, { headers: auth })
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(body.commit).toBe(head)
    expect(body.diff.totalFiles).toBe(2)
    expect(body.diff.additions).toBe(2)
    for (const sha of ['../etc/passwd', 'zzzzzzz', '1234567', ''])
      expect((await call(`/api/repo/commit-diff?sha=${encodeURIComponent(sha)}`, { headers: auth })).status).toBe(404)
  })

  test('symlinked result file is refused', async () => {
    unlinkSync(join(dir, RESULT_FILENAME))
    writeFileSync(join(dir, 'elsewhere.json'), '{}')
    symlinkSync(join(dir, 'elsewhere.json'), join(dir, RESULT_FILENAME))
    const res = await call('/api/result', { headers: auth })
    expect(res.status).toBe(403)
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.resultFile.refused).toContain('symlink')
    unlinkSync(join(dir, RESULT_FILENAME))
    unlinkSync(join(dir, 'elsewhere.json'))
  })

  test('FIFO at result path is refused without blocking', async () => {
    spawnSync('mkfifo', [join(dir, RESULT_FILENAME)])
    const res = await call('/api/result', { headers: auth })
    expect(res.status).toBe(403)
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.resultFile.refused).toContain('not a regular file')
    unlinkSync(join(dir, RESULT_FILENAME))
  })

  test('oversize result file is capped, not transported', async () => {
    writeFileSync(join(dir, RESULT_FILENAME), 'x'.repeat(2 * 1024 * 1024 + 1))
    const res = await call('/api/result', { headers: auth })
    expect(res.status).toBe(413)
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.resultFile.tooLarge).toBe(true)
    expect(state.repo.resultFile.sha256).toBeNull()
    unlinkSync(join(dir, RESULT_FILENAME))
  })

  test('legacy v1 result file is read when no v3 file exists', async () => {
    writeFileSync(join(dir, RESULT_FILENAME_V1), '{"legacy":true}')
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    expect(state.repo.dirty).toBe(false)
    expect(state.repo.changedFiles).toEqual([])
    expect(state.repo.resultFile.name).toBe(RESULT_FILENAME_V1)
    expect(state.repo.resultFile.exists).toBe(true)
    const fetched = await (await call('/api/result', { headers: auth })).json()
    expect(fetched.content).toBe('{"legacy":true}')
    expect(fetched.resultFile.name).toBe(RESULT_FILENAME_V1)
  })

  test('v3 result file is preferred over v1; both excluded from dirty/diff', async () => {
    writeFileSync(join(dir, RESULT_FILENAME_V3), '{"v3":true}')
    const state = await (await call('/api/repo/state', { headers: auth })).json()
    // Both transport files present, neither dirties the tree.
    expect(state.repo.dirty).toBe(false)
    expect(state.repo.changedFiles).toEqual([])
    expect(state.repo.resultFile.name).toBe(RESULT_FILENAME_V3)
    const fetched = await (await call('/api/result', { headers: auth })).json()
    expect(fetched.content).toBe('{"v3":true}')
    expect(fetched.resultFile.name).toBe(RESULT_FILENAME_V3)
    unlinkSync(join(dir, RESULT_FILENAME_V3))
    unlinkSync(join(dir, RESULT_FILENAME_V1))
    const gone = await (await call('/api/repo/state', { headers: auth })).json()
    expect(gone.repo.resultFile.exists).toBe(false)
    expect(gone.repo.resultFile.name).toBe(RESULT_FILENAME_V3)
  })
})

describe('same-origin bridge-served workspace', () => {
  test('pair + poll GET without Origin succeeds when origin is the bridge itself', async () => {
    const own = createBridge({ repo: dir, port: 0, pairingCode: '654321', log: () => {} })
    try {
      const ownBase = `http://127.0.0.1:${own.server.port}`
      const paired = await fetch(`${ownBase}/api/pair`, {
        method: 'POST',
        headers: { origin: ownBase, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '654321' }),
      })
      expect(paired.status).toBe(200)
      const { token } = await paired.json()
      // Browser same-origin GET: no Origin header, Sec-Fetch-Site set.
      const state = await fetch(`${ownBase}/api/repo/state`, {
        headers: { authorization: `Bearer ${token}`, 'sec-fetch-site': 'same-origin' },
      })
      expect(state.status).toBe(200)
      expect((await state.json()).repo.branch).toBe('main')
    } finally {
      own.stop()
    }
  })
})

describe('parseNumstat', () => {
  test('binary, rename, result-file exclusion, truncation', () => {
    const raw = [
      '1\t0\ta.txt', '-\t-\timg.png', `5\t5\t${RESULT_FILENAME_V3}`,
      `3\t3\t${RESULT_FILENAME_V1}`,
      '2\t1\t', 'old.txt', 'new.txt', '',
    ].join('\0')
    const diff = parseNumstat(raw)
    expect(diff.totalFiles).toBe(3)
    expect(diff.files.find((f) => f.path === 'img.png')?.binary).toBe(true)
    expect(diff.files.find((f) => f.path === 'new.txt')?.additions).toBe(2)
    const many = Array.from({ length: 250 }, (_, i) => `1\t0\tf${i}.txt`).join('\0')
    const capped = parseNumstat(many)
    expect(capped.files.length).toBe(200)
    expect(capped.totalFiles).toBe(250)
    expect(capped.truncated).toBe(true)
    expect(capped.additions).toBe(250)
    // Complete path set is computed before the display cap, so a
    // truncated display list can still be verified exactly.
    expect(capped.paths).toHaveLength(250)
    expect(capped.paths).toContain('f249.txt')
    expect(diff.paths?.sort()).toEqual(['a.txt', 'img.png', 'new.txt'])
  })
})

describe('result-watch pure logic', () => {
  const result = (importedAt: string): ImportedResult => ({
    kind: 'bikinpakeai-result', schemaVersion: 1, ctxId: 'ctx-1',
    project: { name: 'P' }, agent: { name: 'Pi' }, status: 'completed',
    summary: 's', tasks: [], changedFiles: [{ path: 'a.txt', change: 'modified' }],
    commit: null, verification: [], artifacts: [], notes: [], importedAt,
  }) as ImportedResult

  test('same content ignores importedAt only', () => {
    expect(sameResultContent(result('2026-01-01'), result('2026-01-02'))).toBe(true)
    const other = { ...result('2026-01-01'), summary: 'different' }
    expect(sameResultContent(result('2026-01-01'), other)).toBe(false)
  })

  test('changed-file comparison labels both sets', () => {
    expect(compareChangedFiles(['a', 'b'], ['b', 'c'])).toEqual({
      both: ['b'], onlyReported: ['a'], onlyObserved: ['c'],
    })
  })

  test('accept revalidates: intervening checklist edits survive, stale ctx rejected', () => {
    const text = JSON.stringify({
      kind: 'bikinpakeai-result', schemaVersion: 1, ctxId: 'ctx-1',
      project: { name: 'P' }, agent: { name: 'Pi' }, status: 'completed',
      summary: 's', tasks: [{ id: 'impl-01', status: 'done' }],
      changedFiles: [], commit: null, verification: [], artifacts: [], notes: [],
    })
    const pending = {
      key: 'k', meta: { name: RESULT_FILENAME, exists: true, size: 1, mtimeMs: 1, sha256: 'k', tooLarge: false },
      applied: null, errors: [], text,
    }
    // Preview was computed when checklist was [false, false]; user then
    // checked impl-02 manually. Accept must keep that edit.
    const fresh = revalidatePending(pending, (t) => applyResultImport({
      text: t, expectedCtxId: 'ctx-1', projectName: 'P',
      boardTaskIds: [], implementation: [false, true],
    }))
    expect(fresh.ok).toBe(true)
    if (fresh.ok) expect(fresh.value.implementation).toEqual([true, true])
    // Spec changed since preview: accept is rejected, nothing applied.
    const stale = revalidatePending(pending, (t) => applyResultImport({
      text: t, expectedCtxId: 'ctx-2', projectName: 'P',
      boardTaskIds: [], implementation: [false, true],
    }))
    expect(stale.ok).toBe(false)
  })

  test('file key uses hash, falls back to refused/size/mtime', () => {
    const meta = {
      name: RESULT_FILENAME, exists: true, size: 3, mtimeMs: 9,
      sha256: 'abc', tooLarge: false,
    }
    expect(resultFileKey(meta)).toBe('abc')
    expect(resultFileKey({ ...meta, sha256: null, tooLarge: true }))
      .toBe('too-large:3:9')
  })
})

describe('readResultFile fail-closed (Gemini PR #16 P2)', () => {
  test('symlinked v3 + valid v1 fails closed on v3, never falls back', () => {
    const repo = mkdtempSync(join(tmpdir(), 'bikinpakeai-result-v3-'))
    try {
      writeFileSync(join(repo, 'elsewhere.json'), '{"v3":true}')
      symlinkSync(join(repo, 'elsewhere.json'), join(repo, RESULT_FILENAME_V3))
      writeFileSync(join(repo, RESULT_FILENAME_V1), '{"legacy":true}')
      const read = readResultFile(repo)
      expect(read.meta.name).toBe(RESULT_FILENAME_V3)
      expect(read.meta.refused).toContain('symlink')
      expect(read.content).toBeNull()
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('absent v3 + symlinked v1 surfaces the v1 refusal', () => {
    const repo = mkdtempSync(join(tmpdir(), 'bikinpakeai-result-v1-'))
    try {
      writeFileSync(join(repo, 'elsewhere.json'), '{"legacy":true}')
      symlinkSync(join(repo, 'elsewhere.json'), join(repo, RESULT_FILENAME_V1))
      const read = readResultFile(repo)
      expect(read.meta.name).toBe(RESULT_FILENAME_V1)
      expect(read.meta.refused).toContain('symlink')
      expect(read.content).toBeNull()
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

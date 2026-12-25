import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app'
import { backupDatabase, getNote, listNotes, openDatabase } from '../src/db'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'template-hono-sqlite-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('CRUD API validates input and returns 404s', async () => {
  const db = openDatabase(join(tempDir(), 'data', 'app.sqlite'))
  const app = createApp(db)
  try {
    expect((await app.request('/health')).status).toBe(200)
    expect((await app.request('/')).status).toBe(200)
    const invalid = await app.request('/api/notes', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: ' ' }),
    })
    expect(invalid.status).toBe(400)

    const createdResponse = await app.request('/api/notes', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Pertama', body: 'isi' }),
    })
    expect(createdResponse.status).toBe(201)
    const { note } = await createdResponse.json() as { note: { id: number } }

    const patched = await app.request(`/api/notes/${note.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Diubah', body: 'isi baru' }),
    })
    expect(patched.status).toBe(200)
    expect(getNote(db, note.id)?.title).toBe('Diubah')

    // PATCH is partial: omitted fields are preserved, explicit '' clears body.
    const titleOnly = await app.request(`/api/notes/${note.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Judul saja' }),
    })
    expect(titleOnly.status).toBe(200)
    expect(getNote(db, note.id)).toMatchObject({ title: 'Judul saja', body: 'isi baru' })
    const bodyOnly = await app.request(`/api/notes/${note.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'body saja' }),
    })
    expect(bodyOnly.status).toBe(200)
    expect(getNote(db, note.id)).toMatchObject({ title: 'Judul saja', body: 'body saja' })
    const explicitClear = await app.request(`/api/notes/${note.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: '' }),
    })
    expect(explicitClear.status).toBe(200)
    expect(getNote(db, note.id)).toMatchObject({ title: 'Judul saja', body: '' })
    for (const badPatch of [{}, { title: ' ' }, { body: 42 }]) {
      const rejected = await app.request(`/api/notes/${note.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(badPatch),
      })
      expect(rejected.status).toBe(400)
    }
    expect(getNote(db, note.id)).toMatchObject({ title: 'Judul saja', body: '' })
    expect((await app.request('/api/notes/999', { method: 'DELETE' })).status).toBe(404)
    expect((await app.request(`/api/notes/${note.id}`, { method: 'DELETE' })).status).toBe(204)
    expect(listNotes(db)).toEqual([])
  } finally { db.close() }
})

test('pragmas and idempotent migrations survive reopen', () => {
  const path = join(tempDir(), 'data', 'app.sqlite')
  let db = openDatabase(path)
  db.query("INSERT INTO notes (title, body) VALUES ('tetap', 'sesudah reopen')").run()
  expect(db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
  expect(db.query<{ synchronous: number }, []>('PRAGMA synchronous').get()?.synchronous).toBe(2) // FULL
  expect(db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
  expect(db.query<{ timeout: number }, []>('PRAGMA busy_timeout').get()?.timeout).toBe(5000)
  db.close()

  db = openDatabase(path) // migration version 1 must not run twice
  try {
    expect(listNotes(db).map((note) => note.title)).toEqual(['tetap'])
    expect(db.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM schema_migrations').get()?.count).toBe(1)
  } finally { db.close() }
})

test('VACUUM INTO backup restores into a separate database file', () => {
  const dir = tempDir()
  const db = openDatabase(join(dir, 'data', 'app.sqlite'))
  const backupPath = join(dir, 'backups', 'snapshot.sqlite')
  try {
    db.query("INSERT INTO notes (title, body) VALUES ('backup', 'roundtrip')").run()
    expect(backupDatabase(db, backupPath)).toBe(backupPath)
    expect(() => backupDatabase(db, backupPath)).toThrow('already exists')
  } finally { db.close() }

  const restored = openDatabase(backupPath)
  try {
    expect(listNotes(restored)).toMatchObject([{ title: 'backup', body: 'roundtrip' }])
  } finally { restored.close() }
})

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') })
  const port = probe.port
  probe.stop(true)
  if (!port) throw new Error('probe server did not bind a port')
  return port
}

async function waitForHealth(port: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return
    } catch { /* server still starting */ }
    await Bun.sleep(25)
  }
  throw new Error(`server on ${port} did not become healthy`)
}

test('data persists across a real server process restart', async () => {
  const dataDir = join(tempDir(), 'persistent-data')
  const port = await freePort()
  const env = { ...process.env, PORT: String(port), APP_DATA_DIR: dataDir }
  const start = () => Bun.spawn(['bun', 'src/server.ts'], {
    cwd: join(import.meta.dir, '..'), env, stdout: 'pipe', stderr: 'pipe',
  })

  let server = start()
  try {
    await waitForHealth(port)
    const created = await fetch(`http://127.0.0.1:${port}/api/notes`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'restart-proof', body: 'ditulis proses pertama' }),
    })
    expect(created.status).toBe(201)
  } finally {
    server.kill('SIGTERM')
    await server.exited
  }

  server = start()
  try {
    await waitForHealth(port)
    const response = await fetch(`http://127.0.0.1:${port}/api/notes`)
    const data = await response.json() as { notes: Array<{ title: string; body: string }> }
    expect(data.notes).toMatchObject([{ title: 'restart-proof', body: 'ditulis proses pertama' }])
  } finally {
    server.kill('SIGTERM')
    await server.exited
  }
}, 15_000)

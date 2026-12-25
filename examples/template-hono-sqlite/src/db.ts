import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export type Note = {
  id: number
  title: string
  body: string
  createdAt: string
  updatedAt: string
}

type NoteRow = {
  id: number
  title: string
  body: string
  created_at: string
  updated_at: string
}

const MIGRATIONS: ReadonlyArray<readonly [number, string]> = [
  [1, `
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
      body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX notes_updated_at_idx ON notes(updated_at DESC, id DESC);
  `],
]

export function databasePathFromEnv(env: Record<string, string | undefined> = Bun.env): string {
  if (env.DATABASE_PATH?.trim()) return resolve(env.DATABASE_PATH.trim())
  const dataDir = env.APP_DATA_DIR?.trim() || './data'
  return join(resolve(dataDir), 'app.sqlite')
}

export function openDatabase(path = databasePathFromEnv()): Database {
  const absolutePath = resolve(path)
  mkdirSync(dirname(absolutePath), { recursive: true })
  const db = new Database(absolutePath, { create: true, strict: true })
  try {
    // WAL + FULL is the durable local-file configuration used by this template.
    // foreign_keys is per-connection in SQLite, so set it on every open.
    const journal = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode = WAL').get()
    if (journal?.journal_mode.toLowerCase() !== 'wal') throw new Error('SQLite WAL mode was not enabled')
    db.exec('PRAGMA synchronous = FULL')
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA busy_timeout = 5000')
    migrate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function migrate(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`)
  const hasVersion = db.query<{ found: number }, [number]>(
    'SELECT 1 AS found FROM schema_migrations WHERE version = ?',
  )
  const recordVersion = db.query('INSERT INTO schema_migrations (version) VALUES (?)')
  const apply = db.transaction(() => {
    for (const [version, sql] of MIGRATIONS) {
      if (hasVersion.get(version)) continue
      db.exec(sql)
      recordVersion.run(version)
    }
  })
  // IMMEDIATE prevents two simultaneous starts from racing the same migration.
  apply.immediate()
}

function toNote(row: NoteRow): Note {
  return { id: row.id, title: row.title, body: row.body, createdAt: row.created_at, updatedAt: row.updated_at }
}

export function listNotes(db: Database): Note[] {
  return db.query<NoteRow, []>(
    'SELECT id, title, body, created_at, updated_at FROM notes ORDER BY updated_at DESC, id DESC',
  ).all().map(toNote)
}

export function getNote(db: Database, id: number): Note | null {
  const row = db.query<NoteRow, [number]>(
    'SELECT id, title, body, created_at, updated_at FROM notes WHERE id = ?',
  ).get(id)
  return row ? toNote(row) : null
}

export function createNote(db: Database, input: { title: string; body: string }): Note {
  const row = db.query<NoteRow, [string, string]>(
    `INSERT INTO notes (title, body) VALUES (?, ?)
     RETURNING id, title, body, created_at, updated_at`,
  ).get(input.title, input.body)
  if (!row) throw new Error('Note insert returned no row')
  return toNote(row)
}

export function updateNote(db: Database, id: number, input: { title: string | null; body: string | null }): Note | null {
  const row = db.query<NoteRow, [string | null, string | null, number]>(
    `UPDATE notes
     SET title = COALESCE(?, title), body = COALESCE(?, body), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?
     RETURNING id, title, body, created_at, updated_at`,
  ).get(input.title, input.body, id)
  return row ? toNote(row) : null
}

export function deleteNote(db: Database, id: number): boolean {
  return db.query('DELETE FROM notes WHERE id = ?').run(id).changes === 1
}

/**
 * Consistent online snapshot. The destination must be a new path; VACUUM INTO
 * deliberately refuses to overwrite an existing file. Export it off-host.
 */
export function backupDatabase(db: Database, destination: string): string {
  const absoluteDestination = resolve(destination)
  if (existsSync(absoluteDestination)) throw new Error(`Backup destination already exists: ${absoluteDestination}`)
  mkdirSync(dirname(absoluteDestination), { recursive: true })
  db.query('VACUUM INTO ?').run(absoluteDestination)
  return absoluteDestination
}

export function assertProductionDataPath(path: string, env: Record<string, string | undefined> = Bun.env): void {
  if (env.NODE_ENV === 'production' && !isAbsolute(env.DATABASE_PATH ?? env.APP_DATA_DIR ?? '')) {
    throw new Error('In production set DATABASE_PATH or APP_DATA_DIR to an absolute private data path')
  }
  if (!isAbsolute(path)) throw new Error('Database path must resolve to an absolute path')
}

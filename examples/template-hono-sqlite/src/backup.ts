import { join, resolve } from 'node:path'
import { backupDatabase, databasePathFromEnv, openDatabase } from './db'

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const destination = resolve(process.argv[2] ?? join('backups', `app-${stamp}.sqlite`))
const db = openDatabase(databasePathFromEnv())
try {
  console.log(`backup written: ${backupDatabase(db, destination)}`)
  console.log('Export this file off-host; a same-host copy is not a complete backup.')
} finally {
  db.close()
}

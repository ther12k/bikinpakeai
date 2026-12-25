import { createApp } from './app'
import { assertProductionDataPath, databasePathFromEnv, openDatabase } from './db'

const databasePath = databasePathFromEnv()
assertProductionDataPath(databasePath)
const db = openDatabase(databasePath)
const app = createApp(db)
const port = Number(Bun.env.PORT ?? 3000)
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Invalid PORT: ${Bun.env.PORT}`)

const server = Bun.serve({ port, fetch: app.fetch })
console.log(`template-hono-sqlite listening on http://localhost:${server.port} db=${databasePath}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.stop(true)
    db.close()
    process.exit(0)
  })
}

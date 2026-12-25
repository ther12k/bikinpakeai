import { createApp } from './app'
import { assertProductionDataPath, databasePathFromEnv, openDatabase } from './db'

const databasePath = databasePathFromEnv()
assertProductionDataPath(databasePath)
const db = openDatabase(databasePath)
const app = createApp(db)
const port = Number(Bun.env.PORT ?? 3000)
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Invalid PORT: ${Bun.env.PORT}`)

// No auth in this template: loopback by default, explicit HOST opt-in to expose.
const hostname = Bun.env.HOST?.trim() || '127.0.0.1'
const server = Bun.serve({ hostname, port, fetch: app.fetch })
console.log(`template-hono-sqlite listening on http://${hostname}:${server.port} db=${databasePath}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.stop(true)
    db.close()
    process.exit(0)
  })
}

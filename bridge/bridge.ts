// bikinpakeai local bridge — read-only slice (M2 PR #9, docs/LOCAL-BRIDGE.md).
//
//   bun bridge/bridge.ts --repo <path> [--port 4317] [--workspace <html>]
//
// Security contract (RFC, non-negotiable):
// - Loopback bind only (127.0.0.1), never 0.0.0.0.
// - Pairing: one-time code printed in this terminal, exchanged for a
//   per-process session token kept in memory only.
// - Origin: only http(s) loopback origins may pair or call the API.
//   Opaque origins ("null", file:// artifacts) are refused even with a
//   token — fail-closed by default. Serve the workspace from loopback
//   (vite dev/preview, or --workspace <built index.html> here).
// - Exactly one bound repository, chosen at startup. Reads are fixed
//   git invocations (rev-parse / branch / status); there is no command
//   endpoint, no filesystem API, and no writes in this slice.

import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'

export type BridgeOptions = {
  repo: string
  port?: number
  workspaceFile?: string
  pairingCode?: string
  log?: (line: string) => void
}

const MAX_PAIR_ATTEMPTS = 5

function git(repo: string, args: string[]): string {
  const run = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (run.status !== 0)
    throw new Error(`git ${args[0]} failed: ${(run.stderr || '').trim()}`)
  return run.stdout
}

/** Canonical repo root; rejects non-repos and symlink escapes by
 * resolving the real path and requiring git's toplevel to match it. */
export function resolveRepoRoot(path: string): string {
  const real = realpathSync(resolve(path))
  if (!statSync(real).isDirectory()) throw new Error(`not a directory: ${path}`)
  const top = realpathSync(git(real, ['rev-parse', '--show-toplevel']).trim())
  if (top !== real)
    throw new Error(`--repo must be the repository root (toplevel is ${top})`)
  return real
}

export function readRepoState(repo: string) {
  const head = git(repo, ['rev-parse', 'HEAD']).trim()
  const branch =
    git(repo, ['branch', '--show-current']).trim() || '(detached HEAD)'
  const porcelain = git(repo, ['status', '--porcelain=v1', '-z'])
  const changedFiles: { path: string; status: string }[] = []
  const entries = porcelain.split('\0').filter(Boolean)
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const status = entry.slice(0, 2).trim() || '??'
    changedFiles.push({ path: entry.slice(3), status })
    // Rename/copy entries carry the original path as the next NUL field.
    if (/[RC]/.test(entry.slice(0, 2))) i++
  }
  return {
    repoName: basename(repo),
    repoId: createHash('sha256').update(repo).digest('hex').slice(0, 16),
    branch,
    head,
    dirty: changedFiles.length > 0,
    changedFiles,
    observedAt: new Date().toISOString(),
  }
}

/** Only loopback http(s) origins are a known workspace identity. */
export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin || origin === 'null') return false
  try {
    const url = new URL(origin)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
    )
  } catch {
    return false
  }
}

const safeEqual = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export function createBridge(options: BridgeOptions) {
  const repo = resolveRepoRoot(options.repo)
  const log = options.log ?? console.log
  let pairingCode =
    options.pairingCode ??
    String(randomBytes(3).readUIntBE(0, 3) % 1_000_000).padStart(6, '0')
  // Explicit pairing state machine: pending -> consumed | locked |
  // expired. Terminal states reject every later pairing attempt; a
  // second pairing can never mint a token (restart the bridge instead).
  let pairingState: 'pending' | 'consumed' | 'locked' | 'expired' = 'pending'
  const pairingExpiresAt = Date.now() + 5 * 60_000
  let pairAttempts = 0
  let token: string | null = null
  // Token is bound to the exact workspace origin that paired; another
  // loopback origin (different port/app) is a different workspace.
  let pairedOrigin: string | null = null

  const json = (body: unknown, status: number, origin: string | null) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'content-type': 'application/json',
        ...(isAllowedOrigin(origin)
          ? { 'access-control-allow-origin': origin! }
          : {}),
        'cache-control': 'no-store',
      },
    })

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port ?? 4317,
    async fetch(req) {
      const url = new URL(req.url)
      const origin = req.headers.get('origin')
      if (req.method === 'OPTIONS') {
        if (!isAllowedOrigin(origin)) return json({ error: 'origin refused' }, 403, origin)
        return new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-origin': origin!,
            'access-control-allow-methods': 'GET, POST',
            'access-control-allow-headers': 'authorization, content-type',
          },
        })
      }
      // Optional: serve the built standalone workspace from loopback so
      // pairing has a known origin (RFC distribution model).
      if (req.method === 'GET' && url.pathname === '/' && options.workspaceFile) {
        return new Response(readFileSync(options.workspaceFile), {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        })
      }
      if (!url.pathname.startsWith('/api/'))
        return json({ error: 'not found' }, 404, origin)
      // Fail-closed: opaque/unknown origins never reach pairing or data.
      if (!isAllowedOrigin(origin))
        return json(
          { error: 'origin refused: pair from a loopback-served workspace (file:// is fail-closed)' },
          403,
          origin,
        )
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        // Reserve the attempt synchronously, before any await, so
        // concurrent requests cannot slip past the attempt limit.
        if (pairingState === 'pending' && Date.now() > pairingExpiresAt)
          pairingState = 'expired'
        if (pairingState !== 'pending')
          return json(
            { error: `pairing ${pairingState}: restart the bridge for a new code` },
            pairingState === 'locked' ? 429 : 409,
            origin,
          )
        pairAttempts++
        if (pairAttempts > MAX_PAIR_ATTEMPTS) {
          pairingState = 'locked'
          return json({ error: 'pairing locked: restart the bridge for a new code' }, 429, origin)
        }
        const body = (await req.json().catch(() => null)) as { code?: unknown } | null
        if (pairingState !== 'pending')
          return json({ error: `pairing ${pairingState}` }, 409, origin)
        if (!pairingCode || !body || typeof body.code !== 'string' || !body.code || !safeEqual(body.code, pairingCode)) {
          if (pairAttempts >= MAX_PAIR_ATTEMPTS) pairingState = 'locked'
          return json({ error: 'invalid pairing code' }, 401, origin)
        }
        if (Date.now() > pairingExpiresAt) {
          pairingState = 'expired'
          return json({ error: 'pairing expired: restart the bridge for a new code' }, 409, origin)
        }
        // One-time code: consumed terminally; token in memory only,
        // bound to this exact origin.
        pairingState = 'consumed'
        pairingCode = ''
        pairedOrigin = origin
        token = randomBytes(32).toString('hex')
        log('Paired with workspace.')
        return json({ token, repo: readRepoState(repo) }, 200, origin)
      }
      const auth = req.headers.get('authorization') ?? ''
      if (!token || origin !== pairedOrigin || !safeEqual(auth, `Bearer ${token}`))
        return json({ error: 'not paired' }, 401, origin)
      if (req.method === 'GET' && url.pathname === '/api/repo/state')
        return json({ repo: readRepoState(repo) }, 200, origin)
      if (req.method === 'POST' && url.pathname === '/api/disconnect') {
        token = null
        pairedOrigin = null
        log('Workspace disconnected; token invalidated.')
        return json({ ok: true }, 200, origin)
      }
      return json({ error: 'not found' }, 404, origin)
    },
  })

  return {
    server,
    repo,
    pairingCode: () => pairingCode,
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }
  const repo = flag('--repo') ?? process.cwd()
  const port = Number(flag('--port') ?? 4317)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid --port: ${flag('--port')}`)
    process.exit(2)
  }
  const workspace = flag('--workspace')
  if (workspace) {
    try {
      if (!statSync(workspace).isFile()) throw new Error('not a file')
    } catch {
      console.error(`--workspace file not found: ${workspace}`)
      process.exit(2)
    }
  }
  const bridge = createBridge({ repo, port, workspaceFile: workspace })
  console.log(`bikinpakeai bridge (read-only) bound to ${bridge.repo}`)
  console.log(`Listening on http://127.0.0.1:${bridge.server.port} — loopback only`)
  console.log(`Pairing code: ${bridge.pairingCode()}`)
  console.log('In bikinpakeai Development, connect the local bridge and enter this code.')
}

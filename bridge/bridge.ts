// bikinpakeai local bridge — read-only slices 1+2 (M2 PR #9/#11,
// docs/LOCAL-BRIDGE.md): repo state, result-file watching, real diff.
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
//   git invocations (rev-parse / branch / status / diff / show) plus
//   allowlisted result files at the repo root (bikinpakeai-result.v3.json
//   preferred, legacy bikinpakeai-result.v1.json still read; both
//   symlink-refused, size-capped); there is no command endpoint,
//   no general filesystem API, and no writes.

import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync, watch } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import {
  extractTitle,
  validatePreviewUrl,
  validateRedirect,
  type PreviewProbe,
} from '../src/preview-probe'

export type BridgeOptions = {
  repo: string
  port?: number
  workspaceFile?: string
  pairingCode?: string
  log?: (line: string) => void
}

const MAX_PAIR_ATTEMPTS = 5
export const RESULT_FILENAME_V3 = 'bikinpakeai-result.v3.json'
export const RESULT_FILENAME_V1 = 'bikinpakeai-result.v1.json'
/** Current result filename; the legacy v1 name is still watched/read. */
export const RESULT_FILENAME = RESULT_FILENAME_V3
/** Allowlisted result transport files, preferred first. */
export const RESULT_FILENAMES = [RESULT_FILENAME_V3, RESULT_FILENAME_V1] as const
const isResultFilename = (name: string): boolean =>
  (RESULT_FILENAMES as readonly string[]).includes(name)
/** Matches MAX_RESULT_BYTES in src/handoff-contract.ts. */
export const MAX_RESULT_BYTES = 2 * 1024 * 1024
const MAX_DIFF_FILES = 200
/** Complete path set cap: paths are returned whole (before the
 * display cap) so the workspace can verify the reported set exactly;
 * beyond this the set is omitted and verification is count-only. */
const MAX_DIFF_PATHS = 10_000
const MAX_PROBE_BYTES = 64 * 1024
const PROBE_TIMEOUT_MS = 3000
const MAX_PROBE_REDIRECTS = 3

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
    // The result transport files at the repo root are not source
    // changes; they are reported separately as resultFile and must not
    // dirty the tree evidence pin (docs/LOCAL-BRIDGE.md slice 2).
    if (!isResultFilename(entry.slice(3)))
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
    diff: readWorkingDiff(repo),
    resultFile: readResultFile(repo).meta,
    observedAt: new Date().toISOString(),
  }
}


export type DiffFile = {
  path: string
  additions: number | null
  deletions: number | null
  binary: boolean
}
export type DiffSummary = {
  files: DiffFile[]
  totalFiles: number
  additions: number
  deletions: number
  truncated: boolean
  /** Complete observed path set before the display cap; absent when
   * over MAX_DIFF_PATHS (verification then degrades to count-only). */
  paths?: string[]
  commit?: string
  baseCommit?: string | null
  baseKind?: 'range' | 'empty-tree' | 'single-commit'
}

/** Parse `git diff/show --numstat -z`. Rename entries carry an empty
 * path field followed by old and new paths as separate NUL fields. */
export function parseNumstat(raw: string): DiffSummary {
  const fields = raw.split('\0')
  const all: DiffFile[] = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]
    if (!field) continue
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(field)
    if (!match) continue
    let path = match[3]
    if (!path) {
      // Rename/copy: next fields are old path, new path.
      path = fields[i + 2] ?? ''
      i += 2
    }
    if (!path || isResultFilename(path)) continue
    const binary = match[1] === '-' || match[2] === '-'
    all.push({
      path,
      additions: binary ? null : Number(match[1]),
      deletions: binary ? null : Number(match[2]),
      binary,
    })
  }
  return {
    files: all.slice(0, MAX_DIFF_FILES),
    ...(all.length <= MAX_DIFF_PATHS
      ? { paths: all.map((f) => f.path) }
      : {}),
    totalFiles: all.length,
    additions: all.reduce((n, f) => n + (f.additions ?? 0), 0),
    deletions: all.reduce((n, f) => n + (f.deletions ?? 0), 0),
    truncated: all.length > MAX_DIFF_FILES,
  }
}

const excludeResult = [
  '--', '.',
  ...RESULT_FILENAMES.map((name) => `:(exclude)${name}`),
]

/** Observed working-tree diff vs HEAD (staged + unstaged). Untracked
 * files have no diff yet; they appear in changedFiles status only.
 * The result transport file is excluded: it is not source change. */
export function readWorkingDiff(repo: string): DiffSummary {
  return parseNumstat(git(repo, ['diff', 'HEAD', '--numstat', '-z', ...excludeResult]))
}

/** Observed diff of one commit already in the bound repo. The sha is
 * validated as hex and resolved by git; no other ref/path is accepted.
 * With `base` (PR #17 S1b) the observed diff is the whole run range
 * base..head, so a multi-commit run's reported changed files are
 * checked against everything the run changed, not just its last
 * commit. `base: 'none'` is an explicit null base (new repository):
 * the diff runs from the empty tree. Legacy results have no base and
 * keep the single-commit diff. */
export function readCommitDiff(repo: string, sha: string, base?: string) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('invalid commit sha')
  const commit = git(repo, ['rev-parse', '--verify', `${sha}^{commit}`]).trim()
  if (base === undefined) {
    const diff = {
      ...parseNumstat(
        git(repo, ['show', '--numstat', '-z', '--format=', commit, ...excludeResult]),
      ),
      commit,
      baseCommit: null,
      baseKind: 'single-commit' as const,
    }
    return { commit, base: null as string | null, diff }
  }
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
  let baseCommit: string | null
  let from: string
  if (base === 'none') {
    baseCommit = null
    from = EMPTY_TREE
  } else {
    if (!/^[0-9a-f]{7,40}$/i.test(base)) throw new Error('invalid base sha')
    baseCommit = git(repo, ['rev-parse', '--verify', `${base}^{commit}`]).trim()
    from = baseCommit
  }
  const diff = {
    ...parseNumstat(
      git(repo, ['diff', '--numstat', '-z', `${from}..${commit}`, ...excludeResult]),
    ),
    commit,
    baseCommit,
    baseKind: (baseCommit === null ? 'empty-tree' : 'range') as
      | 'empty-tree'
      | 'range',
  }
  return { commit, base: baseCommit, diff }
}

export type ResultFileMeta = {
  name: string
  exists: boolean
  size: number
  mtimeMs: number
  sha256: string | null
  tooLarge: boolean
  refused?: string
}

/** Read one allowlisted result file by name. O_NOFOLLOW + fstat on the open
 * descriptor: a symlink (even to inside the repo) or a non-regular
 * file is refused, and the size cap is checked before reading. The
 * bridge transports bytes only — contract validation is the
 * workspace's job, exactly as for manual import. */
function readResultFileNamed(
  repo: string,
  filename: string,
): { meta: ResultFileMeta; content: string | null } {
  const absent: ResultFileMeta = {
    name: filename, exists: false, size: 0, mtimeMs: 0,
    sha256: null, tooLarge: false,
  }
  if (constants.O_NOFOLLOW === undefined || constants.O_NONBLOCK === undefined)
    return {
      meta: { ...absent, exists: true, refused: 'result file refused: no-follow/nonblocking open unavailable on this platform' },
      content: null,
    }
  let fd: number
  try {
    fd = openSync(
      join(repo, filename),
      // O_NONBLOCK: a FIFO/device at the result path must not block
      // the bridge before the regular-file check can refuse it.
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { meta: absent, content: null }
    // ELOOP = symlink under O_NOFOLLOW; anything else is refused too.
    return {
      meta: { ...absent, exists: true, refused: 'result file is not a regular file (symlinks are refused)' },
      content: null,
    }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile())
      return {
        meta: { ...absent, exists: true, refused: 'result file is not a regular file' },
        content: null,
      }
    const meta: ResultFileMeta = {
      name: filename,
      exists: true,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      sha256: null,
      tooLarge: stat.size > MAX_RESULT_BYTES,
    }
    if (meta.tooLarge) return { meta, content: null }
    // Bounded read: never allocate/read past cap+1, even if the file
    // grows between fstat and read (or fstat understates it).
    const buffer = Buffer.alloc(MAX_RESULT_BYTES + 1)
    let total = 0
    while (total < buffer.length) {
      const n = readSync(fd, buffer, total, buffer.length - total, null)
      if (n === 0) break
      total += n
    }
    if (total > MAX_RESULT_BYTES)
      return { meta: { ...meta, size: total, tooLarge: true }, content: null }
    const bytes = buffer.subarray(0, total)
    meta.sha256 = createHash('sha256').update(bytes).digest('hex')
    return { meta, content: bytes.toString('utf8') }
  } finally {
    closeSync(fd)
  }
}



/** Read the allowlisted result file: v3 is preferred when present
 * (including present-but-refused/oversize — fail closed, never fall
 * back to a legacy file hiding behind a bad v3 one); the legacy v1
 * file is read only when no v3 file exists. `meta.name` always names
 * the actual file the metadata/content came from. */
export function readResultFile(repo: string): {
  meta: ResultFileMeta
  content: string | null
} {
  const v3 = readResultFileNamed(repo, RESULT_FILENAME_V3)
  // Fail closed: a refused v3 (symlink/non-regular/unreadable) must
  // never fall back to a legacy v1 file hiding behind it, and a
  // refused v1 must surface instead of reading as absent (Gemini
  // PR #16 P2). `refused` is checked explicitly, not only `exists`.
  if (v3.meta.exists || v3.meta.refused) return v3
  const v1 = readResultFileNamed(repo, RESULT_FILENAME_V1)
  if (v1.meta.exists || v1.meta.refused) return v1
  return v3 // neither exists: report the preferred v3 name as absent
}

/** Read-only reachability probe of a user-provided loopback preview
 * URL (slice 3). One GET, no forwarded headers/body, redirects manual
 * and same-origin only, response read bounded for <title> only — the
 * body is never returned. The bridge never starts the dev server. */
export async function probePreview(
  repo: string,
  input: unknown,
): Promise<PreviewProbe> {
  const state = readRepoState(repo)
  const base = {
    url: typeof input === 'string' ? input : '',
    finalUrl: typeof input === 'string' ? input : '',
    reachable: false,
    status: null,
    title: null,
    contentType: null,
    redirects: 0,
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    repoHead: state.head,
    branch: state.branch,
    dirty: state.dirty,
  } satisfies PreviewProbe
  const checked = validatePreviewUrl(input)
  if (!checked.ok) return { ...base, error: checked.error }
  let url = checked.url
  const started = Date.now()
  // One shared deadline across redirect hops + body read (not per-hop).
  const deadline = started + PROBE_TIMEOUT_MS
  try {
    for (let hop = 0; ; hop++) {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        headers: { accept: 'text/html,*/*;q=0.1' },
      })
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => {})
        if (hop >= MAX_PROBE_REDIRECTS)
          return {
            ...base, url: checked.url.toString(), finalUrl: url.toString(),
            redirects: hop, latencyMs: Date.now() - started,
            error: 'too many preview redirects',
          }
        const next = validateRedirect(url, location)
        if (!next.ok)
          return {
            ...base, url: checked.url.toString(), finalUrl: url.toString(),
            redirects: hop, latencyMs: Date.now() - started,
            error: next.error,
          }
        url = next.url
        continue
      }
      // Bounded read: title only, never the whole body.
      let html = ''
      if (res.body) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let total = 0
        try {
          while (total < MAX_PROBE_BYTES) {
            const { done, value } = await reader.read()
            if (done) break
            // Decode only the remaining prefix: never past the cap.
            const slice = value.subarray(0, MAX_PROBE_BYTES - total)
            total += slice.byteLength
            html += decoder.decode(slice, { stream: true })
            if (/<\/title>/i.test(html)) break
          }
        } finally {
          await reader.cancel().catch(() => {})
        }
      }
      return {
        ...base,
        url: checked.url.toString(),
        finalUrl: url.toString(),
        reachable: true,
        status: res.status,
        title: extractTitle(html),
        contentType: res.headers.get('content-type'),
        redirects: hop,
        latencyMs: Date.now() - started,
      }
    }
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    return {
      ...base,
      url: checked.url.toString(),
      finalUrl: url.toString(),
      latencyMs: Date.now() - started,
      error:
        name === 'TimeoutError' || name === 'AbortError'
          ? `no answer within ${PROBE_TIMEOUT_MS} ms — is your dev server running?`
          : 'connection refused — is your dev server running on that port?',
    }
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
  // Result watching (slice 2): fs.watch on the repo root, filtered to
  // the allowlisted result filenames (v3 + legacy v1), debounced. The version counter rides on
  // repo state so the workspace notices between polls; metadata is
  // always recomputed fresh on read, so a missed fs event (atomic
  // rename, watcher failure) still surfaces on the next poll.
  let resultVersion = 0
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  let watcher: ReturnType<typeof watch> | null = null
  try {
    watcher = watch(repo, (_event, filename) => {
      if (!filename || !isResultFilename(filename)) return
      if (watchTimer) clearTimeout(watchTimer)
      watchTimer = setTimeout(() => { resultVersion++ }, 150)
    })
    watcher.on('error', () => { watcher = null })
  } catch {
    watcher = null // polling metadata remains the transport
  }
  const repoState = () => ({ ...readRepoState(repo), resultVersion })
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
      // Browsers omit Origin on same-origin GETs — exactly the
      // bridge-served workspace polling state/result/diff. Accept a
      // missing Origin only for a same-origin fetch to a loopback
      // Host (DNS-rebinding hosts are refused); the session token,
      // bound to that effective origin, is still required. Cross-site
      // requests always carry Origin and are judged by it.
      const host = req.headers.get('host') ?? ''
      const effectiveOrigin =
        req.headers.get('origin') ??
        (req.headers.get('sec-fetch-site') === 'same-origin' &&
        /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
          ? `http://${host}`
          : null)
      const origin = effectiveOrigin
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
        return json({ token, repo: repoState() }, 200, origin)
      }
      const auth = req.headers.get('authorization') ?? ''
      if (!token || origin !== pairedOrigin || !safeEqual(auth, `Bearer ${token}`))
        return json({ error: 'not paired' }, 401, origin)
      if (req.method === 'GET' && url.pathname === '/api/repo/state')
        return json({ repo: repoState() }, 200, origin)
      if (req.method === 'GET' && url.pathname === '/api/result') {
        const { meta, content } = readResultFile(repo)
        if (!meta.exists) return json({ error: 'no result file', resultFile: meta }, 404, origin)
        if (meta.refused) return json({ error: meta.refused, resultFile: meta }, 403, origin)
        if (meta.tooLarge)
          return json(
            { error: `result file exceeds ${MAX_RESULT_BYTES} bytes; trim verification output`, resultFile: meta },
            413, origin,
          )
        return json({ resultFile: meta, content }, 200, origin)
      }
      if (req.method === 'GET' && url.pathname === '/api/repo/commit-diff') {
        try {
          return json(
            readCommitDiff(
              repo,
              url.searchParams.get('sha') ?? '',
              url.searchParams.get('base') ?? undefined,
            ),
            200,
            origin,
          )
        } catch {
          return json({ error: 'commit not found in bound repository' }, 404, origin)
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/preview/probe') {
        const body = (await req.json().catch(() => null)) as
          | { url?: unknown; confirmed?: unknown }
          | null
        // The port allowlist is the user's explicit confirmation in
        // the workspace; without it the bridge probes nothing.
        if (!body || body.confirmed !== true)
          return json(
            { error: 'preview probe requires explicit user confirmation of the loopback URL' },
            400, origin,
          )
        const checked = validatePreviewUrl(body.url)
        if (!checked.ok) return json({ error: checked.error }, 400, origin)
        if (Number(checked.url.port) === server.port)
          return json({ error: 'preview URL points at the bridge itself' }, 400, origin)
        return json({ probe: await probePreview(repo, body.url) }, 200, origin)
      }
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
    stop: () => {
      watcher?.close()
      if (watchTimer) clearTimeout(watchTimer)
      server.stop(true)
    },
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
  console.log(`bikinpakeai bridge (read-only) bound to ${bridge.repo} — watching ${RESULT_FILENAMES.join(' + ')}`)
  console.log(`Listening on http://127.0.0.1:${bridge.server.port} — loopback only`)
  console.log(`Pairing code: ${bridge.pairingCode()}`)
  console.log('In bikinpakeai Development, connect the local bridge and enter this code.')
}

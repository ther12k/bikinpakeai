// bikinpakeai local bridge — read-only slices 1+2 (M2 PR #9/#11,
// docs/LOCAL-BRIDGE.md): repo state, result-file watching, real diff.
// M3 PR #18 adds ONE separately-authorized write capability, off by
// default: explicit handoff write (exact names, repo root only).
// M3 PR #19 adds a second, separate opt-in capability, also off by
// default: the locally verified runner (operator-allowlisted argv
// commands only, no shell — see below).
// M3 PR #20 adds a third, separate opt-in capability, also off by
// default: GitHub read-only observation (fixed GET endpoints on
// api.github.com; the token lives only in this process — see below).
// M4 PR #23 adds a fourth, separate opt-in capability, also off by
// default: Vercel read-only deployment observation (fixed GET
// endpoints on api.vercel.com; token env-only, same rules).
// BYOK bridge custody adds a fifth, separate opt-in capability,
// also off by default: spec assistant proposals (operator account
// + provider key env-only in this process; the workspace sends
// only its exact previewed context, never a key — see below).
//
//   bun bridge/bridge.ts --repo <path> [--port 4317] [--workspace <html>]
//                        [--allow-handoff-write]
//                        [--allow-verify-trusted-repo
//                         --verify-command '["bun","test","tests/"]']...
//                        [--github-repo owner/name]   (token via env
//                         BIKINPAKEAI_GITHUB_TOKEN, never a CLI arg)
//                        [--vercel-project <idOrName>
//                         [--vercel-team <teamIdOrSlug>]]  (token via
//                         env BIKINPAKEAI_VERCEL_TOKEN, never a CLI arg)
//                        [--spec-assistant-account <label>]  (key via
//                         env BIKINPAKEAI_OPENAI_API_KEY, never a CLI
//                         arg; no add-key UI exists)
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
//   symlink-refused, size-capped); there is no command endpoint and
//   no general filesystem API.
// - Writes: none unless --allow-handoff-write was given at startup
//   (pairing alone never grants it). The only writable names are
//   handoff.md + bikinpakeai-handoff.v3.json at the bound repo root,
//   content must validate as a digest-consistent v3 handoff whose
//   markdown is exactly its render, each write is an explicit
//   confirmed request bound to the previewed existing-file digests,
//   and each file lands by atomic rename. Manual download remains
//   the permanent path; nothing here executes the handoff.
// - Verification runner: none unless the operator allowlisted exact
//   argv commands at startup with --verify-command (repeatable JSON
//   argv arrays) AND explicitly acknowledged trusted-code-only
//   execution with --allow-verify-trusted-repo. Commands run as
//   ordinary host processes with the bridge user's filesystem/
//   network privileges: allowlist + env scrub are not isolation or
//   sandboxing, and no such claim is made. The workspace can only invoke an allowlisted
//   command by id — it can never supply a command, argv, shell
//   string, cwd, or environment. Runs spawn argv directly (no
//   shell) in the bound repo with a scrubbed environment (no
//   inherited secrets), a timeout, an output cap, and cancellation;
//   one run at a time. A record is minted only by this process and
//   binds runId/ctx/digests + observed repo/head; repository drift
//   during the run makes the outcome unknown, never passed. Manual
//   verification remains the permanent path.
// - GitHub observation: none unless the operator bound an explicit
//   owner/name with --github-repo AND supplied a token via the
//   BIKINPAKEAI_GITHUB_TOKEN environment variable (never a CLI arg,
//   never sent to the workspace, never logged, never persisted).
//   Fixed GET-only endpoints on api.github.com for the bound repo
//   and the exact local HEAD commit; no writes, no other hosts, no
//   redirects. "GitHub observed" is remote provenance only — not
//   locally verified, not deployment proof, missing CI never
//   counts as passed. Manual/offline operation is permanent.
// - Vercel observation: none unless the operator bound an explicit
//   project (--vercel-project, plus --vercel-team for team projects;
//   absent team = the token owner's personal account, stated) AND
//   supplied a token via BIKINPAKEAI_VERCEL_TOKEN (never a CLI arg,
//   never sent to the workspace, never logged, never persisted).
//   Fixed GET-only endpoints on api.vercel.com for the bound
//   project; no deployment mutations, no promotion, no redirects.
//   Current production is only the provider's targets.production
//   pointer — never inferred from the latest ready deployment, and
//   ready is not application health. Disconnect/revocation/stale
//   invalidate current evidence. Manual/offline is permanent.
// - Spec assistant: none unless the operator bound a specific
//   account label with --spec-assistant-account AND supplied the
//   provider key via BIKINPAKEAI_OPENAI_API_KEY (never a CLI arg,
//   never sent to the workspace, never logged, never persisted,
//   never inherited by child processes). The paired workspace may
//   send only its exact user-previewed, explicitly confirmed plan
//   context; endpoint/model/prompt/schema are fixed here, one
//   request at a time, duplicate requestIds refused, per-process
//   request cap + rate limit bound spend. Proposals are advisory
//   only and never mutate the plan. Manual planning is permanent.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync,
  readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync,
  watch, writeSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import {
  extractTitle,
  validatePreviewUrl,
  validateRedirect,
  type PreviewProbe,
} from '../src/preview-probe'
import {
  HANDOFF_FILENAME,
  HANDOFF_MARKDOWN_FILENAME,
  pickTransportFile,
  renderHandoffMarkdown,
  validateHandoff,
} from '../src/handoff-contract'
import { isDigest, isRunId } from '../src/run-contract'
import type {
  VerificationRecord,
  VerifyCommand,
} from '../src/verification'
import {
  parseGithubRemote,
  parseGithubRepoSlug,
  summarizeCi,
  type GithubObservation,
} from '../src/github-observation'
import {
  SPEC_ASSISTANT_MODEL,
  isSpecRequestId,
  validateSpecContext,
} from '../src/spec-assistant'
import { fetchSpecProposals } from './spec-assistant'
import {
  mapVercelObservation,
  parseVercelBinding,
  type VercelBinding,
  type VercelObservationBundle,
} from '../src/vercel-observation'

export type BridgeOptions = {
  repo: string
  port?: number
  workspaceFile?: string
  pairingCode?: string
  /** Separate write authorization (PR #18): default false, pairing
   * never enables it; only the operator starting the bridge can. */
  allowHandoffWrite?: boolean
  /** Separate verification authorization (PR #19): exact argv
   * commands the operator allowlisted at startup. Absent/empty =
   * no runner; pairing never enables it and the workspace can
   * never add or alter a command. */
  verifyCommands?: string[][]
  /** Trusted-code acknowledgement (Dot PR #19 P2): verification
   * commands run as ordinary host processes with the bridge
   * user's filesystem/network privileges — allowlist + env scrub
   * are NOT isolation/sandboxing. The runner therefore requires
   * this explicit operator opt-in in addition to allowlisted
   * commands, and is scoped to trusted repository code only. */
  allowVerifyTrustedRepo?: boolean
  /** Test/operator bounds; clamped to hard caps. */
  verifyTimeoutMs?: number
  verifyOutputBytes?: number
  /** Test seam only: simulate cleanup outcomes (e.g. unverified)
   * that cannot be produced with killable processes. */
  startVerificationOverride?: typeof startVerification
  /** GitHub read-only binding (PR #20): explicit "owner/name".
   * Absent = no connector; pairing never enables it and the
   * workspace can never choose or change the repository. */
  githubRepo?: string
  /** GitHub token, supplied by the operator via environment only.
   * Held in this process's memory; never returned, logged, or
   * persisted. Required iff githubRepo is set. */
  githubToken?: string
  /** Test seam only: stand in for api.github.com fetch. Production
   * always uses the fixed https://api.github.com host. */
  githubFetch?: typeof fetch
  /** Vercel read-only binding (PR #23): explicit project id/name.
   * Absent = no connector; pairing never enables it and the
   * workspace can never choose or change the project. */
  vercelProject?: string
  /** Explicit team id/slug for team projects; absent = the token
   * owner's personal account. Requires vercelProject. */
  vercelTeam?: string
  /** Vercel token, supplied by the operator via environment only.
   * Held in this process's memory; never returned, logged, or
   * persisted. Required iff vercelProject is set. */
  vercelToken?: string
  /** Test seam only: stand in for api.vercel.com fetch. Production
   * always uses the fixed https://api.vercel.com host. */
  vercelFetch?: typeof fetch
  /** Spec assistant account binding: explicit operator label for
   * the specific provider account. Absent = no assistant; pairing
   * never enables it and the workspace can never choose/change it. */
  specAssistantAccount?: string
  /** Provider key, supplied by the operator via environment only.
   * Held in this process's memory; never returned, logged, or
   * persisted. Required iff specAssistantAccount is set. */
  specAssistantKey?: string
  /** Test seam only: stand in for the provider fetch. Production
   * always uses the fixed provider host in bridge/spec-assistant. */
  specAssistantFetch?: typeof fetch
  /** Test/operator spend bounds; clamped to hard caps. */
  specAssistantMaxRequests?: number
  specAssistantMinIntervalMs?: number
  specAssistantTimeoutMs?: number
  log?: (line: string) => void
  /** Test seam: invoked when the result watcher is acquired. */
  onWatcherStart?: () => void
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
/** The only names the handoff-write capability may ever write. */
export const HANDOFF_FILENAMES = [
  HANDOFF_MARKDOWN_FILENAME,
  HANDOFF_FILENAME,
] as const
export type HandoffFilename = (typeof HANDOFF_FILENAMES)[number]
const isHandoffFilename = (name: string): boolean =>
  (HANDOFF_FILENAMES as readonly string[]).includes(name)
/** Transport files (result + handoff) are not source changes. */
const isTransportFilename = (name: string): boolean =>
  isResultFilename(name) || isHandoffFilename(name)
/** Per-file cap for a handoff write; matches the result cap. */
export const MAX_HANDOFF_BYTES = 2 * 1024 * 1024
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

/** Minimal environment for every git subprocess (Dot PR #20 P1):
 * the bridge process may hold secrets (GitHub token) in its
 * environment; git and anything it invokes (hooks, credential
 * helpers, pagers) must never inherit them. */
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
  }
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot', 'PATHEXT'])
    if (process.env[key]) env[key] = process.env[key]!
  return env
}

function git(repo: string, args: string[]): string {
  const run = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: 10_000,
    env: gitEnv(),
  })
  if (run.status !== 0)
    // Sanitized: stderr can echo remote URLs/credentials; status only.
    throw new Error(`git ${args[0]} failed (exit ${run.status ?? 'signal'})`)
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
    if (!isTransportFilename(entry.slice(3)))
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


/** Verification runner bounds (PR #19): hard caps regardless of
 * operator/test overrides. */
export const MAX_VERIFY_COMMANDS = 8
export const MAX_VERIFY_ARGS = 32
export const VERIFY_TIMEOUT_MS = 120_000
export const MAX_VERIFY_TIMEOUT_MS = 600_000
export const VERIFY_OUTPUT_BYTES = 64 * 1024
export const MAX_VERIFY_OUTPUT_BYTES = 256 * 1024
const VERIFY_OUTPUT_TAIL_CHARS = 8_192

/** Validate operator-allowlisted argv commands. Exact argv arrays
 * only: no shell strings, no empty/NUL/oversized args, bounded
 * count. Returns commands with stable ids (digest of the argv). */
export function validateVerifyCommands(
  input: string[][] | undefined,
): VerifyCommand[] {
  if (!input) return []
  if (!Array.isArray(input) || input.length > MAX_VERIFY_COMMANDS)
    throw new Error(`--verify-command: at most ${MAX_VERIFY_COMMANDS} commands`)
  const seen = new Set<string>()
  const commands: VerifyCommand[] = []
  for (const argv of input) {
    if (
      !Array.isArray(argv) || argv.length === 0 ||
      argv.length > MAX_VERIFY_ARGS ||
      !argv.every(
        (a) =>
          typeof a === 'string' && a.length > 0 && a.length <= 512 &&
          !a.includes('\0'),
      )
    )
      throw new Error(
        '--verify-command must be a JSON argv array of non-empty strings, e.g. \'["bun","test","tests/"]\'',
      )
    const id = createHash('sha256')
      .update(JSON.stringify(argv))
      .digest('hex')
      .slice(0, 16)
    if (seen.has(id)) continue
    seen.add(id)
    commands.push({ id, argv: [...argv] })
  }
  return commands
}

/** Parse one --verify-command value: a JSON argv array, never a
 * shell string. Throws with operator-facing guidance. */
export function parseVerifyCommandFlag(value: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(
      `--verify-command must be a JSON argv array, e.g. '["bun","test","tests/"]' (got: ${value})`,
    )
  }
  return validateVerifyCommands([parsed as string[]])[0].argv
}

/** Scrubbed child environment: no inherited secrets. Only what a
 * test/build command needs to locate tools and behave sanely. */
function verifyEnv(): Record<string, string> {
  const env: Record<string, string> = {
    BIKINPAKEAI_VERIFY: '1',
    CI: 'true',
    TERM: 'dumb',
    NO_COLOR: '1',
  }
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot', 'PATHEXT'])
    if (process.env[key]) env[key] = process.env[key]!
  return env
}

export type VerifyBinding = {
  runId: string
  ctxId: string
  specDigest: string
  handoffDigest: string
  expectedRepoId: string
  expectedHead: string
}

export type VerifyRunHandle = {
  promise: Promise<VerificationRecord>
  cancel: () => void
}

/** Run one allowlisted command in the bound repo. Caller (the HTTP
 * handler) has already checked capability/session/confirmation and
 * that the repo is clean at the expected head; this re-checks the
 * observation immediately before spawn and again after exit —
 * drift at either boundary makes the outcome unknown, never
 * passed. Spawn is argv-direct (shell: false), stdin closed,
 * process-group kill on timeout/cancel, output byte-capped. */
export function startVerification(
  repo: string,
  command: VerifyCommand,
  binding: VerifyBinding,
  bounds: { timeoutMs: number; outputBytes: number },
): VerifyRunHandle {
  const before = readRepoState(repo)
  const startedAt = new Date()
  let child: ChildProcess | null = null
  let cancelled = false
  let timedOut = false
  let hardTimer: ReturnType<typeof setTimeout> | null = null
  // Group liveness, independent of leader liveness (Dot PR #19
  // P2): a dead leader can leave descendants holding the group
  // (and inherited pipes) alive; timeout/cancel must still reach
  // them. ESRCH = group gone; EPERM = exists.
  const groupAlive = (): boolean => {
    if (!child?.pid) return false
    try {
      process.kill(-child.pid, 0)
      return true
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
  }
  const killTree = () => {
    if (!child?.pid || !groupAlive()) return
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch { /* already gone */ }
    if (hardTimer) clearTimeout(hardTimer)
    hardTimer = setTimeout(() => {
      // Only escalate while the group verifiably still exists, so
      // a recycled pgid is never signalled after verified cleanup.
      if (!child?.pid || !groupAlive()) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch { /* already gone */ }
    }, 2_000)
    hardTimer.unref?.()
  }
  const promise = new Promise<VerificationRecord>((resolvePromise) => {
    const finish = (
      exitCode: number | null,
      signal: string | null,
      output: string,
      truncated: boolean,
      spawnError: boolean,
      preSpawnDrift = false,
      cleanup: 'none' | 'killed' | 'unverified' = 'none',
    ) => {
      clearTimeout(timer)
      if (hardTimer) clearTimeout(hardTimer)
      let drift = preSpawnDrift
      try {
        const after = readRepoState(repo)
        drift =
          preSpawnDrift ||
          after.repoId !== before.repoId ||
          after.head !== before.head ||
          after.branch !== before.branch ||
          after.dirty !== before.dirty ||
          JSON.stringify(after.changedFiles) !==
            JSON.stringify(before.changedFiles)
      } catch {
        drift = true // cannot re-observe: unknown, never passed
      }
      const outcome: VerificationRecord['outcome'] =
        drift || spawnError || cleanup === 'unverified' ||
        (cleanup === 'killed' && !cancelled && !timedOut)
          ? 'unknown'
          : cancelled || timedOut || signal !== null
            ? 'interrupted'
            : exitCode === 0
              ? 'passed'
              : 'failed'
      resolvePromise({
        commandId: command.id,
        argv: [...command.argv],
        outcome,
        exitCode,
        signal,
        timedOut,
        cancelled,
        drift,
        cleanupUnverified: cleanup === 'unverified',
        truncated,
        durationMs: Date.now() - startedAt.getTime(),
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        repoId: before.repoId,
        branch: before.branch,
        head: before.head,
        runId: binding.runId,
        ctxId: binding.ctxId,
        specDigest: binding.specDigest,
        handoffDigest: binding.handoffDigest,
        output: output.slice(-VERIFY_OUTPUT_TAIL_CHARS),
      })
    }
    if (
      before.repoId !== binding.expectedRepoId ||
      before.head !== binding.expectedHead ||
      before.dirty
    ) {
      // Observation drifted between handler check and spawn: do not
      // run at all; unknown outcome bound to what was observed.
      finish(null, null, '', false, false, true)
      return
    }
    const chunks: Buffer[] = []
    let collected = 0
    let truncated = false
    const onData = (chunk: Buffer) => {
      if (collected >= bounds.outputBytes) {
        truncated = true
        return // keep draining, discard beyond the cap
      }
      const room = bounds.outputBytes - collected
      chunks.push(chunk.subarray(0, room))
      collected += Math.min(room, chunk.byteLength)
      if (chunk.byteLength > room) truncated = true
    }
    try {
      child = spawn(command.argv[0], command.argv.slice(1), {
        cwd: repo,
        shell: false,
        detached: true,
        env: verifyEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      finish(null, null, '', false, true)
      return
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    const childPid = child.pid
    // Job-level lifetime boundary (Dot PR #19 P2): cleanup is
    // driven by leader EXIT, not stdio close — a descendant
    // holding an inherited pipe open must not stall completion.
    // Before the record is minted (and the single slot released),
    // verify the whole process group is dead, escalating
    // TERM -> KILL with bounded waits, and distinguish verified
    // gone from cleanup unverified (poll expired, group alive).
    const cleanupGroup = async (): Promise<'none' | 'killed' | 'unverified'> => {
      if (!groupAlive()) return 'none'
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        try { process.kill(-childPid!, signal) } catch { /* gone */ }
        for (let i = 0; i < 20 && groupAlive(); i++)
          await new Promise((r) => setTimeout(r, 50))
        if (!groupAlive()) return 'killed'
      }
      return 'unverified'
    }
    let settled = false
    const settle = (
      code: number | null,
      signal: string | null,
      spawnError: boolean,
    ) => {
      if (settled) return
      settled = true
      void (async () => {
        const cleanup = await cleanupGroup()
        // Brief bounded drain for output flushed around exit;
        // cleanup already killed any pipe-holding descendant.
        await new Promise((r) => setTimeout(r, 100))
        finish(
          code, signal,
          Buffer.concat(chunks).toString('utf8'),
          truncated, spawnError, false, cleanup,
        )
      })()
    }
    child.on('error', () => settle(null, null, true))
    child.on('exit', (code, signal) => settle(code, signal, false))
    var timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, bounds.timeoutMs)
    timer.unref?.()
  })
  return {
    promise,
    cancel: () => {
      cancelled = true
      killTree()
    },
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
    if (!path || isTransportFilename(path)) continue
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
  ...[...RESULT_FILENAMES, ...HANDOFF_FILENAMES].map(
    (name) => `:(exclude)${name}`,
  ),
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
    // Merge-commit semantics (PR #21): `git show` suppresses the diff
    // of a merge commit, so a legacy result reporting a merge commit
    // with no changed files used to match an empty observed diff
    // even when the merge brought in (or, in an evil merge, itself
    // introduced) changes — false readiness. The single-commit diff
    // of a merge is therefore the first-parent diff: exactly what
    // the merge changed on the mainline it landed on. A root commit
    // has no parent and keeps the show/empty-tree diff.
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', commit])
      .trim()
      .split(/\s+/)
      .slice(1)
    const raw =
      parents.length >= 2
        ? git(repo, [
            'diff', '--numstat', '-z',
            `${parents[0]}..${commit}`, ...excludeResult,
          ])
        : git(repo, ['show', '--numstat', '-z', '--format=', commit, ...excludeResult])
    const diff = {
      ...parseNumstat(raw),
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
function readTransportFileNamed(
  repo: string,
  filename: string,
  label = 'result file',
): { meta: ResultFileMeta; content: string | null } {
  const absent: ResultFileMeta = {
    name: filename, exists: false, size: 0, mtimeMs: 0,
    sha256: null, tooLarge: false,
  }
  if (constants.O_NOFOLLOW === undefined || constants.O_NONBLOCK === undefined)
    return {
      meta: { ...absent, exists: true, refused: `${label} refused: no-follow/nonblocking open unavailable on this platform` },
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
      meta: { ...absent, exists: true, refused: `${label} is not a regular file (symlinks are refused)` },
      content: null,
    }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile())
      return {
        meta: { ...absent, exists: true, refused: `${label} is not a regular file` },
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
  // Shared v3-first selection (src/handoff-contract pickTransportFile):
  // fail closed on refused v3, legacy v1 only when v3 absent.
  const v3 = readTransportFileNamed(repo, RESULT_FILENAME_V3)
  if (v3.meta.exists || v3.meta.refused) return v3 // lazy: no legacy read
  const v1 = readTransportFileNamed(repo, RESULT_FILENAME_V1)
  return pickTransportFile([
    { ...v3, exists: v3.meta.exists, refused: v3.meta.refused },
    { ...v1, exists: v1.meta.exists, refused: v1.meta.refused },
  ])
}

export type HandoffFileMeta = ResultFileMeta

/** Existing handoff files at the repo root (for the write preview):
 * same bounded no-follow read as the result file. */
export function readHandoffFiles(repo: string): HandoffFileMeta[] {
  return HANDOFF_FILENAMES.map(
    (name) => readTransportFileNamed(repo, name, 'handoff file').meta,
  )
}

export type HandoffWriteRequest = {
  confirmed?: unknown
  markdown?: unknown
  json?: unknown
  /** sha256 of each existing file as previewed by the user, or null
   * when previewed absent. A mismatch is a conflict, never a
   * silent overwrite. */
  expectedExisting?: unknown
  /** Repository identity + HEAD as previewed; the bridge re-observes
   * both at write time and conflicts on any drift (Dot PR #18 P2). */
  expectedRepoId?: unknown
  expectedHead?: unknown
  [key: string]: unknown
}

export type HandoffWriteResult =
  | {
      ok: true
      files: { name: HandoffFilename; sha256: string; size: number; written: boolean }[]
      handoffDigest: string
      runId: string
      /** Temp-cleanup leftovers after a landed commit (separate
       * from the commit; files themselves are correct). */
      cleanupWarnings?: string[]
    }
  | {
      ok: false; status: number; error: string
      handoffFiles?: HandoffFileMeta[]
      /** Mid-write recovery outcome: rename is atomic per file only,
       * so a pair failure reports exactly what landed / rolled back /
       * still needs manual recovery. */
      recovery?: { landed: string[]; rolledBack: string[]; needsRecovery: string[] }
    }

const sha256Hex = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex')

/** Stage content in a same-directory temp file (O_EXCL, no-follow)
 * and fsync before the atomic rename, so an interrupted write never
 * leaves a torn destination file. */
function stageTempFile(repo: string, content: string): string {
  const tmp = join(
    repo,
    `.bikinpakeai-handoff-${randomBytes(8).toString('hex')}.tmp`,
  )
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (constants.O_NOFOLLOW ?? 0),
    0o600,
  )
  try {
    writeSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  return tmp
}

/** Atomic conditional replace primitive (Linux renameat2
 * RENAME_EXCHANGE): swaps staged temp and destination in one
 * syscall, so the displaced file can be verified as exactly the
 * previewed one — and swapped back if it is not. Returns false
 * where the platform/FFI cannot provide it; overwrite is then
 * refused (manual download), never downgraded to blind rename. */
let exchangeFn: ((a: string, b: string) => boolean) | null | undefined
function atomicExchange(a: string, b: string): boolean {
  if (exchangeFn === undefined) {
    exchangeFn = null
    const syscallNo =
      process.platform === 'linux'
        ? { x64: 316, arm64: 276, ia32: 353 }[process.arch]
        : undefined
    if (syscallNo) {
      try {
        const ffi = createRequire(import.meta.url)('bun:ffi') as {
          dlopen: (name: string, symbols: unknown) => {
            symbols: { syscall: (...args: unknown[]) => bigint }
          }
          FFIType: Record<string, unknown>
        }
        const libc = ffi.dlopen('libc.so.6', {
          syscall: {
            args: [
              ffi.FFIType.i64, ffi.FFIType.i32, ffi.FFIType.cstring,
              ffi.FFIType.i32, ffi.FFIType.cstring, ffi.FFIType.u32,
            ],
            returns: ffi.FFIType.i64,
          },
        })
        exchangeFn = (x, y) =>
          libc.symbols.syscall(
            BigInt(syscallNo), -100, x, -100, y, 2, // AT_FDCWD, RENAME_EXCHANGE
          ) === 0n
      } catch {
        exchangeFn = null
      }
    }
  }
  return exchangeFn ? exchangeFn(a, b) : false
}
export const conditionalReplaceAvailable = (): boolean => {
  if (process.platform !== 'linux' || !['x64', 'arm64', 'ia32'].includes(process.arch))
    return false
  // Probe FFI/libc load now (musl etc. fail here, before staging),
  // by exchanging a path with itself only if it exists — instead,
  // initialize the function and check it loaded.
  atomicExchange('', '')
  return exchangeFn !== null && exchangeFn !== undefined
}

/**
 * Explicit handoff write (PR #18). Authority is narrow by
 * construction: the destination names are constants (any path/name
 * field in the request is rejected), the JSON must validate as a
 * digest-consistent v3 handoff, the markdown must be exactly that
 * handoff's render (no arbitrary file content), symlinked or
 * non-regular destinations are refused, and overwriting requires
 * the caller to present the existing digests it previewed.
 * Each file lands by atomic rename; if the second rename fails the
 * first is rolled back from its in-memory prior bytes (or removed
 * when it did not exist), so the pair is never silently half-new.
 */
export function writeHandoffFiles(
  repo: string,
  body: HandoffWriteRequest | null,
  hooks?: { beforeCommit?: (name: HandoffFilename) => void },
): HandoffWriteResult {
  const fail = (status: number, error: string): HandoffWriteResult => ({
    ok: false, status, error, handoffFiles: readHandoffFiles(repo),
  })
  if (!body || typeof body !== 'object') return fail(400, 'handoff write requires a JSON body')
  for (const key of Object.keys(body))
    if (!['confirmed', 'markdown', 'json', 'expectedExisting', 'expectedRepoId', 'expectedHead'].includes(key))
      return fail(400, `unexpected field "${key}": destination is fixed to ${HANDOFF_FILENAMES.join(' + ')} at the repository root`)
  if (body.confirmed !== true)
    return fail(400, 'handoff write requires explicit user confirmation')
  const { markdown, json } = body
  if (typeof markdown !== 'string' || !markdown || typeof json !== 'string' || !json)
    return fail(400, 'handoff write requires markdown and json content')
  for (const [name, content] of [
    [HANDOFF_MARKDOWN_FILENAME, markdown],
    [HANDOFF_FILENAME, json],
  ] as const)
    if (Buffer.byteLength(content, 'utf8') > MAX_HANDOFF_BYTES)
      return fail(413, `${name} exceeds ${MAX_HANDOFF_BYTES} bytes`)
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return fail(400, `${HANDOFF_FILENAME} is not valid JSON`)
  }
  const validation = validateHandoff(parsed)
  if (!validation.ok)
    return fail(400, `handoff does not validate: ${validation.errors.join('; ')}`)
  const handoff = validation.value
  if (handoff.schemaVersion !== 3)
    return fail(400, 'only a v3 handoff may be written to the repository')
  if (renderHandoffMarkdown(handoff) !== markdown)
    return fail(400, 'handoff.md must be exactly the render of the handoff JSON (digest-bound content only)')
  // The bound root must still be itself (not swapped for a symlink).
  try {
    if (realpathSync(repo) !== repo)
      return fail(409, 'bound repository root changed; restart the bridge')
  } catch {
    return fail(409, 'bound repository root is unavailable; restart the bridge')
  }
  // Bind the write to the previewed repository identity + HEAD,
  // re-observed here — UI poll state is not authority. A checkout
  // change between preview and confirm conflicts, nothing written.
  const actualRepoId = createHash('sha256').update(repo).digest('hex').slice(0, 16)
  let actualHead: string
  try {
    actualHead = git(repo, ['rev-parse', 'HEAD']).trim()
  } catch {
    return fail(409, 'bound repository HEAD cannot be observed; nothing written')
  }
  if (body.expectedRepoId !== actualRepoId || body.expectedHead !== actualHead)
    return fail(409, 'repository or HEAD changed since the write preview; preview again before writing')
  if (handoff.run.repositoryId !== null && handoff.run.repositoryId !== actualRepoId)
    return fail(409, 'handoff was exported for a different repository; nothing written')
  if (handoff.run.baseCommit !== null && handoff.run.baseCommit !== actualHead)
    return fail(409, 'handoff baseCommit does not match the current HEAD; export a fresh handoff')
  const expected = body.expectedExisting
  if (!expected || typeof expected !== 'object' || Array.isArray(expected))
    return fail(400, 'expectedExisting digests from the write preview are required')
  const contents: Record<HandoffFilename, string> = {
    [HANDOFF_MARKDOWN_FILENAME]: markdown,
    [HANDOFF_FILENAME]: json,
  }
  type Plan = {
    name: HandoffFilename
    content: string
    prior: string | null
    priorSha: string | null
    /** Destination identity at check time (dev+ino); re-verified at
     * the commit boundary before rename. */
    priorIdentity: string | null
    written: boolean
  }
  const plans: Plan[] = []
  for (const name of HANDOFF_FILENAMES) {
    const want = (expected as Record<string, unknown>)[name]
    if (want !== null && (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)))
      return fail(400, `expectedExisting["${name}"] must be a sha256 hex digest or null`)
    // lstat first: a symlink destination is refused outright, never
    // followed and never silently replaced.
    let lst
    try {
      lst = lstatSync(join(repo, name))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        return fail(409, `${name} cannot be inspected; nothing written`)
      lst = null
    }
    if (lst && !lst.isFile())
      return fail(409, `${name} exists and is not a regular file (symlinks are refused); nothing written`)
    const current = readTransportFileNamed(repo, name, 'handoff file')
    if (current.meta.refused) return fail(409, `${current.meta.refused}; nothing written`)
    if (current.meta.tooLarge)
      return fail(409, `${name} exists and exceeds ${MAX_HANDOFF_BYTES} bytes; resolve it manually, nothing written`)
    const currentSha = current.meta.exists ? current.meta.sha256 : null
    if (currentSha !== want)
      return fail(
        409,
        `${name} changed since the write preview (expected ${want ? want.slice(0, 8) : 'absent'}, found ${currentSha ? currentSha.slice(0, 8) : 'absent'}); preview again before overwriting`,
      )
    plans.push({
      name,
      content: contents[name],
      prior: current.meta.exists ? current.content : null,
      priorSha: currentSha,
      priorIdentity: lst ? `${lst.dev}:${lst.ino}` : null,
      written: sha256Hex(contents[name]) !== currentSha,
    })
  }
  // Overwrite requires the conditional-replace primitive; without
  // it the contract narrows to create-only + manual download.
  if (
    plans.some((plan) => plan.written && plan.priorIdentity !== null) &&
    !conditionalReplaceAvailable()
  )
    return fail(409, 'conditional overwrite is unavailable on this platform; download the handoff and replace the existing files manually')
  type Staged = { plan: Plan; tmp: string; identity: string; holdsDisplaced: boolean }
  const staged: Staged[] = []
  type Landed = { plan: Plan; identity: string; sha: string; displacedTmp?: string }
  const landed: Landed[] = []
  const cleanupWarnings: string[] = []
  const preservedArtifacts: string[] = []
  // Commit boundary (Dot/Gemini PR #18): staged identity is captured
  // BEFORE the commit syscall and landed is recorded immediately
  // after it, with no inspection in between. Creation is atomic
  // create-only (link); overwrite is atomic exchange, after which
  // the displaced file (now at tmp) must prove previewed identity+
  // digest or it is exchanged back. Until that proof (or a verified
  // exchange-back), tmp holds the user's displaced file and cleanup
  // must NEVER unlink it — it is preserved as a recovery artifact.
  // Rollback likewise exchanges/moves conditionally and verifies
  // the displaced output is still this write's before touching it;
  // a later local change stops recovery for that file.
  try {
    for (const plan of plans)
      if (plan.written) {
        const tmp = stageTempFile(repo, plan.content)
        const lst = lstatSync(tmp)
        staged.push({ plan, tmp, identity: `${lst.dev}:${lst.ino}`, holdsDisplaced: false })
      }
    for (const entry of staged) {
      const { plan, tmp } = entry
      hooks?.beforeCommit?.(plan.name)
      const dest = join(repo, plan.name)
      if (plan.priorIdentity === null) {
        linkSync(tmp, dest) // atomic create-only; EEXIST = conflict
        landed.push({ plan, identity: entry.identity, sha: sha256Hex(plan.content) })
        try { unlinkSync(tmp) } catch { cleanupWarnings.push(tmp) }
      } else {
        if (!atomicExchange(tmp, dest))
          throw new Error(`${plan.name} conditional replace failed (destination may have been removed)`)
        entry.holdsDisplaced = true
        landed.push({ plan, identity: entry.identity, sha: sha256Hex(plan.content) })
        const displacedLst = lstatSync(tmp)
        const displaced = readTransportFileNamed(repo, basename(tmp), 'handoff file')
        if (
          `${displacedLst.dev}:${displacedLst.ino}` !== plan.priorIdentity ||
          displaced.meta.sha256 !== plan.priorSha
        ) {
          if (atomicExchange(tmp, dest)) {
            entry.holdsDisplaced = false
            landed.pop()
            throw new Error(`${plan.name} changed during the write; local file restored`)
          }
          preservedArtifacts.push(basename(tmp))
          throw new Error(
            `${plan.name} changed during the write and was NOT restored; displaced local file preserved as ${basename(tmp)} for manual recovery`,
          )
        }
        // Verified previewed prior: KEEP the original inode at tmp
        // until the whole pair succeeds — rollback exchanges it
        // back byte/mode-exact instead of rebuilding from a string.
        landed[landed.length - 1].displacedTmp = tmp
      }
      const after = readTransportFileNamed(repo, plan.name, 'handoff file')
      if (after.meta.sha256 !== sha256Hex(plan.content))
        throw new Error(`${plan.name} did not land with the confirmed digest`)
    }
  } catch (e) {
    const rolledBack: string[] = []
    const needsRecovery: string[] = [...preservedArtifacts]
    for (const entry of [...landed].reverse()) {
      const { plan } = entry
      const dest = join(repo, plan.name)
      try {
        if (plan.prior === null) {
          // Conditional remove: move dest aside atomically, verify
          // it is this write's output, only then delete it. If it
          // is a later local file, link it back create-only; if the
          // name was retaken, preserve it as a recovery artifact.
          const aside = join(repo, `.bikinpakeai-recovery-${randomBytes(8).toString('hex')}.tmp`)
          renameSync(dest, aside)
          const lst = lstatSync(aside)
          const now = readTransportFileNamed(repo, basename(aside), 'handoff file')
          if (`${lst.dev}:${lst.ino}` === entry.identity && now.meta.sha256 === entry.sha) {
            unlinkSync(aside)
            rolledBack.push(plan.name)
          } else {
            try {
              linkSync(aside, dest)
              unlinkSync(aside)
            } catch {
              needsRecovery.push(`${plan.name} (preserved as ${basename(aside)})`)
            }
            if (!needsRecovery.some((n) => n.startsWith(plan.name)))
              needsRecovery.push(plan.name)
          }
        } else {
          // Conditional restore via exchange, verifying displaced
          // output ownership; never unlink the recovery artifact
          // when exchange-back cannot be verified.
          const rbTmp = entry.displacedTmp
          if (!rbTmp) throw new Error('original displaced file unavailable')
          let holdsDisplaced = true // rbTmp holds the original prior inode
          try {
            if (!atomicExchange(rbTmp, dest))
              throw new Error('rollback exchange failed')
            holdsDisplaced = true
            const lst = lstatSync(rbTmp)
            const now = readTransportFileNamed(repo, basename(rbTmp), 'handoff file')
            if (`${lst.dev}:${lst.ino}` !== entry.identity || now.meta.sha256 !== entry.sha) {
              if (atomicExchange(rbTmp, dest)) {
                // Local file restored to dest; rbTmp again holds the
                // original prior — preserve it, report the artifact.
                needsRecovery.push(`${plan.name} (original preserved as ${basename(rbTmp)})`)
              } else {
                needsRecovery.push(`${plan.name} (preserved as ${basename(rbTmp)})`)
              }
            } else {
              holdsDisplaced = false
              try { unlinkSync(rbTmp) } catch { cleanupWarnings.push(rbTmp) }
              rolledBack.push(plan.name)
            }
          } finally {
            if (!holdsDisplaced)
              try { unlinkSync(rbTmp) } catch { /* already gone */ }
          }
        }
      } catch {
        needsRecovery.push(plan.name)
      }
    }
    // Any staged tmp still holding a displaced file that rollback
    // did not restore is a preserved recovery artifact — name it.
    for (const entry of staged)
      if (
        entry.holdsDisplaced &&
        !rolledBack.includes(entry.plan.name) &&
        !needsRecovery.some((n) => n.includes(basename(entry.tmp)))
      )
        needsRecovery.push(
          `${entry.plan.name} (displaced preserved as ${basename(entry.tmp)})`,
        )
    const detail = e instanceof Error ? e.message : 'write failed'
    return {
      ok: false,
      status: 409,
      error:
        `handoff write aborted (${detail}); rename is atomic per file only — ` +
        (needsRecovery.length
          ? `manual recovery needed for: ${needsRecovery.join(', ')}`
          : 'prior files restored, nothing half-new'),
      handoffFiles: readHandoffFiles(repo),
      recovery: {
        landed: landed.map((entry) => entry.plan.name),
        rolledBack,
        needsRecovery,
      },
    }
  } finally {
    for (const entry of staged) {
      if (entry.holdsDisplaced) continue // user's displaced file: preserve
      try { unlinkSync(entry.tmp) } catch { /* renamed/exchanged away already */ }
    }
  }
  // Pair succeeded: now the displaced originals may be cleaned.
  for (const entry of staged) {
    if (!entry.holdsDisplaced) continue
    entry.holdsDisplaced = false
    try { unlinkSync(entry.tmp) } catch { cleanupWarnings.push(entry.tmp) }
  }
  return {
    ok: true,
    files: plans.map((plan) => ({
      name: plan.name,
      sha256: sha256Hex(plan.content),
      size: Buffer.byteLength(plan.content, 'utf8'),
      written: plan.written,
    })),
    handoffDigest: handoff.run.handoffDigest,
    runId: handoff.run.runId,
    ...(cleanupWarnings.length ? { cleanupWarnings } : {}),
  }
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


/** GitHub read-only observation (PR #20). Fixed GET endpoints on
 * api.github.com for the operator-bound repository and the exact
 * local HEAD commit. The token is used only in the Authorization
 * header of these requests; error bodies are never echoed (status
 * only), redirects are refused, responses are size-capped, and the
 * whole observation has one deadline. Throws sanitized errors. */
export async function observeGithub(
  repo: string,
  slug: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GithubObservation> {
  const state = readRepoState(repo)
  const commit = state.head
  // Local remote binding: a parseable GitHub origin that names a
  // different repository refuses the observation outright — remote
  // evidence for another repo must never satisfy this one.
  let localRemoteMatched: boolean | null = null
  try {
    const remote = git(repo, ['remote', 'get-url', 'origin']).trim()
    const remoteSlug = parseGithubRemote(remote)
    if (remoteSlug) localRemoteMatched = remoteSlug.toLowerCase() === slug.toLowerCase()
  } catch {
    localRemoteMatched = null // no origin remote; explicit binding stands
  }
  if (localRemoteMatched === false)
    throw new Error(
      'local origin remote does not match the bound GitHub repository; refusing to observe',
    )
  const deadline = Date.now() + 10_000
  const get = async (path: string): Promise<unknown> => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('GitHub observation timed out')
    let res: Response
    try {
      res = await fetchImpl(`https://api.github.com${path}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(remaining),
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'bikinpakeai-bridge',
        },
      })
    } catch {
      throw new Error('GitHub unreachable (network error or timeout)')
    }
    if (!res.ok) {
      // Status only: never echo the body, never leak the token.
      await res.body?.cancel().catch(() => {})
      throw new Error(
        res.status === 401 || res.status === 403
          ? `GitHub refused the token (${res.status}) — check its read-only scopes`
          : res.status === 404
            ? 'GitHub repository or commit not found (404) — is the commit pushed?'
            : `GitHub observation failed (${res.status})`,
      )
    }
    // Bounded read: a hostile/huge body cannot exhaust memory.
    const cap = 1024 * 1024
    let text = ''
    let total = 0
    if (res.body) {
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > cap) {
          await reader.cancel().catch(() => {})
          throw new Error('GitHub response too large')
        }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('GitHub returned malformed JSON')
    }
  }
  const base = `/repos/${slug}`
  const repoInfo = (await get(base)) as {
    full_name?: unknown
    default_branch?: unknown
    private?: unknown
  }
  if (
    typeof repoInfo?.full_name !== 'string' ||
    repoInfo.full_name.toLowerCase() !== slug.toLowerCase()
  )
    throw new Error('GitHub repository identity did not match the binding')
  const commitInfo = (await get(`${base}/commits/${commit}`)) as {
    sha?: unknown
  }
  if (
    typeof commitInfo?.sha !== 'string' ||
    commitInfo.sha.toLowerCase() !== commit.toLowerCase()
  )
    throw new Error('GitHub commit identity did not match local HEAD')
  const pulls = (await get(`${base}/commits/${commit}/pulls?per_page=20`)) as {
    number?: unknown
    state?: unknown
  }[]
  const branchHeads = (await get(
    `${base}/commits/${commit}/branches-where-head?per_page=20`,
  )) as { name?: unknown }[]
  // Paginate check-runs (Dot P2): a first-page-only summary must
  // never read success. Fetch up to 10 pages; if GitHub's
  // total_count still exceeds what was fetched, the summary is
  // incomplete and classifies unknown, never success.
  // Malformed counts (PR #21) are incomplete too: a total_count that
  // is missing, non-numeric, negative, fractional, changes between
  // pages, or is smaller than the runs actually returned — or a
  // check_runs payload that is not an array — must never be read as
  // "everything fetched", or passing first-page checks would mint
  // success over unobserved ones.
  const allCheckRuns: { name?: unknown; status?: unknown; conclusion?: unknown }[] = []
  let checkTotal: number | null = null
  let countsMalformed = false
  // Pagination instability (Dot PR #21 P3): check-runs created or
  // removed mid-pagination can shift pages so the same run appears
  // twice while another is never seen, with total_count unchanged.
  // Duplicate run ids across the fetched set are therefore
  // incomplete evidence, never success. (Residual limit: a shift
  // that swaps in a different run with no duplicate and no total
  // change is indistinguishable from a stable set — the observation
  // is GitHub-reported state at observedAt, not a snapshot proof.)
  const seenRunIds = new Set<string>()
  for (let page = 1; page <= 10; page++) {
    const pageData = (await get(
      `${base}/commits/${commit}/check-runs?per_page=100&page=${page}`,
    )) as { total_count?: unknown; check_runs?: unknown } | null
    const total = pageData?.total_count
    if (
      typeof total !== 'number' ||
      !Number.isInteger(total) ||
      total < 0 ||
      (checkTotal !== null && total !== checkTotal)
    )
      countsMalformed = true
    else checkTotal = total
    if (!Array.isArray(pageData?.check_runs)) {
      countsMalformed = true
      break
    }
    const runs = pageData.check_runs as typeof allCheckRuns
    if (runs.length > 100) countsMalformed = true
    for (const run of runs) {
      const id = (run as { id?: unknown } | null)?.id
      if (typeof id === 'number' || typeof id === 'string') {
        const key = String(id)
        if (seenRunIds.has(key)) countsMalformed = true
        seenRunIds.add(key)
      }
    }
    allCheckRuns.push(...runs)
    if (checkTotal !== null && allCheckRuns.length > checkTotal)
      countsMalformed = true
    if (runs.length < 100) break
    if (checkTotal !== null && allCheckRuns.length >= checkTotal) break
  }
  const ciIncomplete =
    countsMalformed ||
    checkTotal === null ||
    allCheckRuns.length !== checkTotal
  // Raw combined-status payload, validated at the summarizeCi
  // boundary (Dot PR #21 P2): a non-object/null response is invalid
  // evidence (incomplete/unknown), never normalized to "absent".
  const combined: unknown = await get(`${base}/commits/${commit}/status`)
  // HEAD drift during the observation downgrades it: re-read local
  // state and refuse to mint evidence for a moved tree.
  const after = readRepoState(repo)
  if (after.head !== commit || after.repoId !== state.repoId)
    throw new Error('local HEAD moved during GitHub observation; observe again')
  return {
    repository: repoInfo.full_name as string,
    defaultBranch:
      typeof repoInfo.default_branch === 'string'
        ? repoInfo.default_branch.slice(0, 255)
        : null,
    isPrivate: typeof repoInfo.private === 'boolean' ? repoInfo.private : null,
    commit,
    localHead: commit,
    localRemoteMatched,
    pullRequests: (Array.isArray(pulls) ? pulls : [])
      .filter(
        (pr) =>
          Number.isInteger(pr?.number) && typeof pr?.state === 'string',
      )
      .slice(0, 20)
      .map((pr) => ({
        number: pr.number as number,
        state: (pr.state as string).slice(0, 32),
      })),
    branches: (Array.isArray(branchHeads) ? branchHeads : [])
      .filter((b) => typeof b?.name === 'string')
      .slice(0, 20)
      .map((b) => (b.name as string).slice(0, 255)),
    ci: summarizeCi(allCheckRuns, combined, ciIncomplete),
    observedAt: new Date().toISOString(),
  }
}

/** Vercel read-only deployment observation (PR #23). Fixed GET
 * endpoints on api.vercel.com for the operator-bound project/team:
 * the project object (identity + targets.production current
 * pointer) and one page of deployments. The token is used only in
 * the Authorization header; error bodies are never echoed (status
 * only, plus a sanitized Retry-After on 429), redirects are
 * refused, responses are size-capped, and the whole observation
 * has one deadline. No mutation endpoint exists here. Throws
 * sanitized errors; mapping/honesty rules live in
 * src/vercel-observation.ts. */
export async function observeVercel(
  binding: VercelBinding,
  token: string,
  session: { sessionId: string; connectedAt: string },
  fetchImpl: typeof fetch = fetch,
): Promise<VercelObservationBundle> {
  const deadline = Date.now() + 10_000
  const teamQuery = binding.team
    ? `teamId=${encodeURIComponent(binding.team)}`
    : ''
  const get = async (path: string): Promise<unknown> => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Vercel observation timed out')
    let res: Response
    try {
      res = await fetchImpl(`https://api.vercel.com${path}`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(remaining),
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          'user-agent': 'bikinpakeai-bridge',
        },
      })
    } catch {
      throw new Error('Vercel unreachable (network error or timeout)')
    }
    if (!res.ok) {
      // Status only: never echo the body, never leak the token.
      // 401/403 = revoked/insufficient token; 429 = rate limited
      // (Retry-After echoed only as bounded whole seconds).
      const retryAfter = res.headers.get('retry-after')
      await res.body?.cancel().catch(() => {})
      if (res.status === 429) {
        const seconds =
          retryAfter && /^\d{1,6}$/.test(retryAfter.trim())
            ? Math.min(Number(retryAfter), 3600)
            : null
        throw new Error(
          `Vercel rate limited the observation (429)${seconds !== null ? ` — retry after ${seconds}s` : ''}; current deployment state is unknown`,
        )
      }
      throw new Error(
        res.status === 401 || res.status === 403
          ? `Vercel refused the token (${res.status}) — it may be revoked or lack access to the bound project; current deployment state is unknown`
          : res.status === 404
            ? 'Vercel project not found (404) — check the bound project/team; current deployment state is unknown'
            : `Vercel observation failed (${res.status}); current deployment state is unknown`,
      )
    }
    const cap = 1024 * 1024
    let text = ''
    let total = 0
    if (res.body) {
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > cap) {
          await reader.cancel().catch(() => {})
          throw new Error('Vercel response too large')
        }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('Vercel returned malformed JSON — treated as no evidence')
    }
  }
  const projectPath =
    `/v9/projects/${encodeURIComponent(binding.project)}` +
    (teamQuery ? `?${teamQuery}` : '')
  const project = await get(projectPath)
  // Deployments are queried by the resolved project id when the
  // project object carries one (identity is verified in the
  // mapper); the operator binding is the fallback.
  const resolvedId =
    project && typeof project === 'object' && !Array.isArray(project)
      ? (project as { id?: unknown }).id
      : null
  const projectId =
    typeof resolvedId === 'string' && resolvedId ? resolvedId : binding.project
  const deployments = await get(
    `/v7/deployments?projectId=${encodeURIComponent(projectId)}&limit=20` +
      (teamQuery ? `&${teamQuery}` : ''),
  )
  return mapVercelObservation({
    binding,
    project,
    deploymentsPayload: deployments,
    sessionId: session.sessionId,
    connectedAt: session.connectedAt,
    observedAt: new Date().toISOString(),
  })
}

type BoundedBody =
  | { ok: true; raw: string }
  | { ok: false; status: number; code: string; error: string }

/** Bounded request-body read with deadline; never unbounded. */
async function readBoundedBody(req: Request, wireCap: number): Promise<BoundedBody> {
  let raw = ''
  if (!req.body) return { ok: true, raw }
  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  const deadline = Date.now() + 5_000
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      await reader.cancel().catch(() => {})
      return { ok: false, status: 408, code: 'timeout', error: 'request body read timed out' }
    }
    let raceTimer: ReturnType<typeof setTimeout> | undefined
    const read = await Promise.race([
      reader.read(),
      new Promise<null>((resolveRace) => {
        raceTimer = setTimeout(() => resolveRace(null), remaining)
      }),
    ])
    if (raceTimer) clearTimeout(raceTimer)
    if (read === null) {
      await reader.cancel().catch(() => {})
      return { ok: false, status: 408, code: 'timeout', error: 'request body read timed out' }
    }
    const { done, value } = read
    if (done) break
    total += value.byteLength
    if (total > wireCap) {
      await reader.cancel().catch(() => {})
      return { ok: false, status: 413, code: 'too-large', error: 'request body too large' }
    }
    raw += decoder.decode(value, { stream: true })
  }
  raw += decoder.decode()
  return { ok: true, raw }
}

export function createBridge(options: BridgeOptions) {
  const repo = resolveRepoRoot(options.repo)
  const verifyCommands = validateVerifyCommands(options.verifyCommands)
  if (verifyCommands.length > 0 && options.allowVerifyTrustedRepo !== true)
    throw new Error(
      'verification commands require --allow-verify-trusted-repo: they run trusted repository code with your user privileges (not sandboxed)',
    )
  const githubRepo = options.githubRepo
    ? parseGithubRepoSlug(options.githubRepo)
    : null
  if (options.githubRepo && !githubRepo)
    throw new Error('--github-repo must be an explicit owner/name binding')
  const githubToken = options.githubToken ?? ''
  if (githubRepo && (!githubToken || /\s/.test(githubToken) || githubToken.length > 512))
    throw new Error(
      'GitHub observation requires a token via the BIKINPAKEAI_GITHUB_TOKEN environment variable (never a CLI arg)',
    )
  if (!githubRepo && githubToken)
    throw new Error('GitHub token supplied without --github-repo owner/name binding')
  const vercelProject = options.vercelProject
    ? parseVercelBinding(options.vercelProject)
    : null
  if (options.vercelProject && !vercelProject)
    throw new Error('--vercel-project must be an explicit project id or name binding')
  const vercelTeam = options.vercelTeam
    ? parseVercelBinding(options.vercelTeam)
    : null
  if (options.vercelTeam && !vercelTeam)
    throw new Error('--vercel-team must be an explicit team id or slug binding')
  if (vercelTeam && !vercelProject)
    throw new Error('--vercel-team supplied without --vercel-project binding')
  const vercelToken = options.vercelToken ?? ''
  if (vercelProject && (!vercelToken || /\s/.test(vercelToken) || vercelToken.length > 512))
    throw new Error(
      'Vercel observation requires a token via the BIKINPAKEAI_VERCEL_TOKEN environment variable (never a CLI arg)',
    )
  if (!vercelProject && vercelToken)
    throw new Error('Vercel token supplied without --vercel-project binding')
  const vercelBinding: VercelBinding | null = vercelProject
    ? { project: vercelProject, team: vercelTeam }
    : null
  const specAccount = options.specAssistantAccount ?? null
  if (
    specAccount !== null &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(specAccount)
  )
    throw new Error(
      '--spec-assistant-account must be an explicit account label (letters, digits, dot, dash, underscore)',
    )
  const specKey = options.specAssistantKey ?? ''
  if (specAccount && (!specKey || /\s/.test(specKey) || specKey.length > 512))
    throw new Error(
      'Spec assistant requires a provider key via the BIKINPAKEAI_OPENAI_API_KEY environment variable (never a CLI arg)',
    )
  if (!specAccount && specKey)
    throw new Error(
      'Spec assistant key supplied without --spec-assistant-account binding',
    )
  const specLimits = {
    maxRequests: Math.min(
      Math.max(options.specAssistantMaxRequests ?? 20, 1),
      100,
    ),
    minIntervalMs: Math.min(
      Math.max(options.specAssistantMinIntervalMs ?? 3_000, 0),
      60_000,
    ),
    timeoutMs: options.specAssistantTimeoutMs,
  }
  const verifyBounds = {
    timeoutMs: Math.min(
      Math.max(options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS, 1),
      MAX_VERIFY_TIMEOUT_MS,
    ),
    outputBytes: Math.min(
      Math.max(options.verifyOutputBytes ?? VERIFY_OUTPUT_BYTES, 1),
      MAX_VERIFY_OUTPUT_BYTES,
    ),
  }
  // One verification at a time; handle kept so cancel/disconnect/
  // stop can kill the process group.
  let activeVerify: VerifyRunHandle | null = null
  // Synchronous slot reservation (Gemini PR #19 P2): set before any
  // await in /api/verify/run so concurrent requests cannot both
  // pass the guard and spawn parallel processes.
  let verifyInFlight = false
  // Set when a run's process-group cleanup could not be verified:
  // the runner stays unavailable until bridge restart rather than
  // releasing the slot over a possibly-live job.
  let verifyBlocked = false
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
  // Live-session identity for deployment-observation freshness
  // (PR #22): minted at pairing, never the session token itself.
  let sessionId: string | null = null
  let connectedAt: string | null = null
  let vercelInFlight = false
  // Spec assistant spend/duplicate guards: one in-flight call,
  // requestIds claimed for the pairing session, and a per-process
  // dispatch counter + last-dispatch time that survive re-pairing
  // (restarting the bridge is the operator's explicit reset).
  let specInFlight = false
  let specAbort: AbortController | null = null
  let specActiveRequestId: string | null = null
  const specRequestIds = new Set<string>()
  // Bridge-owned approval (Dot PR #27 P2): a client-asserted
  // confirmed flag is not proof of preview approval at the paid
  // boundary. Registering a preview mints a one-time code printed
  // only in this terminal, bound to the exact context digest,
  // account, and live pairing session; propose must present it.
  const specApprovals = new Map<string, {
    code: string
    /** One-time token for the bridge-served trusted approval page;
     * printed only in this terminal, never returned to workspace. */
    pageToken: string
    contextJson: string
    contextDigest: string
    sessionToken: string
    expiresAt: number
    attempts: number
    /** Set only by the operator approving on the bridge page. */
    approved: boolean
  }>()
  // Request-scoped cancellation from approval through settlement
  // (Dot PR #27 P2): cancel before dispatch prevents dispatch;
  // cancel during provider call rejects any late result.
  // Cancelled requestIds with expiry; never bulk-cleared (Dot PR
  // #27 P2: clearing at a cap could resurrect a late success).
  // The active request's cancellation is additionally held in
  // specActiveCancelled until settlement, outside any eviction.
  const specCancelled = new Map<string, number>()
  let specActiveCancelled = false
  const pruneSpecCancelled = () => {
    const now = Date.now()
    for (const [id, expiresAt] of specCancelled)
      if (expiresAt <= now && id !== specActiveRequestId)
        specCancelled.delete(id)
    // Unexpired cancellations are never evicted (Dot PR #27 P3):
    // admission is refused under pressure instead (see preview).
  }
  let specDispatches = 0
  let specLastDispatchAt = 0
  // Result watching (slice 2): fs.watch on the repo root, filtered to
  // the allowlisted result filenames (v3 + legacy v1), debounced. The version counter rides on
  // repo state so the workspace notices between polls; metadata is
  // always recomputed fresh on read, so a missed fs event (atomic
  // rename, watcher failure) still surfaces on the next poll.
  let resultVersion = 0
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  let watcher: ReturnType<typeof watch> | null = null
  const repoState = () => ({
    ...readRepoState(repo),
    resultVersion,
    // Capability is operator-authorized at startup, never pairing-
    // granted; the workspace only offers write when this is true.
    capabilities: {
      handoffWrite: options.allowHandoffWrite === true,
      verify: verifyCommands.length > 0,
      verifyTrustedCodeOnly: verifyCommands.length > 0,
      verifyCommands,
      githubReadonly: githubRepo !== null,
      githubRepo,
      vercelReadonly: vercelBinding !== null,
      vercelProject: vercelBinding?.project ?? null,
      vercelTeam: vercelBinding?.team ?? null,
      specAssistant: specAccount !== null,
      specAssistantAccount: specAccount,
      specAssistantModel: specAccount ? SPEC_ASSISTANT_MODEL : null,
    },
    handoffFiles: readHandoffFiles(repo),
  })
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


  // Trusted approval surface on its OWN loopback origin (separate
  // port = separate origin from the workspace, Dot PR #27 P2):
  // the operator opens the terminal link and sees the exact
  // registered context rendered by the bridge, not workspace JS.
  // One-time page token exists only in the terminal log line.
  const handleApprovalPage = (req: Request): Response => {
    const url = new URL(req.url)
    const host = req.headers.get('host') ?? ''
    const match = url.pathname.match(/^\/spec-approval\/([0-9a-f]{32})(\/approve)?$/)
    const html = (body: string, status = 200) =>
      new Response(
        `<!doctype html><meta charset="utf-8"><title>Spec review approval</title>` +
          `<body style="font-family:system-ui;max-width:760px;margin:40px auto;padding:0 16px">${body}</body>`,
        {
          status,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-frame-options': 'DENY',
            'referrer-policy': 'no-referrer',
            'content-security-policy':
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
            'x-content-type-options': 'nosniff',
          },
        },
      )
    if (!match) return html('<h1>Not found</h1>', 404)
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
    const entry = [...specApprovals.entries()].find(
      ([, a]) => a.pageToken === match[1],
    )
    if (!hostOk || !entry || entry[1].expiresAt <= Date.now())
      return html('<h1>Approval link expired or invalid</h1>', 404)
    const [, approval] = entry
    const escapeHtml = (text: string) =>
      text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    if (req.method === 'POST' && match[2]) {
      approval.approved = true
      return html(
        '<h1>Approved</h1><p>Return to the workspace and enter the terminal approval code to send exactly this preview.</p>',
      )
    }
    if (req.method !== 'GET') return html('<h1>Method not allowed</h1>', 405)
    return html(
      `<h1>Approve spec review?</h1>` +
        `<p>Account <strong>${escapeHtml(specAccount ?? '')}</strong> · context sha256:${approval.contextDigest.slice(0, 12)} · expires in 5 minutes. ` +
        `This is the exact context that will be sent to the provider. Approving here plus the terminal code in the workspace sends it; proposals never mutate the plan.</p>` +
        `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;background:#faf8fd;border:1px solid #e9e4ef;border-radius:8px;padding:12px">${escapeHtml(approval.contextJson)}</pre>` +
        (approval.approved
          ? '<p><strong>Already approved.</strong></p>'
          : `<form method="post" action="/spec-approval/${approval.pageToken}/approve"><button type="submit">Approve exactly this context</button></form>`),
    )
  }
  // Started after the main listener (below) so a main-port
  // startup failure cannot leak an approval listener (Dot P3).
  let approvalServer: ReturnType<typeof Bun.serve> | null = null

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
      // Approval page is NOT served here: it lives on a separate
      // loopback origin (own port) so workspace content never
      // shares an origin with operator approval (Dot PR #27 P2).
      if (!url.pathname.startsWith('/api/'))
        return json({ error: 'not found' }, 404, origin)
      // Fail-closed: opaque/unknown origins never reach pairing or data.
      if (!isAllowedOrigin(origin))
        return json(
          { error: 'origin refused: pair from a loopback-served workspace (file:// is fail-closed)' },
          403,
          origin,
        )
      // Fail-closed latch is bridge-wide: even a changed/new
      // session gets 503, never a fresh run over a possibly-live
      // previous job.
      if (
        req.method === 'POST' &&
        url.pathname === '/api/verify/run' &&
        verifyBlocked
      )
        return json(
          { error: 'verification runner unavailable: a previous run cleanup could not be verified; confirm the previous job stopped, then restart the bridge' },
          503, origin,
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
        sessionId = randomBytes(16).toString('hex')
        connectedAt = new Date().toISOString()
        token = randomBytes(32).toString('hex')
        log('Paired with workspace.')
        return json({ token, repo: repoState() }, 200, origin)
      }
      const auth = req.headers.get('authorization') ?? ''
      const handoffWrite = req.method === 'POST' && url.pathname === '/api/handoff/write'
      const rejectUnwrittenHandoff = (error: string, status: number) =>
        json({ error, outcome: 'not-written' }, status, origin)
      if (!token || origin !== pairedOrigin || !safeEqual(auth, `Bearer ${token}`))
        return handoffWrite ? rejectUnwrittenHandoff('not paired', 401) : json({ error: 'not paired' }, 401, origin)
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
      if (handoffWrite) {
        // Separate capability: pairing/token/origin are necessary but
        // never sufficient — the operator must have started the
        // bridge with --allow-handoff-write.
        if (options.allowHandoffWrite !== true)
          return rejectUnwrittenHandoff('handoff write is not enabled on this bridge (restart with --allow-handoff-write); download the handoff instead', 403)
        // Bounded byte read BEFORE parsing (Dot PR #18 P2): the wire
        // cap accounts for worst-case JSON escaping (\u00XX = 6 bytes
        // per content byte) so a valid max-size handoff is never
        // falsely rejected, while memory stays bounded regardless
        // of the declared content-length.
        const wireCap = 6 * 2 * MAX_HANDOFF_BYTES + 64 * 1024
        const sessionToken = token
        const sessionOrigin = pairedOrigin
        let raw = ''
        if (req.body) {
          const reader = req.body.getReader()
          const decoder = new TextDecoder()
          let total = 0
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            total += value.byteLength
            if (total > wireCap) {
              await reader.cancel().catch(() => {})
              return rejectUnwrittenHandoff('handoff write body too large', 413)
            }
            raw += decoder.decode(value, { stream: true })
          }
          raw += decoder.decode()
        }
        // Revalidate the session after the await, immediately before
        // any mutation: a disconnect/re-pair during the body read
        // must not let this request write.
        if (
          options.allowHandoffWrite !== true ||
          !token || token !== sessionToken ||
          pairedOrigin !== sessionOrigin || origin !== pairedOrigin ||
          !safeEqual(auth, `Bearer ${token}`)
        )
          return rejectUnwrittenHandoff('session changed during handoff write; nothing written', 401)
        let body: HandoffWriteRequest | null = null
        try {
          body = JSON.parse(raw) as HandoffWriteRequest
        } catch {
          return rejectUnwrittenHandoff('handoff write requires a JSON body', 400)
        }
        const result = writeHandoffFiles(repo, body)
        if (!result.ok)
          return json(
            {
              error: result.error,
              outcome: result.recovery?.needsRecovery.length ? 'unknown' : 'not-written',
              handoffFiles: result.handoffFiles,
              recovery: result.recovery,
            },
            result.status, origin,
          )
        log(`Handoff written to repository root (${result.runId}).`)
        return json({ ...result, repo: repoState() }, 200, origin)
      }
      if (req.method === 'POST' && url.pathname === '/api/verify/cancel') {
        if (!activeVerify)
          return json({ error: 'no verification is running' }, 409, origin)
        activeVerify.cancel()
        return json({ ok: true, cancelling: true }, 200, origin)
      }
      if (req.method === 'POST' && url.pathname === '/api/verify/run') {
        // Separate capability: pairing/token/origin are necessary
        // but never sufficient — the operator must have allowlisted
        // exact argv commands at startup.
        if (verifyCommands.length === 0)
          return json(
            { error: 'verification runner is not enabled on this bridge (restart with --verify-command \'["bun","test","tests/"]\'); manual verification still works' },
            403, origin,
          )
        // Reserve the slot synchronously, before any await, so two
        // concurrent requests cannot both pass and spawn parallel
        // processes (the first would leak past cancel/disconnect).
        if (verifyBlocked)
          return json(
            { error: 'verification runner unavailable: a previous run cleanup could not be verified; confirm the previous job stopped, then restart the bridge' },
            503, origin,
          )
        if (verifyInFlight || activeVerify)
          return json({ error: 'a verification is already running' }, 409, origin)
        verifyInFlight = true
        const sessionToken = token
        const sessionOrigin = pairedOrigin
        try {
          // Bounded body read before parsing (binding is small).
          const wireCap = 16 * 1024
          let raw = ''
          if (req.body) {
            const reader = req.body.getReader()
            const decoder = new TextDecoder()
            let total = 0
            const deadline = Date.now() + 5_000
            for (;;) {
              const remaining = deadline - Date.now()
              if (remaining <= 0) {
                await reader.cancel().catch(() => {})
                return json({ error: 'verification request body read timed out' }, 408, origin)
              }
              let raceTimer: ReturnType<typeof setTimeout> | undefined
              const read = await Promise.race([
                reader.read(),
                new Promise<null>((resolveRace) => {
                  raceTimer = setTimeout(() => resolveRace(null), remaining)
                }),
              ])
              if (raceTimer) clearTimeout(raceTimer)
              if (read === null) {
                await reader.cancel().catch(() => {})
                return json({ error: 'verification request body read timed out' }, 408, origin)
              }
              const { done, value } = read
              if (done) break
              total += value.byteLength
              if (total > wireCap) {
                await reader.cancel().catch(() => {})
                return json({ error: 'verification request body too large' }, 413, origin)
              }
              raw += decoder.decode(value, { stream: true })
            }
            raw += decoder.decode()
          }
          // Revalidate the session after the await, before any
          // spawn: a disconnect during the body read must not let
          // this request start a process.
          if (
            !token || token !== sessionToken ||
            pairedOrigin !== sessionOrigin || origin !== pairedOrigin ||
            !safeEqual(auth, `Bearer ${token}`)
          )
            return json(
              { error: 'session changed during verification request; nothing run' },
              401, origin,
            )
          let body: Record<string, unknown> | null = null
          try {
            body = JSON.parse(raw) as Record<string, unknown>
          } catch {
            return json({ error: 'verification requires a JSON body' }, 400, origin)
          }
          // Strict key allowlist: the workspace selects by id only.
          // Any other field (argv/command/cwd/env/shell/args/...) is
          // refused outright, not ignored.
          const allowedKeys = new Set([
            'confirmed', 'commandId', 'runId', 'ctxId', 'specDigest',
            'handoffDigest', 'expectedRepoId', 'expectedHead',
          ])
          if (
            !body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).some((k) => !allowedKeys.has(k))
          )
            return json(
              { error: 'verification commands are allowlisted by the bridge operator; select one by commandId only' },
              400, origin,
            )
          if (body.confirmed !== true)
            return json(
              { error: 'verification requires explicit user confirmation' },
              400, origin,
            )
          const command = verifyCommands.find((c) => c.id === body!.commandId)
          if (!command)
            return json({ error: 'unknown verification commandId' }, 400, origin)
          const { runId, ctxId, specDigest, handoffDigest, expectedRepoId, expectedHead } =
            body
          if (
            !isRunId(runId) ||
            typeof ctxId !== 'string' || !ctxId || ctxId.length > 128 ||
            !isDigest(specDigest) || !isDigest(handoffDigest) ||
            typeof expectedRepoId !== 'string' ||
            typeof expectedHead !== 'string'
          )
            return json(
              { error: 'verification requires a valid run binding (runId, ctxId, specDigest, handoffDigest, expectedRepoId, expectedHead)' },
              400, origin,
            )
          const state = readRepoState(repo)
          if (state.repoId !== expectedRepoId || state.head !== expectedHead)
            return json(
              { error: 'repository observation drifted from the expected repo/head; refresh and re-confirm' },
              409, origin,
            )
          if (state.dirty)
            return json(
              { error: 'working tree is dirty — locally verified requires a clean tree at the bound head' },
              409, origin,
            )
          const handle = (options.startVerificationOverride ?? startVerification)(
            repo,
            command,
            {
              runId, ctxId, specDigest, handoffDigest,
              expectedRepoId, expectedHead,
            },
            verifyBounds,
          )
          activeVerify = handle
          log(`Verification started: ${command.argv.join(' ')} (${runId})`)
          try {
            const record = await handle.promise
            // Latch the fail-closed block immediately on the
            // internal cleanup result, before any session-specific
            // response (Dot PR #19 P2): a disconnect/re-pair during
            // an unverified-cleanup run must not release the runner.
            if (record.cleanupUnverified) verifyBlocked = true
            // Session changed mid-run (disconnect cancels the run,
            // but a record must never go to a different session).
            if (
              !token || token !== sessionToken ||
              pairedOrigin !== sessionOrigin || origin !== pairedOrigin
            )
              return json(
                { error: 'session changed during verification; no record issued' },
                401, origin,
              )
            log(`Verification ${record.outcome}: ${command.argv.join(' ')} exit=${record.exitCode} (${runId})`)
            return json({ verification: record, repo: repoState() }, 200, origin)
          } finally {
            if (activeVerify === handle) activeVerify = null
          }
        } finally {
          verifyInFlight = false
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/github/observe') {
        // Separate capability: pairing/token/origin are necessary
        // but never sufficient — the operator must have bound a
        // GitHub repository + token at startup. The workspace
        // supplies nothing: no repo, no commit, no token.
        if (!githubRepo)
          return json(
            { error: 'GitHub observation is not enabled on this bridge (restart with --github-repo owner/name and BIKINPAKEAI_GITHUB_TOKEN set); manual operation still works' },
            403, origin,
          )
        const sessionToken = token
        const sessionOrigin = pairedOrigin
        try {
          const observation = await observeGithub(
            repo,
            githubRepo,
            githubToken,
            options.githubFetch ?? fetch,
          )
          // Session changed mid-observation: no evidence to a
          // different session.
          if (
            !token || token !== sessionToken ||
            pairedOrigin !== sessionOrigin || origin !== pairedOrigin
          )
            return json(
              { error: 'session changed during GitHub observation; no evidence issued' },
              401, origin,
            )
          log(
            `GitHub observed ${githubRepo}@${observation.commit.slice(0, 7)} CI=${observation.ci.state}`,
          )
          return json({ observation, repo: repoState() }, 200, origin)
        } catch (e) {
          return json(
            { error: e instanceof Error ? e.message : 'GitHub observation failed' },
            502, origin,
          )
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/vercel/observe') {
        // Separate capability: pairing/token/origin are necessary
        // but never sufficient — the operator must have bound a
        // Vercel project (+ team) and token at startup. The
        // workspace supplies nothing: no project, no team, no token,
        // and there is no mutation/promotion path at all.
        if (!vercelBinding)
          return json(
            { error: 'Vercel observation is not enabled on this bridge (restart with --vercel-project <idOrName> [--vercel-team <teamIdOrSlug>] and BIKINPAKEAI_VERCEL_TOKEN set); manual operation still works' },
            403, origin,
          )
        if (vercelInFlight)
          return json({ error: 'a Vercel observation is already running' }, 409, origin)
        vercelInFlight = true
        const sessionToken = token
        const sessionOrigin = pairedOrigin
        const activeSessionId = sessionId
        const activeConnectedAt = connectedAt
        try {
          // Bounded body read BEFORE parsing; strict key allowlist
          // — confirmed only, no binding/token fields.
          let raw = ''
          if (req.body) {
            const reader = req.body.getReader()
            const decoder = new TextDecoder()
            let total = 0
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              total += value.byteLength
              if (total > 4096) {
                await reader.cancel().catch(() => {})
                return json({ error: 'Vercel observation body too large' }, 413, origin)
              }
              raw += decoder.decode(value, { stream: true })
            }
            raw += decoder.decode()
          }
          let body: Record<string, unknown> | null = null
          try {
            body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null
          } catch {
            return json({ error: 'Vercel observation requires a JSON body' }, 400, origin)
          }
          if (
            !body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).some((k) => k !== 'confirmed') ||
            body.confirmed !== true
          )
            return json(
              { error: 'Vercel observation requires explicit user confirmation and no project/team/token fields — the binding is operator-set at bridge startup' },
              400, origin,
            )
          if (!activeSessionId || !activeConnectedAt)
            return json({ error: 'not paired' }, 401, origin)
          const observation = await observeVercel(
            vercelBinding,
            vercelToken,
            { sessionId: activeSessionId, connectedAt: activeConnectedAt },
            options.vercelFetch ?? fetch,
          )
          if (
            !token || token !== sessionToken ||
            pairedOrigin !== sessionOrigin || origin !== pairedOrigin ||
            sessionId !== activeSessionId
          )
            return json(
              { error: 'session changed during Vercel observation; no evidence issued' },
              401, origin,
            )
          log(
            `Vercel observed ${observation.projectName} (${observation.projectId}): ${observation.observations.length} deployment(s), production pointer ${observation.productionPointer}${observation.incomplete ? ', incomplete' : ''}`,
          )
          return json({ observation, repo: repoState() }, 200, origin)
        } catch (e) {
          return json(
            { error: e instanceof Error ? e.message : 'Vercel observation failed' },
            502, origin,
          )
        } finally {
          vercelInFlight = false
        }
      }
      if (
        req.method === 'POST' &&
        (url.pathname === '/api/spec-assistant/preview' ||
          url.pathname === '/api/spec-assistant/propose' ||
          url.pathname === '/api/spec-assistant/cancel')
      ) {
        // Separate capability: pairing/token/origin are necessary
        // but never sufficient — the operator must have bound a
        // specific account + provider key at startup. The workspace
        // supplies only its exact previewed context; it can never
        // supply a key, account, model, endpoint, or prompt.
        if (!specAccount)
          return json(
            { code: 'not-enabled', error: 'spec assistant is not enabled on this bridge (restart with --spec-assistant-account <label> and BIKINPAKEAI_OPENAI_API_KEY set); manual planning still works' },
            403, origin,
          )
        const sessionToken = token
        const sessionOrigin = pairedOrigin
        const sessionAlive = () =>
          Boolean(token) && token === sessionToken &&
          pairedOrigin === sessionOrigin && origin === pairedOrigin &&
          safeEqual(auth, `Bearer ${token}`)
        // Wire cap accounts for worst-case JSON escaping of a
        // max-size context string.
        const bounded = await readBoundedBody(req, 80 * 1024)
        if (!bounded.ok)
          return json({ code: bounded.code, error: bounded.error }, bounded.status, origin)
        if (!sessionAlive())
          return json(
            { code: 'cancelled', error: 'session changed during spec review; nothing sent' },
            401, origin,
          )
        let body: Record<string, unknown> | null = null
        try {
          body = JSON.parse(bounded.raw) as Record<string, unknown>
        } catch {
          return json({ code: 'invalid-context', error: 'spec review requires a JSON body' }, 400, origin)
        }
        if (!body || typeof body !== 'object' || Array.isArray(body))
          return json({ code: 'invalid-context', error: 'spec review requires a JSON object body' }, 400, origin)

        if (url.pathname === '/api/spec-assistant/cancel') {
          if (
            Object.keys(body).some((k) => k !== 'requestId') ||
            !isSpecRequestId(body.requestId)
          )
            return json({ code: 'invalid-context', error: 'cancel requires a requestId only' }, 400, origin)
          // Request-scoped from approval through settlement: record
          // the cancellation even if dispatch has not started yet
          // (body-read/validation), retire any approval, and abort
          // an active provider call. Already-accepted provider
          // work may still count toward cost.
          // Admission bound (Dot PR #27 P2): cancellation state is
          // allocated only for already-admitted work (live approval,
          // active dispatch, or dispatched request). Unknown IDs
          // allocate nothing, so cancel floods cannot grow state.
          const admitted =
            specApprovals.has(body.requestId) ||
            specActiveRequestId === body.requestId ||
            specRequestIds.has(body.requestId)
          if (!admitted)
            return json(
              { code: 'busy', error: 'no such admitted spec review to cancel' },
              409, origin,
            )
          pruneSpecCancelled()
          specCancelled.set(body.requestId, Date.now() + 10 * 60_000)
          if (specActiveRequestId === body.requestId)
            specActiveCancelled = true
          specApprovals.delete(body.requestId)
          if (specInFlight && specActiveRequestId === body.requestId)
            specAbort?.abort()
          return json({ ok: true, cancelling: true }, 200, origin)
        }

        const isPreview = url.pathname === '/api/spec-assistant/preview'
        const allowedKeys = new Set(
          isPreview
            ? ['requestId', 'contextJson']
            : ['confirmed', 'requestId', 'contextJson', 'approvalCode'],
        )
        if (
          Object.keys(body).some((k) => !allowedKeys.has(k)) ||
          (!isPreview && body.confirmed !== true) ||
          !isSpecRequestId(body.requestId) ||
          typeof body.contextJson !== 'string' ||
          (!isPreview && typeof body.approvalCode !== 'string')
        )
          return json(
            { code: 'invalid-context', error: 'spec review requires a requestId and the exact previewed context only' },
            400, origin,
          )
        const context = validateSpecContext(body.contextJson)
        if (!context)
          return json(
            { code: 'invalid-context', error: 'previewed context is not a valid allowlisted plan projection' },
            400, origin,
          )
        // Defense in depth: the operator key must never ride out
        // inside user context.
        if (specKey && body.contextJson.includes(specKey))
          return json(
            { code: 'invalid-context', error: 'previewed context cannot be sent' },
            400, origin,
          )
        const contextDigest = createHash('sha256').update(body.contextJson).digest('hex')

        if (isPreview) {
          if (
            specRequestIds.has(body.requestId) ||
            specApprovals.has(body.requestId) ||
            specCancelled.has(body.requestId)
          )
            return json({ code: 'duplicate', error: 'that spec review was already registered' }, 409, origin)
          // Bound outstanding approvals; expired ones are pruned.
          const now = Date.now()
          for (const [id, approval] of specApprovals)
            if (approval.expiresAt <= now) specApprovals.delete(id)
          if (specApprovals.size >= 5)
            return json({ code: 'busy', error: 'too many pending spec review approvals' }, 409, origin)
          pruneSpecCancelled()
          if (specCancelled.size > 1000)
            return json({ code: 'busy', error: 'too many pending spec review cancellations; try again shortly' }, 409, origin)
          const code = String(randomBytes(3).readUIntBE(0, 3) % 1_000_000).padStart(6, '0')
          const pageToken = randomBytes(16).toString('hex')
          const expiresAt = now + 5 * 60_000
          specApprovals.set(body.requestId, {
            code,
            pageToken,
            contextJson: body.contextJson,
            contextDigest,
            sessionToken: sessionToken!,
            expiresAt,
            attempts: 0,
            approved: false,
          })
          log(
            `Spec review approval: open http://127.0.0.1:${approvalServer?.port}/spec-approval/${pageToken} to inspect and approve the exact context (account ${specAccount}, sha256:${contextDigest.slice(0, 12)}), then enter approval code ${code} in the workspace. Expires in 5 minutes.`,
          )
          return json(
            { requestId: body.requestId, contextDigest, expiresAt: new Date(expiresAt).toISOString() },
            200, origin,
          )
        }

        // Propose: reserve the slot synchronously from here — no
        // await between the busy check and dispatch bookkeeping
        // except the provider call itself.
        if (specInFlight)
          return json({ code: 'busy', error: 'a spec review is already running' }, 409, origin)
        if (specCancelled.has(body.requestId))
          return json(
            { code: 'cancelled', error: 'that spec review was cancelled; nothing sent' },
            409, origin,
          )
        const approval = specApprovals.get(body.requestId)
        if (
          !approval ||
          !approval.approved ||
          approval.sessionToken !== sessionToken ||
          approval.contextDigest !== contextDigest ||
          approval.contextJson !== body.contextJson ||
          approval.expiresAt <= Date.now()
        ) {
          if (approval && approval.expiresAt <= Date.now())
            specApprovals.delete(body.requestId)
          return json(
            { code: 'invalid-context', error: 'no live bridge approval for exactly this preview (approve it on the bridge page first); review again' },
            403, origin,
          )
        }
        if (!safeEqual(body.approvalCode as string, approval.code)) {
          approval.attempts++
          if (approval.attempts >= 5) specApprovals.delete(body.requestId)
          return json(
            { code: 'invalid-context', error: 'approval code does not match the bridge terminal code' },
            403, origin,
          )
        }
        // Approval is one-time: consumed before dispatch, even on
        // provider failure/timeout.
        specApprovals.delete(body.requestId)
        if (specRequestIds.has(body.requestId))
          return json({ code: 'duplicate', error: 'that spec review was already sent' }, 409, origin)
        if (specDispatches >= specLimits.maxRequests)
          return json(
            { code: 'budget', error: 'spec review limit for this bridge process is reached; restart the bridge or plan manually' },
            429, origin,
          )
        const now = Date.now()
        if (now - specLastDispatchAt < specLimits.minIntervalMs)
          return json({ code: 'rate-limited', error: 'spec reviews are rate limited; try again shortly' }, 429, origin)
        specRequestIds.add(body.requestId)
        specDispatches++
        specLastDispatchAt = now
        specInFlight = true
        specActiveRequestId = body.requestId
        specActiveCancelled = false
        const abort = new AbortController()
        specAbort = abort
        try {
          const result = await fetchSpecProposals({
            contextJson: body.contextJson,
            apiKey: specKey,
            existingCriteria: context.criteria,
            fetchFn: options.specAssistantFetch ?? fetch,
            signal: abort.signal,
            timeoutMs: specLimits.timeoutMs,
          })
          if (specActiveCancelled || specCancelled.has(body.requestId as string))
            return json(
              { code: 'cancelled', error: 'spec review was cancelled; no proposals issued (accepted provider work may still count)' },
              409, origin,
            )
          if (!sessionAlive())
            return json(
              { code: 'cancelled', error: 'session changed during spec review; no proposals issued' },
              401, origin,
            )
          // Metadata-only log: outcome code, never context/key/body.
          log(`Spec review ${result.ok ? 'ok' : result.error} (account ${specAccount})`)
          if (!result.ok) {
            const status =
              result.error === 'timeout'
                ? 504
                : result.error === 'rate-limited'
                  ? 429
                  : result.error === 'cancelled'
                    ? 409
                    : 502
            return json({ code: result.error, error: 'spec review failed; nothing was changed' }, status, origin)
          }
          return json(
            {
              proposals: {
                gaps: result.proposals.gaps,
                criteria: result.proposals.criteria.map((criterion) => ({ criterion })),
              },
              account: specAccount,
              model: SPEC_ASSISTANT_MODEL,
            },
            200, origin,
          )
        } finally {
          specInFlight = false
          specActiveRequestId = null
          specActiveCancelled = false
          if (specAbort === abort) specAbort = null
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/disconnect') {
        activeVerify?.cancel()
        specAbort?.abort()
        specRequestIds.clear()
        specApprovals.clear()
        specCancelled.clear()
        token = null
        pairedOrigin = null
        sessionId = null
        connectedAt = null
        log('Workspace disconnected; token invalidated.')
        return json({ ok: true }, 200, origin)
      }
      return json({ error: 'not found' }, 404, origin)
    },
  })

  // Watcher starts after the main listener bound successfully.
  try {
    watcher = watch(repo, (_event, filename) => {
      if (!filename || !isResultFilename(filename)) return
      if (watchTimer) clearTimeout(watchTimer)
      watchTimer = setTimeout(() => { resultVersion++ }, 150)
    })
    options.onWatcherStart?.()
    watcher.on('error', () => { watcher = null })
  } catch {
    watcher = null // polling metadata remains the transport
  }

  try {
    approvalServer = specAccount
      ? Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch: (req) => handleApprovalPage(req),
        })
      : null
  } catch (e) {
    server.stop(true)
    watcher?.close()
    throw e
  }

  return {
    server,
    approvalPort: approvalServer?.port ?? null,
    repo,
    pairingCode: () => pairingCode,
    stop: () => {
      activeVerify?.cancel()
      specAbort?.abort()
      watcher?.close()
      approvalServer?.stop(true)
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
  const allowHandoffWrite = args.includes('--allow-handoff-write')
  const githubRepo = flag('--github-repo')
  // Token from the environment only: a CLI arg would leak via ps.
  const githubToken = process.env.BIKINPAKEAI_GITHUB_TOKEN
  // Capture-then-delete: no child process can inherit it afterwards.
  delete process.env.BIKINPAKEAI_GITHUB_TOKEN
  const vercelProject = flag('--vercel-project')
  const vercelTeam = flag('--vercel-team')
  const vercelToken = process.env.BIKINPAKEAI_VERCEL_TOKEN
  // Capture-then-delete: no child process can inherit it afterwards.
  delete process.env.BIKINPAKEAI_VERCEL_TOKEN
  const specAssistantAccount = flag('--spec-assistant-account')
  const specAssistantKey = process.env.BIKINPAKEAI_OPENAI_API_KEY
  // Capture-then-delete: no child process can inherit it afterwards.
  delete process.env.BIKINPAKEAI_OPENAI_API_KEY
  const allowVerifyTrustedRepo = args.includes('--allow-verify-trusted-repo')
  const verifyCommands: string[][] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--verify-command') continue
    try {
      verifyCommands.push(parseVerifyCommandFlag(args[i + 1] ?? ''))
    } catch (e) {
      console.error(e instanceof Error ? e.message : 'invalid --verify-command')
      process.exit(2)
    }
  }
  let bridge: ReturnType<typeof createBridge>
  try {
    bridge = createBridge({
      repo, port, workspaceFile: workspace, allowHandoffWrite, verifyCommands,
      allowVerifyTrustedRepo, githubRepo, githubToken,
      vercelProject, vercelTeam, vercelToken,
      specAssistantAccount, specAssistantKey,
    })
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'invalid bridge options')
    process.exit(2)
  }
  const caps = [
    allowHandoffWrite ? 'explicit handoff write' : null,
    verifyCommands.length ? 'locally verified runner' : null,
    githubRepo ? 'GitHub read-only observation' : null,
    vercelProject ? 'Vercel read-only deployment observation' : null,
    specAssistantAccount ? 'spec assistant (bridge custody)' : null,
  ].filter(Boolean)
  console.log(`bikinpakeai bridge (${caps.length ? `read-only + ${caps.join(' + ')}` : 'read-only'}) bound to ${bridge.repo} — watching ${RESULT_FILENAMES.join(' + ')}`)
  if (allowHandoffWrite)
    console.log(`Handoff write ENABLED: paired workspace may write ${HANDOFF_FILENAMES.join(' + ')} at the repository root, only on explicit confirmed request.`)
  if (verifyCommands.length)
    console.log(`Verification runner ENABLED (trusted repository code only — commands run with your user privileges, NOT sandboxed): paired workspace may run only these operator-allowlisted commands (no shell) in the bound repo: ${verifyCommands.map((c) => JSON.stringify(c)).join(' ')}`)
  if (githubRepo)
    console.log(`GitHub observation ENABLED (read-only): paired workspace may observe ${githubRepo} commit/PR/CI state for the exact local HEAD. Token stays in this process; nothing is written to GitHub.`)
  if (vercelProject)
    console.log(`Vercel observation ENABLED (read-only): paired workspace may observe deployments of project ${vercelProject}${vercelTeam ? ` in team ${vercelTeam}` : ' in the token owner personal account'}. Token stays in this process; no deployment is created, promoted, or mutated.`)
  if (specAssistantAccount)
    console.log(`Spec assistant ENABLED (bridge custody): paired workspace may send its exact previewed plan context for proposals under account ${specAssistantAccount} (${SPEC_ASSISTANT_MODEL}). The provider key stays in this process; there is no add-key UI and proposals never mutate the plan.`)
  console.log(`Listening on http://127.0.0.1:${bridge.server.port} — loopback only`)
  console.log(`Pairing code: ${bridge.pairingCode()}`)
  console.log('In bikinpakeai Development, connect the local bridge and enter this code.')
}

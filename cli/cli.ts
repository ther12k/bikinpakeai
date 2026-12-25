#!/usr/bin/env bun
// bikinpakeai local CLI: status / task next / validate over local
// handoff, result, and project-snapshot files. Read-only by
// construction — there is no write path, no network, no token.
// File reads follow the MCP/bridge pattern: lstat first, then
// O_NOFOLLOW open of a regular file only (symlinks refused, never
// followed), size-capped; directory mode reads only the fixed
// transport filenames under the bound root, v3 before legacy v1.
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  constants,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  HANDOFF_FILENAMES,
  RESULT_FILENAMES,
  pickTransportFile,
  type Handoff,
  type Result,
} from '../src/handoff-contract'
import { MAX_SNAPSHOT_BYTES, type ProjectSnapshot } from '../src/project-snapshot'
import {
  CLI_USAGE,
  CliUsageError,
  classifyAndValidate,
  handoffTasks,
  nextTasks,
  parseCliArgs,
  renderNext,
  renderSummary,
  snapshotTasks,
  summarizeHandoff,
  summarizeResultOnly,
  summarizeSnapshot,
  validatePair,
  type CliSummary,
  type CliTask,
} from '../src/cli-core'

const MAX_READ_BYTES = MAX_SNAPSHOT_BYTES

class CliInputError extends Error {}

type SafeRead =
  | { state: 'absent' }
  | { state: 'refused'; reason: string }
  | { state: 'present'; text: string }

/** Read one regular file without following symlinks. A dangling
 *  symlink is present-but-refused, never absent. */
function safeReadFile(path: string): SafeRead {
  try {
    lstatSync(path)
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return { state: 'absent' }
    return { state: 'refused', reason: `cannot stat ${path}` }
  }
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return { state: 'refused', reason: `${path} is not a regular file (symlinks are refused)` }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile())
      return { state: 'refused', reason: `${path} is not a regular file` }
    if (stat.size > MAX_READ_BYTES)
      return { state: 'refused', reason: `${path} exceeds ${MAX_READ_BYTES} bytes` }
    return { state: 'present', text: readFileSync(fd, 'utf8') }
  } finally {
    closeSync(fd)
  }
}

type TransportRead = SafeRead & { name: string }

function readTransport(root: string, names: readonly [string, string]): TransportRead {
  const read = (name: string): TransportRead => {
    const path = resolve(root, name)
    if (!path.startsWith(root + sep))
      return { name, state: 'refused', reason: 'path escapes bound root' }
    return { name, ...safeReadFile(path) }
  }
  const v3 = read(names[0])
  if (v3.state !== 'absent') return v3 // present-or-refused v3 wins
  return pickTransportFile([
    { ...v3, exists: false, refused: false },
    (() => {
      const v1 = read(names[1])
      return { ...v1, exists: v1.state === 'present', refused: v1.state === 'refused' }
    })(),
  ])
}

type Loaded = {
  summary: CliSummary
  tasks: CliTask[]
}

function invalid(file: string, errors: string[]): never {
  throw new CliInputError(`${file} is invalid:\n  - ${errors.join('\n  - ')}`)
}

function loadDirectory(dir: string): Loaded {
  let root: string
  try {
    root = realpathSync(resolve(dir))
  } catch {
    throw new CliInputError(`cannot read directory ${dir}`)
  }
  if (!lstatSync(root).isDirectory())
    throw new CliInputError(`${dir} is not a directory`)
  const handoffRead = readTransport(root, HANDOFF_FILENAMES)
  const resultRead = readTransport(root, RESULT_FILENAMES)
  let handoff: Handoff | null = null
  let result: Result | null = null
  if (handoffRead.state === 'refused')
    throw new CliInputError(handoffRead.reason)
  if (resultRead.state === 'refused')
    throw new CliInputError(resultRead.reason)
  if (handoffRead.state === 'present') {
    const v = classifyAndValidate(handoffRead.text)
    if (!v.ok || v.kind !== 'handoff') invalid(handoffRead.name, v.ok ? ['not a handoff file'] : v.errors)
    else handoff = v.value
  }
  if (resultRead.state === 'present') {
    const v = classifyAndValidate(resultRead.text)
    if (!v.ok || v.kind !== 'result') invalid(resultRead.name, v.ok ? ['not a result file'] : v.errors)
    else result = v.value
  }
  if (handoff && result) {
    const pairErrors = validatePair(handoff, result)
    if (pairErrors.length > 0)
      invalid(`${handoffRead.name} + ${resultRead.name}`, pairErrors)
  }
  if (!handoff && !result)
    throw new CliInputError(
      `no ${HANDOFF_FILENAMES[0]} or ${RESULT_FILENAMES[0]} in ${dir}`,
    )
  if (handoff)
    return { summary: summarizeHandoff(handoff, result), tasks: handoffTasks(handoff, result) }
  return {
    summary: summarizeResultOnly(result as Result),
    tasks: (result as Result).tasks.map((t) => ({
      id: t.id,
      title: t.id,
      status: t.status,
      priority: null,
      area: null,
      acceptance: [],
      source: 'tasks' as const,
    })),
  }
}

function loadFile(path: string): Loaded {
  const read = safeReadFile(resolve(path))
  if (read.state === 'absent') throw new CliInputError(`no such file: ${path}`)
  if (read.state === 'refused') throw new CliInputError(read.reason)
  const v = classifyAndValidate(read.text)
  if (!v.ok) invalid(path, v.errors)
  if (v.kind === 'handoff')
    return { summary: summarizeHandoff(v.value, null), tasks: handoffTasks(v.value, null) }
  if (v.kind === 'result')
    return {
      summary: summarizeResultOnly(v.value),
      tasks: v.value.tasks.map((t) => ({
        id: t.id,
        title: t.id,
        status: t.status,
        priority: null,
        area: null,
        acceptance: [],
        source: 'tasks' as const,
      })),
    }
  const snapshot = v.value as ProjectSnapshot
  return { summary: summarizeSnapshot(snapshot), tasks: snapshotTasks(snapshot) }
}

function load(path: string): Loaded {
  let stat
  try {
    stat = lstatSync(resolve(path))
  } catch {
    throw new CliInputError(`no such path: ${path}`)
  }
  if (stat.isSymbolicLink())
    throw new CliInputError(`${path} is a symlink (symlinks are refused)`)
  return stat.isDirectory() ? loadDirectory(path) : loadFile(path)
}

function validateOne(path: string): { path: string; kind: string; ok: boolean; errors: string[] }[] {
  let stat
  try {
    stat = lstatSync(resolve(path))
  } catch {
    return [{ path, kind: 'unknown', ok: false, errors: ['no such path'] }]
  }
  if (stat.isSymbolicLink())
    return [{ path, kind: 'unknown', ok: false, errors: ['symlink refused'] }]
  if (stat.isDirectory()) {
    const root = realpathSync(resolve(path))
    const rows = []
    let dirHandoff: Handoff | null = null
    let dirResult: Result | null = null
    let dirHandoffName = ''
    let dirResultName = ''
    for (const names of [HANDOFF_FILENAMES, RESULT_FILENAMES]) {
      const read = readTransport(root, names)
      if (read.state === 'absent') continue
      if (read.state === 'refused') {
        rows.push({ path: join(path, read.name), kind: 'unknown', ok: false, errors: [read.reason] })
        continue
      }
      const v = classifyAndValidate(read.text)
      // Slot kind must match the transport filename: a result file
      // sitting in the handoff slot is invalid here, as in load.
      const slotKind = names === HANDOFF_FILENAMES ? 'handoff' : 'result'
      const slotOk = v.ok && v.kind === slotKind
      if (slotOk && v.kind === 'handoff') {
        dirHandoff = v.value
        dirHandoffName = read.name
      }
      if (slotOk && v.kind === 'result') {
        dirResult = v.value
        dirResultName = read.name
      }
      rows.push({
        path: join(path, read.name),
        kind: v.kind,
        ok: slotOk,
        errors: slotOk ? [] : v.ok ? [`expected a ${slotKind} file in this slot`] : v.errors,
      })
    }
    if (dirHandoff && dirResult) {
      const pairErrors = validatePair(dirHandoff, dirResult)
      rows.push({
        // Label with the files actually read (legacy v1 names included),
        // not the preferred v3 names.
        path: `${join(path, dirHandoffName)} + ${join(path, dirResultName)}`,
        kind: 'pair',
        ok: pairErrors.length === 0,
        errors: pairErrors,
      })
    }
    if (rows.length === 0)
      rows.push({
        path,
        kind: 'unknown',
        ok: false,
        errors: [`no ${HANDOFF_FILENAMES[0]} or ${RESULT_FILENAMES[0]} in directory`],
      })
    return rows
  }
  const read = safeReadFile(resolve(path))
  if (read.state !== 'present')
    return [
      {
        path,
        kind: 'unknown',
        ok: false,
        errors: [read.state === 'absent' ? 'no such file' : read.reason],
      },
    ]
  const v = classifyAndValidate(read.text)
  return [{ path, kind: v.kind, ok: v.ok, errors: v.ok ? [] : v.errors }]
}

function main(argv: string[]): number {
  let command
  try {
    command = parseCliArgs(argv)
  } catch (e) {
    if (e instanceof CliUsageError) {
      console.error(`${e.message}\n\n${CLI_USAGE}`)
      return 2
    }
    throw e
  }
  if (command.name === 'help') {
    console.log(CLI_USAGE)
    return 0
  }
  try {
    if (command.name === 'validate') {
      const rows = command.paths.flatMap(validateOne)
      // An explicit handoff+result pair must also bind to each other.
      if (command.paths.length === 2) {
        const classified = command.paths.map((path) => {
          const read = safeReadFile(resolve(path))
          return read.state === 'present' ? classifyAndValidate(read.text) : null
        })
        const handoff = classified.find((v) => v?.ok && v.kind === 'handoff')
        const result = classified.find((v) => v?.ok && v.kind === 'result')
        if (handoff?.ok && handoff.kind === 'handoff' &&
            result?.ok && result.kind === 'result') {
          const pairErrors = validatePair(handoff.value, result.value)
          rows.push({
            path: command.paths.join(' + '),
            kind: 'pair',
            ok: pairErrors.length === 0,
            errors: pairErrors,
          })
        }
      }
      const ok = rows.every((r) => r.ok)
      if (command.json) console.log(JSON.stringify({ ok, files: rows }, null, 2))
      else
        for (const row of rows)
          console.log(
            row.ok
              ? `OK ${row.path} (${row.kind})`
              : `INVALID ${row.path} (${row.kind}):\n  - ${row.errors.join('\n  - ')}`,
          )
      return ok ? 0 : 1
    }
    const loaded = load(command.path)
    if (command.name === 'status') {
      console.log(
        command.json ? JSON.stringify(loaded.summary, null, 2) : renderSummary(loaded.summary),
      )
      return 0
    }
    const next = nextTasks(loaded.tasks, command.limit)
    console.log(
      command.json
        ? JSON.stringify({ project: loaded.summary.project, next }, null, 2)
        : renderNext(next),
    )
    return 0
  } catch (e) {
    if (e instanceof CliInputError) {
      console.error(e.message)
      return 2
    }
    throw e
  }
}

process.exitCode = main(process.argv.slice(2))

import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyAndValidate,
  handoffTasks,
  nextTasks,
  parseCliArgs,
  summarizeHandoff,
  validatePair,
  type CliTask,
} from '../src/cli-core'
import { buildHandoff, type HandoffInput } from '../src/handoff-contract'
import {
  recordFromV1,
  serializeSnapshotV2,
  type ProjectSnapshotV2,
} from '../src/project-store'
import { projectKey } from '../src/storage-keys'
import { snapshotTasks, summarizeSnapshot } from '../src/cli-core'

const root = join(import.meta.dir, '..')
const cli = join(root, 'cli', 'cli.ts')
const run = (args: string[], cwd = root) =>
  spawnSync('bun', [cli, ...args], { cwd, encoding: 'utf8' })

const input: HandoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic',
  agent: 'Pi',
  branch: 'main',
  stack: ['React + Vite'],
  plan: { overview: 'Overview.', criteria: ['Book fast'], requirements: [], flows: [], scope: [] },
  boardTasks: [
    {
      id: 'low-todo', number: 1, title: 'Low todo', description: '',
      status: 'todo', priority: 'Low', area: 'Development',
      assignee: 'agent', checklist: [],
    },
    {
      id: 'high-backlog', number: 2, title: 'High backlog', description: '',
      status: 'backlog', priority: 'High', area: 'Development',
      assignee: 'agent', checklist: [{ id: 'c1', text: 'Works', done: false }],
    },
    {
      id: 'high-progress', number: 3, title: 'High progress', description: '',
      status: 'progress', priority: 'High', area: 'Quality',
      assignee: 'agent', checklist: [],
    },
    {
      id: 'done-task', number: 4, title: 'Done', description: '',
      status: 'done', priority: 'High', area: 'Development',
      assignee: 'agent', checklist: [],
    },
  ],
  implementationTasks: [{ name: 'Setup', done: false }],
  screens: [{ id: 'home', name: 'Home', kind: 'home' }],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Hi.' },
  exportedAt: new Date('2026-12-25T00:00:00.000Z'),
}

function fixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), 'bikin-cli-'))
  writeFileSync(
    join(dir, 'bikinpakeai-handoff.v3.json'),
    JSON.stringify(buildHandoff(input), null, 2),
  )
  return dir
}

const fingerprint = (dir: string) =>
  readdirSync(dir)
    .sort()
    .map((name) => {
      const path = join(dir, name)
      const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
      return `${name}:${statSync(path).size}:${hash}`
    })
    .join('|')

test('parseCliArgs: commands, flags, usage errors', () => {
  expect(parseCliArgs([])).toEqual({ name: 'help' })
  expect(parseCliArgs(['status'])).toEqual({ name: 'status', path: '.', json: false })
  expect(parseCliArgs(['task', 'next', 'x.json', '--json', '--limit', '3'])).toEqual({
    name: 'next', path: 'x.json', json: true, limit: 3,
  })
  expect(parseCliArgs(['validate', 'a', 'b'])).toEqual({
    name: 'validate', paths: ['a', 'b'], json: false,
  })
  expect(() => parseCliArgs(['task'])).toThrow()
  expect(() => parseCliArgs(['status', '--limit', '2'])).toThrow()
  expect(() => parseCliArgs(['task', 'next', '--limit', '0'])).toThrow()
  expect(() => parseCliArgs(['validate'])).toThrow()
  expect(() => parseCliArgs(['bogus'])).toThrow()
})

test('nextTasks orders priority, then status, stable; done/skipped excluded', () => {
  const handoff = buildHandoff(input)
  const tasks = handoffTasks(handoff, null)
  expect(nextTasks(tasks, 10).map((t) => t.id)).toEqual([
    'high-progress',
    'high-backlog',
    'low-todo',
    'impl-01',
  ])
  expect(nextTasks(tasks, 1)[0].id).toBe('high-progress')
  const blocked: CliTask = {
    id: 'b', title: 'B', status: 'blocked', priority: 'High',
    area: null, acceptance: [], source: 'tasks',
  }
  expect(nextTasks([blocked, ...tasks], 10).map((t) => t.id)).toContain('b')
})

test('result status overrides handoff status for next', () => {
  const handoff = buildHandoff(input)
  const resultText = readFileSync(
    join(root, 'examples', 'bikinpakeai-result.v3.json'),
    'utf8',
  )
  const classified = classifyAndValidate(resultText)
  expect(classified.ok).toBe(true)
  if (!classified.ok || classified.kind !== 'result') throw new Error('fixture')
  const overridden = handoffTasks(handoff, {
    ...classified.value,
    tasks: [{ id: 'high-progress', status: 'done' }],
  })
  expect(nextTasks(overridden, 1)[0].id).toBe('high-backlog')
})

test('classifyAndValidate dispatches by kind and rejects junk', () => {
  for (const name of [
    'bikinpakeai-handoff.v3.json',
    'bikinpakeai-handoff.v1.json',
    'bikinpakeai-result.v3.json',
    'bikinpakeai-result.v1.json',
  ]) {
    const v = classifyAndValidate(readFileSync(join(root, 'examples', name), 'utf8'))
    expect(v.ok).toBe(true)
  }
  expect(classifyAndValidate('not json').ok).toBe(false)
  expect(classifyAndValidate('{"kind":"other"}').ok).toBe(false)
  expect(classifyAndValidate('[1,2]').ok).toBe(false)
  const tampered = JSON.parse(
    readFileSync(join(root, 'examples', 'bikinpakeai-handoff.v3.json'), 'utf8'),
  )
  tampered.tasks = 'nope'
  const v = classifyAndValidate(JSON.stringify(tampered))
  expect(v.ok).toBe(false)
  if (!v.ok) expect(v.errors.join(' ')).toContain('tasks')
})

test('summary evidence labels stay honest without a result', () => {
  const summary = summarizeHandoff(buildHandoff(input), null)
  expect(summary.evidence.result).toBe('absent')
  expect(summary.evidence.locallyVerified).toContain('not established')
  expect(summary.stages.map((s) => s.name)).toEqual([
    'Planning', 'Tasks', 'Design', 'Development', 'Testing', 'Deploy',
  ])
  expect(summary.tasks).toEqual({ total: 5, done: 1, skipped: 0, unfinished: 4, blocked: 0 })
})

test('CLI status/task next/validate on a directory, read-only', () => {
  const dir = fixtureDir()
  const before = fingerprint(dir)

  const status = run(['status', dir])
  expect(status.status).toBe(0)
  expect(status.stdout).toContain('Project: Klinik Gigi')
  expect(status.stdout).toContain('Locally verified: not established')

  const statusJson = run(['status', dir, '--json'])
  expect(statusJson.status).toBe(0)
  const parsed = JSON.parse(statusJson.stdout)
  expect(Object.keys(parsed)).toEqual(['project', 'source', 'stages', 'tasks', 'evidence'])
  expect(parsed.project).toBe('Klinik Gigi')

  const next = run(['task', 'next', dir])
  expect(next.status).toBe(0)
  expect(next.stdout).toContain('high-progress — High progress')

  const nextJson = run(['task', 'next', dir, '--json', '--limit', '2'])
  expect(nextJson.status).toBe(0)
  expect(JSON.parse(nextJson.stdout).next.map((t: { id: string }) => t.id)).toEqual([
    'high-progress',
    'high-backlog',
  ])

  const validate = run(['validate', dir])
  expect(validate.status).toBe(0)
  expect(validate.stdout).toContain('OK')
  expect(validate.stdout).toContain('(handoff)')

  expect(fingerprint(dir)).toBe(before)
})

test('CLI explicit files, invalid input, exit codes, symlink refusal', () => {
  const dir = fixtureDir()
  const handoffPath = join(dir, 'bikinpakeai-handoff.v3.json')
  expect(run(['validate', handoffPath]).status).toBe(0)
  expect(run(['status', handoffPath]).status).toBe(0)

  const bad = join(dir, 'bad.json')
  writeFileSync(bad, '{"kind":"bikinpakeai-result","schemaVersion":3}')
  const badRun = run(['validate', bad])
  expect(badRun.status).toBe(1)
  expect(badRun.stdout).toContain('INVALID')
  expect(run(['status', bad]).status).toBe(2)
  expect(run(['validate', join(dir, 'missing.json')]).status).toBe(1)
  expect(run(['status', join(dir, 'missing.json')]).status).toBe(2)
  expect(run(['bogus']).status).toBe(2)
  expect(run(['--help']).status).toBe(0)

  const link = join(dir, 'link.json')
  symlinkSync(handoffPath, link)
  const linkRun = run(['validate', link])
  expect(linkRun.status).toBe(1)
  expect(linkRun.stdout).toContain('symlink')
  expect(run(['status', link]).status).toBe(2)

  // A symlinked transport file in a directory is refused, never
  // silently treated as absent behind a legacy fallback.
  const dir2 = mkdtempSync(join(tmpdir(), 'bikin-cli-'))
  symlinkSync(handoffPath, join(dir2, 'bikinpakeai-handoff.v3.json'))
  copyFileSync(
    join(root, 'examples', 'bikinpakeai-handoff.v1.json'),
    join(dir2, 'bikinpakeai-handoff.v1.json'),
  )
  const refused = run(['status', dir2])
  expect(refused.status).toBe(2)
  expect(refused.stderr).toContain('symlink')
})

test('CLI directory with handoff + result overlays reported status', () => {
  const dir = fixtureDir()
  const handoff = JSON.parse(
    readFileSync(join(dir, 'bikinpakeai-handoff.v3.json'), 'utf8'),
  )
  const result = JSON.parse(
    readFileSync(join(root, 'examples', 'bikinpakeai-result.v3.json'), 'utf8'),
  )
  result.ctxId = handoff.ctxId
  result.project = { name: handoff.project.name }
  result.run = { ...result.run, ...handoff.run }
  delete result.run.projectId
  delete result.run.repositoryId
  delete result.run.createdAt
  result.status = 'partial' // blocked task below: completed would contradict
  result.tasks = [
    { id: 'high-progress', status: 'done' },
    { id: 'high-backlog', status: 'blocked', notes: 'waiting' },
    { id: 'impl-01', status: 'skipped' },
  ]
  writeFileSync(join(dir, 'bikinpakeai-result.v3.json'), JSON.stringify(result))
  const status = run(['status', dir, '--json'])
  expect(status.status).toBe(0)
  const parsed = JSON.parse(status.stdout)
  expect(parsed.evidence.result).toContain('Agent reported')
  expect(parsed.tasks).toEqual({ total: 5, done: 2, skipped: 1, unfinished: 2, blocked: 1 })
  expect(run(['status', dir]).stdout).toContain('2/5 done, 1 skipped, 2 unfinished, 1 blocked')
  expect(run(['status', join(dir, 'bikinpakeai-result.v3.json')]).stdout).toContain('1/3 done, 1 skipped, 1 unfinished, 1 blocked')
  const next = run(['task', 'next', dir, '--json', '--limit', '5'])
  expect(JSON.parse(next.stdout).next.map(({ id }: { id: string }) => id)).toEqual(['low-todo', 'high-backlog'])
  expect(run(['validate', dir]).status).toBe(0)
})

test('validatePair binds result to its handoff (Dot PR45 P2)', () => {
  const handoff = buildHandoff(input)
  const example = classifyAndValidate(
    readFileSync(join(root, 'examples', 'bikinpakeai-result.v3.json'), 'utf8'),
  )
  if (!example.ok || example.kind !== 'result') throw new Error('fixture')
  const bound = {
    ...example.value,
    tasks: [{ id: 'high-progress', status: 'done' as const }, { id: 'impl-01', status: 'done' as const }],
    ctxId: handoff.ctxId,
    project: { name: handoff.project.name },
    run: {
      runId: handoff.run.runId,
      specDigest: handoff.run.specDigest,
      handoffDigest: handoff.run.handoffDigest,
      baseCommit: handoff.run.baseCommit,
      headCommit: example.value.run.headCommit,
    },
  }
  expect(validatePair(handoff, bound)).toEqual([])
  // Stale result from a prior export: same task ids, different run.
  const stale = { ...bound, run: { ...bound.run, runId: 'run-00000000-0000-4000-8000-000000000099' } }
  expect(validatePair(handoff, stale).join(' ')).toContain('run.runId mismatch')
  // Foreign project result.
  const foreign = { ...bound, ctxId: 'ctx-00000000', project: { name: 'Other' } }
  const foreignErrors = validatePair(handoff, foreign).join(' ')
  expect(foreignErrors).toContain('ctxId mismatch')
  expect(foreignErrors).toContain('project mismatch')
  // Shipped examples parse but predate approved-intent binding.
  const h3 = classifyAndValidate(readFileSync(join(root, 'examples', 'bikinpakeai-handoff.v3.json'), 'utf8'))
  const r1 = classifyAndValidate(readFileSync(join(root, 'examples', 'bikinpakeai-result.v1.json'), 'utf8'))
  if (!h3.ok || h3.kind !== 'handoff' || !r1.ok || r1.kind !== 'result') throw new Error('fixture')
  expect(validatePair(h3.value, example.value).join(' ')).toContain('does not bind approved intent')
  expect(validatePair(h3.value, r1.value).join(' ')).toContain('schema version mismatch')
})

test('CLI refuses stale result overlay in directory and explicit pair', () => {
  const dir = fixtureDir()
  const before = fingerprint(dir)
  // Unbound example result: valid alone, wrong run for this handoff.
  copyFileSync(
    join(root, 'examples', 'bikinpakeai-result.v3.json'),
    join(dir, 'bikinpakeai-result.v3.json'),
  )
  const status = run(['status', dir])
  expect(status.status).toBe(2)
  expect(status.stderr).toContain('mismatch')
  expect(run(['task', 'next', dir]).status).toBe(2)
  const validate = run(['validate', dir])
  expect(validate.status).toBe(1)
  expect(validate.stdout).toContain('(pair)')
  const pair = run([
    'validate',
    join(dir, 'bikinpakeai-handoff.v3.json'),
    join(dir, 'bikinpakeai-result.v3.json'),
  ])
  expect(pair.status).toBe(1)
  expect(pair.stdout).toContain('(pair)')
  const historical = run([
    'validate',
    join(root, 'examples', 'bikinpakeai-handoff.v3.json'),
    join(root, 'examples', 'bikinpakeai-result.v3.json'),
  ])
  expect(historical.status).toBe(1)
  expect(historical.stdout).toContain('does not bind approved intent')
  expect(run(['status', join(root, 'examples')]).status).toBe(2)
  expect(fingerprint(dir)).not.toBe(before) // only our fixture copy added
})

test('validate directory pair row labels the actual legacy v1 filenames', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bikin-cli-'))
  for (const name of ['bikinpakeai-handoff.v1.json', 'bikinpakeai-result.v1.json'])
    copyFileSync(join(root, 'examples', name), join(dir, name))
  const validate = run(['validate', dir])
  expect(validate.status).toBe(1)
  expect(validate.stdout).toContain('does not bind approved intent')
  expect(validate.stdout).toContain(
    `${join(dir, 'bikinpakeai-handoff.v1.json')} + ${join(dir, 'bikinpakeai-result.v1.json')} (pair)`,
  )
  expect(validate.stdout).not.toContain('.v3.json')
})


test('CLI reads app v2 snapshot exports and legacy v1, refuses corrupt v2', () => {
  const board = [
    {
      id: 'board-1', number: 1, title: 'Board task', description: '',
      status: 'todo', priority: 'High', area: 'Development',
      assignee: 'agent', checklist: [{ id: 'c1', text: 'Works', done: false }],
    },
  ]
  const v1 = {
    app: 'bikinpakeai' as const,
    schemaVersion: 1 as const,
    exportedAt: '2026-12-26T00:00:00.000Z',
    project: { name: 'Klinik Gigi', template: 'clinic' as const },
    state: {
      [projectKey('task-board', 'Klinik Gigi')]: board,
      [projectKey('stage-v2', 'Klinik Gigi')]: 3,
      [projectKey('approved-v2', 'Klinik Gigi')]: [0, 1, 2],
    },
  }
  const record = recordFromV1(v1, '123e4567-e89b-42d3-a456-426614174000')
  const v2: ProjectSnapshotV2 = {
    app: 'bikinpakeai',
    schemaVersion: 2,
    exportedAt: '2026-12-26T00:00:00.000Z',
    exportKind: 'private-backup',
    project: {
      projectId: record.projectId,
      name: record.name,
      template: record.template,
    },
    state: record.state,
  }
  const text = serializeSnapshotV2(v2)
  const classified = classifyAndValidate(text)
  expect(classified.ok).toBe(true)
  if (!classified.ok || classified.kind !== 'snapshot') throw new Error('v2')
  expect(classified.value.version).toBe(2)
  expect(snapshotTasks(classified.value).map((t) => t.id)).toEqual(['board-1'])
  const summary = summarizeSnapshot(classified.value)
  expect(summary.source).toBe('project snapshot v2')
  expect(summary.tasks).toEqual({ total: 1, done: 0, skipped: 0, unfinished: 1, blocked: 0 })
  expect(summary.stages[3].state).toBe('current stage in snapshot')

  const dir = mkdtempSync(join(tmpdir(), 'bikin-cli-'))
  const path = join(dir, 'snapshot-v2.json')
  writeFileSync(path, text)
  expect(run(['validate', path]).status).toBe(0)
  const status = run(['status', path, '--json'])
  expect(status.status).toBe(0)
  expect(JSON.parse(status.stdout).source).toBe('project snapshot v2')
  expect(run(['task', 'next', path]).stdout).toContain('board-1 — Board task')

  const corrupt = JSON.parse(text)
  corrupt.state['task-board'] = 'nope'
  expect(classifyAndValidate(JSON.stringify(corrupt)).ok).toBe(false)
  const corruptPath = join(dir, 'corrupt.json')
  writeFileSync(corruptPath, JSON.stringify(corrupt))
  expect(run(['validate', corruptPath]).status).toBe(1)
})

import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  buildHandoff,
  parseResultJson,
  renderHandoffMarkdown,
  validateHandoff,
  validateResult,
  type HandoffInput,
} from '../src/handoff-contract'
import { createStoredSetter, getStoredSessionState } from '../src/model'

const input: HandoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic',
  agent: 'Pi',
  branch: 'main',
  stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'] },
  boardTasks: [
    {
      id: 'task-1',
      number: 1,
      title: 'Build booking flow',
      description: 'Service, schedule, details, confirm.',
      status: 'todo',
      priority: 'High',
      area: 'Development',
      assignee: 'agent',
      source: { id: 'flow:flow-1', label: 'Book an appointment' },
      checklist: [{ id: 'a', text: 'Booking form validates input', done: false }],
    },
  ],
  implementationTasks: [
    { name: 'Set up project and dependencies', done: true },
    { name: 'Build the public clinic screens', done: false },
  ],
  screens: [{ id: 'home', name: 'Landing / Home', kind: 'home' }],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' },
  exportedAt: new Date('2026-12-14T00:00:00.000Z'),
}

test('handoff generation is deterministic and ctxId tracks content', () => {
  const a = buildHandoff(input)
  const b = buildHandoff({ ...input, exportedAt: new Date('2027-01-01T00:00:00.000Z') })
  expect(a.ctxId).toMatch(/^ctx-[0-9a-f]{8}$/)
  expect(b.ctxId).toBe(a.ctxId) // export time does not change identity
  expect(buildHandoff({ ...input, agent: 'Codex' }).ctxId).toBe(a.ctxId)
  const changed = buildHandoff({
    ...input,
    boardTasks: [{ ...input.boardTasks[0], title: 'Different' }],
  })
  expect(changed.ctxId).not.toBe(a.ctxId)
  expect(a.tasks[0]).toMatchObject({
    id: 'task-1',
    status: 'todo',
    acceptance: ['Booking form validates input'],
    source: 'Book an appointment',
  })
  expect(a.implementation.map((t) => t.id)).toEqual(['impl-01', 'impl-02'])
  expect(a.result.filename).toBe('bikinpakeai-result.v1.json')
  expect(validateHandoff(a).ok).toBe(true)
})

test('handoff.md carries ctx, tasks, and result instructions', () => {
  const handoff = buildHandoff(input)
  const md = renderHandoffMarkdown(handoff)
  expect(md).toContain(handoff.ctxId)
  expect(md).toContain('`task-1` Build booking flow')
  expect(md).toContain('bikinpakeai-result.v1.json')
  expect(md).toContain('Pi, Claude Code, Codex, OpenCode')
})

test('shipped example fixtures validate and round-trip', () => {
  const handoff = JSON.parse(
    readFileSync(new URL('../examples/bikinpakeai-handoff.v1.json', import.meta.url), 'utf8'),
  )
  const result = JSON.parse(
    readFileSync(new URL('../examples/bikinpakeai-result.v1.json', import.meta.url), 'utf8'),
  )
  expect(validateHandoff(handoff).ok).toBe(true)
  const parsed = validateResult(result)
  expect(parsed.ok).toBe(true)
  if (parsed.ok) expect(parsed.value.ctxId).toBe(handoff.ctxId)
  const md = readFileSync(new URL('../examples/handoff.md', import.meta.url), 'utf8')
  expect(md).toContain(handoff.ctxId)
})

const validResult = () => ({
  kind: 'bikinpakeai-result',
  schemaVersion: 1,
  ctxId: 'ctx-09511932',
  project: { name: 'Klinik Gigi' },
  agent: { name: 'Pi' },
  status: 'completed',
  summary: 'Done.',
  tasks: [{ id: 'task-1', status: 'done' }],
  changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
  commit: { sha: 'abc1234' },
  verification: [{ command: 'bun test', status: 'passed' }],
  artifacts: [],
  notes: [],
})

test('result validator accepts a valid result and null commit', () => {
  expect(validateResult(validResult()).ok).toBe(true)
  expect(validateResult({ ...validResult(), commit: null }).ok).toBe(true)
  expect(parseResultJson(JSON.stringify(validResult())).ok).toBe(true)
  expect(parseResultJson(' '.repeat(2 * 1024 * 1024 + 1)).ok).toBe(false)
})

test('result validator rejects malformed input with field errors', () => {
  expect(parseResultJson('{nope').ok).toBe(false)
  const cases: [unknown, string][] = [
    [{ ...validResult(), kind: 'other' }, 'kind'],
    [{ ...validResult(), schemaVersion: 2 }, 'schemaVersion'],
    [{ ...validResult(), ctxId: '' }, 'ctxId'],
    [{ ...validResult(), status: 'great' }, 'status'],
    [{ ...validResult(), summary: '' }, 'summary'],
    [
      { ...validResult(), tasks: [{ id: 'a', status: 'done' }, { id: 'a', status: 'done' }] },
      'duplicated',
    ],
    [{ ...validResult(), tasks: [{ id: 'a', status: 'maybe' }] }, 'tasks[0].status'],
    [{ ...validResult(), changedFiles: [{ path: 'x', change: 'moved' }] }, 'change'],
    [{ ...validResult(), commit: { sha: 'not-a-sha!' } }, 'commit'],
    [
      { ...validResult(), verification: [{ command: 'bun test', status: 'ok' }] },
      'verification[0].status',
    ],
    [{ ...validResult(), notes: [42] }, 'notes'],
    [{ ...validResult(), artifacts: [{ name: 'x', path: 42 }] }, 'artifacts[0].path'],
    [null, 'root'],
  ]
  for (const [value, fragment] of cases) {
    const result = validateResult(value)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join(' ')).toContain(fragment)
  }
})

// Dot P3 carryover (PR #3 review): the useStored setter itself under a
// throwing setItem must still advance state + shared session store.
test('useStored setter advances state and session store when setItem throws', () => {
  const latest = { current: 'old' }
  const seen: string[] = []
  const setValue = createStoredSetter<string>(
    'p3-throwing-setitem',
    latest,
    (next) => seen.push(next),
    () => ({
      setItem() {
        throw new Error('QuotaExceededError')
      },
    }),
  )
  setValue('newest')
  expect(latest.current).toBe('newest')
  expect(seen).toEqual(['newest'])
  expect(getStoredSessionState()['p3-throwing-setitem']).toBe('newest')
  // Functional updates chain off the newest value, not stale storage.
  setValue((previous) => `${previous}!`)
  expect(latest.current).toBe('newest!')
  expect(getStoredSessionState()['p3-throwing-setitem']).toBe('newest!')
})

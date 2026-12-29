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
import { projectKey } from '../src/storage-keys'
import { createStoredSetter, getStoredSessionState } from '../src/model'
import { parseProjectSnapshot } from '../src/project-snapshot'
import type { BoardTask } from '../src/planning'

const input: HandoffInput = {
  project: 'Klinik Gigi',
  template: 'clinic',
  agent: 'Pi',
  branch: 'main',
  stack: ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS'],
  plan: { overview: 'Overview.', criteria: ['Book in under two minutes'], requirements: [], flows: [], scope: [] },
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
  expect(a.result.filename).toBe('bikinpakeai-result.v3.json')
  expect(validateHandoff(a).ok).toBe(true)
})

test('handoff.md carries ctx, tasks, and result instructions', () => {
  const handoff = buildHandoff(input)
  const md = renderHandoffMarkdown(handoff)
  expect(md).toContain(handoff.ctxId)
  expect(md).toContain('`task-1` Build booking flow')
  expect(md).toContain('bikinpakeai-result.v3.json')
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

test('shipped v3 example fixtures validate and round-trip the run binding', () => {
  const handoff = JSON.parse(
    readFileSync(new URL('../examples/bikinpakeai-handoff.v3.json', import.meta.url), 'utf8'),
  )
  const result = JSON.parse(
    readFileSync(new URL('../examples/bikinpakeai-result.v3.json', import.meta.url), 'utf8'),
  )
  expect(validateHandoff(handoff).ok).toBe(true)
  const parsed = validateResult(result)
  expect(parsed.ok).toBe(true)
  if (parsed.ok && parsed.value.schemaVersion === 3) {
    expect(parsed.value.ctxId).toBe(handoff.ctxId)
    expect(parsed.value.run.runId).toBe(handoff.run.runId)
    expect(parsed.value.run.specDigest).toBe(handoff.run.specDigest)
    expect(parsed.value.run.handoffDigest).toBe(handoff.run.handoffDigest)
    expect(parsed.value.run.baseCommit).toBe(handoff.run.baseCommit)
    expect(parsed.value.run.headCommit).toBe(result.commit.sha)
  }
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

// Dot P2 (PR #4): a snapshot board task id "impl-01" collides with the
// generated implementation id; the handoff must be rejected at export
// time, not produce a result file validateResult calls ambiguous.
test('snapshot board task id colliding with impl-* is rejected before export', () => {
  const name = 'Klinik Gigi'
  const state: Record<string, unknown> = {
    [`schema-version-${name}`]: 1,
    [`stage-v2-${name}`]: 3,
    [`approved-v2-${name}`]: [0, 1, 2],
    [`product-plan-${name}`]: {
      overview: 'Overview.', requirements: [], flows: [], scope: [],
      criteria: ['Book in under two minutes'],
    },
    [`task-board-${name}`]: [
      {
        id: 'impl-01', number: 1, title: 'Imported task', description: 'd',
        status: 'todo', priority: 'High', area: 'Development',
        assignee: 'agent', checklist: [],
      },
    ],
    [`task-plan-version-${name}`]: '',
    [`plan-stage-review-${name}`]: [],
    [`screens-${name}`]: [{ id: 'home', name: 'Landing / Home', kind: 'home' }],
    [`screen-${name}`]: 'home',
    [`design-${name}`]: { accent: '#7250d5', typography: 'Editorial', headline: 'Expert care.' },
    [`branches-${name}`]: ['main'],
    [`branch-${name}`]: 'main',
    [`branch-snapshots-${name}`]: {},
    [`notes-${name}`]: [],
    [`tasks-${name}`]: [false],
    [`tests-${name}`]: [],
    [`test-fix-${name}`]: false,
    [`environment-${name}`]: 'Production',
    [`releases-${name}`]: [],
    [`preflight-${name}`]: [false, false, false, false, false],
    [`published-${name}`]: false,
  }
  const snapshot = parseProjectSnapshot(JSON.stringify({
    app: 'bikinpakeai', schemaVersion: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    project: { name, template: 'clinic' },
    state,
  }))
  // Legacy-key snapshot input is normalized to canonical keys.
  const boardTasks = snapshot.state[projectKey('task-board', name)] as BoardTask[]
  const handoff = buildHandoff({ ...input, boardTasks })
  expect(handoff.tasks[0].id).toBe('impl-01')
  expect(handoff.implementation[0].id).toBe('impl-01')
  const validation = validateHandoff(handoff)
  expect(validation.ok).toBe(false)
  if (!validation.ok)
    expect(validation.errors.join(' ')).toContain('"impl-01" duplicates tasks[0]')
  // The ambiguity this prevents: reporting both ids in a result.
  const result = validateResult({
    ...validResult(),
    ctxId: handoff.ctxId,
    tasks: [
      { id: 'impl-01', status: 'done' },
      { id: 'impl-01', status: 'done' },
    ],
  })
  expect(result.ok).toBe(false)
  // Empty board task ids are rejected the same way.
  const empty = validateHandoff(
    buildHandoff({ ...input, boardTasks: [{ ...input.boardTasks[0], id: ' ' }] }),
  )
  expect(empty.ok).toBe(false)
  if (!empty.ok) expect(empty.errors.join(' ')).toContain('tasks[0].id')
})

// Dot P2 (PR #4): validateHandoff must reject anything renderHandoffMarkdown
// cannot render — every required HandoffV1 field, nested ones included.
test('handoff validator rejects fixture minus each required field', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../examples/bikinpakeai-handoff.v1.json', import.meta.url), 'utf8'),
  )
  const valid = validateHandoff(fixture)
  expect(valid.ok).toBe(true)
  if (valid.ok) expect(renderHandoffMarkdown(valid.value)).toContain(fixture.ctxId)

  const paths: string[][] = [
    ['kind'], ['schemaVersion'], ['ctxId'], ['exportedAt'],
    ['project'], ['project', 'id'], ['project', 'name'], ['project', 'template'],
    ['agent'], ['agent', 'preferred'], ['agent', 'supported'],
    ['repository'], ['repository', 'suggestedSlug'], ['repository', 'branch'],
    ['repository', 'stack'],
    ['plan'], ['plan', 'overview'], ['plan', 'acceptanceCriteria'],
    ['tasks'], ['implementation'], ['instructions'],
    ['design'], ['design', 'settings'], ['design', 'settings', 'accent'],
    ['design', 'settings', 'typography'], ['design', 'settings', 'headline'],
    ['design', 'screens'],
    ['result'], ['result', 'filename'], ['result', 'contract'],
  ]
  for (const path of paths) {
    const broken = structuredClone(fixture)
    let node = broken
    for (const key of path.slice(0, -1)) node = node[key]
    delete node[path[path.length - 1]]
    const result = validateHandoff(broken)
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.errors.join(' ')).toContain(path.join('.'))
  }
  // Item-level required fields too.
  for (const mutate of [
    (h: any) => delete h.tasks[0].acceptance,
    (h: any) => delete h.implementation[0].status,
    (h: any) => delete h.design.screens[0].kind,
    (h: any) => { h.design.screens[0].kind = 'nope' },
    (h: any) => { h.agent.supported = [42] },
    (h: any) => { h.repository.stack = { Frontend: 42 } },
  ]) {
    const broken = structuredClone(fixture)
    mutate(broken)
    expect(validateHandoff(broken).ok).toBe(false)
  }
})

test('confirmed execution binding rides in payload + digest, ctx unchanged', () => {
  const plain = buildHandoff(input)
  const bound = buildHandoff({ ...input, execution: { model: 'user-model', steps: ['Design'], confirmationFingerprint: 'exec-abc' } })
  expect(bound.ctxId).toBe(plain.ctxId)
  expect(bound.agent).toMatchObject({ model: 'user-model', steps: ['Design'], confirmationFingerprint: 'exec-abc' })
  expect(bound.run.handoffDigest).not.toBe(plain.run.handoffDigest)
  expect(validateHandoff(bound).ok).toBe(true)
  expect(renderHandoffMarkdown(bound)).toContain('Confirmed execution')
  const tampered = { ...bound, agent: { ...bound.agent, steps: ['Testing'] } }
  expect(validateHandoff(tampered).ok).toBe(false)
  const partial = { ...bound, agent: { preferred: 'Pi', supported: bound.agent.supported, model: 'm' } }
  expect(validateHandoff(partial).ok).toBe(false)
})

test('Design-only confirmed scope emits no implement/verify instructions', () => {
  const bound = buildHandoff({ ...input, runId: 'run-reserved', execution: { model: 'm', steps: ['Design'], confirmationFingerprint: 'exec-x' } })
  expect(bound.run.runId).toBe('run-reserved')
  const text = bound.instructions.join('\n')
  expect(text).toContain('only these steps — Design')
  expect(text).not.toContain('Implement the tasks')
  expect(text).not.toContain('Run the project verification')
})

test('Testing-only opening is step-scoped, Custom MCP supported', () => {
  const bound = buildHandoff({ ...input, agent: 'Custom MCP', execution: { model: 'm', steps: ['Testing'], confirmationFingerprint: 'exec-y' } })
  expect(bound.agent.supported).toContain('Custom MCP')
  expect(bound.instructions[0]).toContain('confirmed steps only: Testing')
  expect(bound.instructions.join('\n')).not.toContain('Implement the tasks')
  expect(renderHandoffMarkdown(bound)).not.toContain('You are implementing')
})

test('companion exports under one confirmation are identical payload', () => {
  const exec = { model: 'm', steps: ['Design', 'Development', 'Testing'], confirmationFingerprint: 'exec-z' }
  const a = buildHandoff({ ...input, runId: 'run-11111111-1111-4111-8111-111111111111', execution: exec })
  const b = buildHandoff({ ...input, runId: a.run.runId, execution: exec }) // reuse path reproduces stored createdAt
  expect(b.run.handoffDigest).toBe(a.run.handoffDigest)
})

test('completed result cannot coexist with blocked/in-progress tasks', () => {
  for (const status of ['blocked', 'in-progress']) {
    const v = validateResult({
      ...validResult(),
      tasks: [
        { id: 'task-1', status: 'done' },
        { id: 'board-1', status },
      ],
    })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.errors.join(' ')).toContain('contradicts')
  }
  // partial with blocked is honest and accepted; skipped is finished.
  expect(
    validateResult({
      ...validResult(),
      status: 'partial',
      tasks: [{ id: 'board-1', status: 'blocked' }],
    }).ok,
  ).toBe(true)
  expect(
    validateResult({
      ...validResult(),
      tasks: [{ id: 'task-1', status: 'skipped' }],
    }).ok,
  ).toBe(true)
})

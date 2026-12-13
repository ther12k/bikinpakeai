// Structured handoff contract v1 (M1 Task 3).
// Development export emits two files for an external coding agent
// (Pi, Claude Code, Codex, OpenCode):
//   - handoff.md                  human/agent-readable prompt
//   - bikinpakeai-handoff.v1.json machine contract (this module)
// The agent replies with bikinpakeai-result.v1.json, validated here and
// imported by Development/Testing in M1 Task 4. See docs/HANDOFF-CONTRACT.md.

import type { BoardTask, ProjectPlan } from './planning'
import type { DesignSettings, ProjectTemplate, Screen } from './model'

export const HANDOFF_KIND = 'bikinpakeai-handoff'
export const RESULT_KIND = 'bikinpakeai-result'
export const HANDOFF_SCHEMA_VERSION = 1
export const HANDOFF_FILENAME = 'bikinpakeai-handoff.v1.json'
export const RESULT_FILENAME = 'bikinpakeai-result.v1.json'
export const HANDOFF_MARKDOWN_FILENAME = 'handoff.md'

export type HandoffTask = {
  id: string
  title: string
  description: string
  status: string
  priority?: string
  area?: string
  assignee?: string
  acceptance: string[]
  source?: string
}

export type HandoffV1 = {
  kind: typeof HANDOFF_KIND
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION
  ctxId: string
  exportedAt: string
  project: { id: string; name: string; template: ProjectTemplate }
  agent: { preferred: string; supported: string[] }
  repository: { suggestedSlug: string; branch: string; stack: Record<string, string> }
  plan: { overview: string; acceptanceCriteria: string[] }
  tasks: HandoffTask[]
  implementation: HandoffTask[]
  design: {
    settings: DesignSettings
    screens: { id: string; name: string; kind: string }[]
  }
  instructions: string[]
  result: { filename: string; contract: string }
}

export type ResultTaskStatus = 'done' | 'in-progress' | 'blocked' | 'skipped'
export type ResultV1 = {
  kind: typeof RESULT_KIND
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION
  ctxId: string
  project: { name: string }
  agent: { name: string }
  status: 'completed' | 'partial' | 'failed'
  summary: string
  tasks: { id: string; status: ResultTaskStatus; notes?: string }[]
  changedFiles: { path: string; change: 'added' | 'modified' | 'deleted' }[]
  commit: { sha: string; branch?: string } | null
  verification: {
    command: string
    status: 'passed' | 'failed' | 'skipped'
    output?: string
  }[]
  artifacts: { name: string; path?: string; description?: string }[]
  notes: string[]
}

export type Validation<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] }

export const SUPPORTED_AGENTS = ['Pi', 'Claude Code', 'Codex', 'OpenCode']

export const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'

// FNV-1a 32-bit: stable across runs/platforms, no async crypto needed.
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export type HandoffInput = {
  project: string
  template: ProjectTemplate
  agent: string
  branch: string
  stack: string[]
  plan: Pick<ProjectPlan, 'overview' | 'criteria'>
  boardTasks: BoardTask[]
  implementationTasks: { name: string; done: boolean }[]
  screens: Screen[]
  settings: DesignSettings
  exportedAt?: Date
}

const STACK_LABELS = ['Frontend', 'Services', 'Database', 'Styling']

export function buildHandoff(input: HandoffInput): HandoffV1 {
  const tasks: HandoffTask[] = input.boardTasks.map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    area: t.area,
    assignee: t.assignee,
    acceptance: t.checklist.map((c) => c.text),
    ...(t.source ? { source: t.source.label } : {}),
  }))
  const implementation: HandoffTask[] = input.implementationTasks.map((t, i) => ({
    id: `impl-${String(i + 1).padStart(2, '0')}`,
    title: t.name,
    description: '',
    status: t.done ? 'done' : 'todo',
    acceptance: [],
  }))
  const body = {
    project: { id: slugify(input.project), name: input.project, template: input.template },
    agent: { preferred: input.agent, supported: [...SUPPORTED_AGENTS] },
    repository: {
      suggestedSlug: `studio/${slugify(input.project)}`,
      branch: input.branch,
      stack: Object.fromEntries(
        input.stack.map((value, i) => [STACK_LABELS[i] ?? `Layer ${i + 1}`, value]),
      ),
    },
    plan: {
      overview: input.plan.overview,
      acceptanceCriteria: [...input.plan.criteria],
    },
    tasks,
    implementation,
    design: {
      // Explicit field order: hash must not depend on JSON.parse key order.
      settings: {
        accent: input.settings.accent,
        typography: input.settings.typography,
        headline: input.settings.headline,
      },
      screens: input.screens.map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
    },
  }
  // ctxId is a content hash of the spec: identical project state exports
  // the same id, so a result file can be matched to the exact handoff it
  // answers. Agent preference is excluded — switching Pi/Claude Code does
  // not change the spec.
  const { agent: _agent, ...specBody } = body
  // Volatile progress (board status, impl done) is NOT spec: importing a
  // result flips those, and re-import must stay idempotent. Everything
  // else — plan, task content/ids, design, stack, branch — binds the ctx,
  // so a result for plan A cannot pass a changed plan B with the same ids.
  const spec = {
    ...specBody,
    tasks: specBody.tasks.map(({ status: _s, ...t }) => t),
    implementation: specBody.implementation.map(({ status: _s, ...t }) => t),
  }
  const ctxId = `ctx-${fnv1a(JSON.stringify(spec))}`
  return {
    kind: HANDOFF_KIND,
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    ctxId,
    exportedAt: (input.exportedAt ?? new Date()).toISOString(),
    ...body,
    instructions: [
      `You are implementing "${input.project}" from a bikinpakeai handoff (${ctxId}).`,
      `Read ${HANDOFF_FILENAME} for the machine-readable task list; task ids are stable — report results against them.`,
      'Implement the tasks in order, keeping changes scoped to the approved plan and design screens.',
      'Run the project verification (typecheck, tests, build) and record every command with its real result.',
      `Write ${RESULT_FILENAME} in the repository root with kind "${RESULT_KIND}", schemaVersion ${HANDOFF_SCHEMA_VERSION}, and ctxId "${ctxId}".`,
      'In the result file, list each task id with status done/in-progress/blocked/skipped, every changed file, the commit sha (or null if uncommitted), verification commands with passed/failed/skipped, artifacts, and notes.',
      'Never claim a task or check passed without having run it; report partial/failed honestly.',
    ],
    result: {
      filename: RESULT_FILENAME,
      contract: 'docs/HANDOFF-CONTRACT.md (bikinpakeai-result v1)',
    },
  }
}

export function renderHandoffMarkdown(h: HandoffV1): string {
  const taskLines = (list: HandoffTask[]) =>
    list.length
      ? list
          .map(
            (t) =>
              `- [${t.status === 'done' ? 'x' : ' '}] \`${t.id}\` ${t.title}` +
              (t.description ? `\n  ${t.description}` : '') +
              (t.acceptance.length
                ? `\n  Acceptance: ${t.acceptance.join('; ')}`
                : ''),
          )
          .join('\n')
      : '- (none)'
  return [
    `# Handoff: ${h.project.name} (${h.ctxId})`,
    '',
    `Exported ${h.exportedAt} from bikinpakeai. Preferred agent: ${h.agent.preferred} (supported: ${h.agent.supported.join(', ')}).`,
    '',
    '## Repository',
    `- Suggested slug: \`${h.repository.suggestedSlug}\`, branch \`${h.repository.branch}\``,
    ...Object.entries(h.repository.stack).map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## Plan',
    h.plan.overview || '(no overview written)',
    '',
    'Acceptance criteria:',
    ...(h.plan.acceptanceCriteria.length
      ? h.plan.acceptanceCriteria.map((c) => `- ${c}`)
      : ['- (none)']),
    '',
    '## Tasks',
    taskLines(h.tasks),
    '',
    '## Implementation checklist',
    taskLines(h.implementation),
    '',
    '## Design',
    `- Accent ${h.design.settings.accent}, typography ${h.design.settings.typography}, headline "${h.design.settings.headline}"`,
    ...h.design.screens.map((s) => `- Screen \`${s.id}\`: ${s.name} (${s.kind})`),
    '',
    '## Instructions',
    ...h.instructions.map((line, i) => `${i + 1}. ${line}`),
    '',
    `Machine contract: \`${HANDOFF_FILENAME}\`. Reply with \`${RESULT_FILENAME}\` (see docs/HANDOFF-CONTRACT.md).`,
    '',
  ].join('\n')
}

// --- Validation (result files are untrusted input) ---

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0

function checkEnvelope(
  value: unknown,
  kind: string,
  errors: string[],
): Record<string, unknown> | null {
  if (!isRecord(value)) {
    errors.push('root must be a JSON object')
    return null
  }
  if (value.kind !== kind)
    errors.push(`kind must be "${kind}", got ${JSON.stringify(value.kind)}`)
  if (value.schemaVersion !== HANDOFF_SCHEMA_VERSION)
    errors.push(
      `schemaVersion must be ${HANDOFF_SCHEMA_VERSION}, got ${JSON.stringify(value.schemaVersion)}`,
    )
  if (!isNonEmptyString(value.ctxId)) errors.push('ctxId must be a non-empty string')
  return value
}

export function validateResult(value: unknown): Validation<ResultV1> {
  const errors: string[] = []
  const root = checkEnvelope(value, RESULT_KIND, errors)
  if (!root) return { ok: false, errors }
  if (!isRecord(root.project) || !isNonEmptyString(root.project.name))
    errors.push('project.name must be a non-empty string')
  if (!isRecord(root.agent) || !isNonEmptyString(root.agent.name))
    errors.push('agent.name must be a non-empty string')
  if (!['completed', 'partial', 'failed'].includes(root.status as string))
    errors.push('status must be completed, partial, or failed')
  if (!isNonEmptyString(root.summary)) errors.push('summary must be a non-empty string')

  const taskIds = new Set<string>()
  if (!Array.isArray(root.tasks)) errors.push('tasks must be an array')
  else
    root.tasks.forEach((t, i) => {
      if (!isRecord(t) || !isNonEmptyString(t.id)) {
        errors.push(`tasks[${i}].id must be a non-empty string`)
        return
      }
      if (taskIds.has(t.id)) errors.push(`tasks[${i}].id "${t.id}" is duplicated`)
      taskIds.add(t.id)
      if (!['done', 'in-progress', 'blocked', 'skipped'].includes(t.status as string))
        errors.push(`tasks[${i}].status must be done, in-progress, blocked, or skipped`)
      if (t.notes !== undefined && typeof t.notes !== 'string')
        errors.push(`tasks[${i}].notes must be a string`)
    })

  if (!Array.isArray(root.changedFiles)) errors.push('changedFiles must be an array')
  else
    root.changedFiles.forEach((f, i) => {
      if (!isRecord(f) || !isNonEmptyString(f.path))
        errors.push(`changedFiles[${i}].path must be a non-empty string`)
      else if (!['added', 'modified', 'deleted'].includes(f.change as string))
        errors.push(`changedFiles[${i}].change must be added, modified, or deleted`)
    })

  if (root.commit !== null) {
    if (!isRecord(root.commit) || typeof root.commit.sha !== 'string' ||
        !/^[0-9a-f]{7,40}$/i.test(root.commit.sha))
      errors.push('commit must be null or { sha: 7-40 hex chars, branch? }')
    else if (root.commit.branch !== undefined && typeof root.commit.branch !== 'string')
      errors.push('commit.branch must be a string')
  }

  if (!Array.isArray(root.verification)) errors.push('verification must be an array')
  else
    root.verification.forEach((v, i) => {
      if (!isRecord(v) || !isNonEmptyString(v.command))
        errors.push(`verification[${i}].command must be a non-empty string`)
      else if (!['passed', 'failed', 'skipped'].includes(v.status as string))
        errors.push(`verification[${i}].status must be passed, failed, or skipped`)
      if (isRecord(v) && v.output !== undefined && typeof v.output !== 'string')
        errors.push(`verification[${i}].output must be a string`)
    })

  if (!Array.isArray(root.artifacts)) errors.push('artifacts must be an array')
  else
    root.artifacts.forEach((a, i) => {
      if (!isRecord(a) || !isNonEmptyString(a.name))
        errors.push(`artifacts[${i}].name must be a non-empty string`)
      else {
        if (a.path !== undefined && typeof a.path !== 'string')
          errors.push(`artifacts[${i}].path must be a string`)
        if (a.description !== undefined && typeof a.description !== 'string')
          errors.push(`artifacts[${i}].description must be a string`)
      }
    })

  if (!Array.isArray(root.notes) || root.notes.some((n) => typeof n !== 'string'))
    errors.push('notes must be an array of strings')

  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: root as unknown as ResultV1 }
}

export const MAX_RESULT_BYTES = 2 * 1024 * 1024

export function parseResultJson(text: string): Validation<ResultV1> {
  if (new TextEncoder().encode(text).length > MAX_RESULT_BYTES)
    return {
      ok: false,
      errors: [`result file exceeds ${MAX_RESULT_BYTES} bytes; trim verification output`],
    }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`not valid JSON: ${(error as Error).message}`] }
  }
  return validateResult(parsed)
}

// Strict ISO 8601 date-time (Dot P3): Date.parse alone accepts
// "Dec 14 2026" etc., which must not pass as an exportedAt stamp.
export const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v) &&
  !Number.isNaN(Date.parse(v))

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((item) => typeof item === 'string')

const SCREEN_KINDS = [
  'home', 'booking', 'success', 'login', 'patient', 'admin', 'detail', 'treatment',
]

// A handoff that validates must be renderable (renderHandoffMarkdown) and
// answerable: task ids across tasks + implementation form ONE namespace in
// the result file, so empty/duplicate ids there are ambiguous (Dot P2).
export function validateHandoff(value: unknown): Validation<HandoffV1> {
  const errors: string[] = []
  const root = checkEnvelope(value, HANDOFF_KIND, errors)
  if (!root) return { ok: false, errors }
  if (!isIsoDateTime(root.exportedAt))
    errors.push('exportedAt must be an ISO date string')

  if (!isRecord(root.project)) errors.push('project must be an object')
  else {
    if (!isNonEmptyString(root.project.id))
      errors.push('project.id must be a non-empty string')
    if (!isNonEmptyString(root.project.name))
      errors.push('project.name must be a non-empty string')
    if (!['blank', 'clinic'].includes(root.project.template as string))
      errors.push('project.template must be blank or clinic')
  }

  if (!isRecord(root.agent)) errors.push('agent must be an object')
  else {
    if (!isNonEmptyString(root.agent.preferred))
      errors.push('agent.preferred must be a non-empty string')
    if (!isStringArray(root.agent.supported) ||
        root.agent.supported.some((a) => !isNonEmptyString(a)))
      errors.push('agent.supported must be an array of non-empty strings')
  }

  if (!isRecord(root.repository)) errors.push('repository must be an object')
  else {
    if (!isNonEmptyString(root.repository.suggestedSlug))
      errors.push('repository.suggestedSlug must be a non-empty string')
    if (!isNonEmptyString(root.repository.branch))
      errors.push('repository.branch must be a non-empty string')
    if (!isRecord(root.repository.stack) ||
        Object.values(root.repository.stack).some((v) => typeof v !== 'string'))
      errors.push('repository.stack must be an object of strings')
  }

  if (!isRecord(root.plan)) errors.push('plan must be an object')
  else {
    if (typeof root.plan.overview !== 'string')
      errors.push('plan.overview must be a string')
    if (!isStringArray(root.plan.acceptanceCriteria))
      errors.push('plan.acceptanceCriteria must be an array of strings')
  }

  const taskIds = new Map<string, string>()
  for (const field of ['tasks', 'implementation'] as const) {
    if (!Array.isArray(root[field])) {
      errors.push(`${field} must be an array`)
      continue
    }
    root[field].forEach((t, i) => {
      const at = `${field}[${i}]`
      if (!isRecord(t)) {
        errors.push(`${at} must be an object`)
        return
      }
      if (!isNonEmptyString(t.id)) errors.push(`${at}.id must be a non-empty string`)
      else if (taskIds.has(t.id))
        errors.push(
          `${at}.id "${t.id}" duplicates ${taskIds.get(t.id)}; task ids must be unique across tasks and implementation`,
        )
      else taskIds.set(t.id, at)
      if (!isNonEmptyString(t.title))
        errors.push(`${at}.title must be a non-empty string`)
      if (typeof t.description !== 'string')
        errors.push(`${at}.description must be a string`)
      if (!isNonEmptyString(t.status))
        errors.push(`${at}.status must be a non-empty string`)
      if (!isStringArray(t.acceptance))
        errors.push(`${at}.acceptance must be an array of strings`)
      for (const opt of ['priority', 'area', 'assignee', 'source'] as const)
        if (t[opt] !== undefined && typeof t[opt] !== 'string')
          errors.push(`${at}.${opt} must be a string`)
    })
  }

  if (!isRecord(root.design)) errors.push('design must be an object')
  else {
    if (!isRecord(root.design.settings))
      errors.push('design.settings must be an object')
    else {
      if (!isNonEmptyString(root.design.settings.accent))
        errors.push('design.settings.accent must be a non-empty string')
      if (!['Editorial', 'Modern'].includes(root.design.settings.typography as string))
        errors.push('design.settings.typography must be Editorial or Modern')
      if (typeof root.design.settings.headline !== 'string')
        errors.push('design.settings.headline must be a string')
    }
    if (!Array.isArray(root.design.screens))
      errors.push('design.screens must be an array')
    else
      root.design.screens.forEach((s, i) => {
        if (!isRecord(s) || !isNonEmptyString(s.id) || !isNonEmptyString(s.name))
          errors.push(`design.screens[${i}] must have non-empty id and name`)
        else if (!SCREEN_KINDS.includes(s.kind as string))
          errors.push(`design.screens[${i}].kind must be a known screen kind`)
      })
  }

  if (!isStringArray(root.instructions) ||
      root.instructions.some((line) => !isNonEmptyString(line)))
    errors.push('instructions must be an array of non-empty strings')

  if (!isRecord(root.result)) errors.push('result must be an object')
  else {
    if (root.result.filename !== RESULT_FILENAME)
      errors.push(`result.filename must be "${RESULT_FILENAME}"`)
    if (!isNonEmptyString(root.result.contract))
      errors.push('result.contract must be a non-empty string')
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: root as unknown as HandoffV1 }
}

// Structured handoff contract v3 (M3 PR #16) with legacy v1 read support.
// Development export emits two files for an external coding agent
// (Pi, Claude Code, Codex, OpenCode):
//   - handoff.md                  human/agent-readable prompt
//   - bikinpakeai-handoff.v3.json machine contract (this module)
// The agent replies with bikinpakeai-result.v3.json echoing the run
// binding (runId + spec/handoff digests + base/head commits), validated
// here and imported by Development/Testing. v1 handoff/result files
// and pre-intent v3 files remain readable as history — never upgraded.
// There is no contract v2 (2 is the project snapshot schema).
// See docs/HANDOFF-CONTRACT.md and src/run-contract.ts.

import { approvedPlanIntent, type BoardTask, type ProjectPlan } from './planning'
import type { DesignSettings, ProjectTemplate, Screen } from './model'
import { isStarterScreenRef } from './design-starters'
import {
  digestOf,
  generateRunId,
  isCommitSha,
  isDigest,
  isNullableCommit,
  isRunId,
  sameNullableCommit,
  type ExportedRunRecord,
  type HandoffRunBinding,
  type ResultRunBinding,
} from './run-contract'

export type {
  ExportedRunRecord,
  HandoffRunBinding,
  ResultRunBinding,
  RunProvenance,
} from './run-contract'
export {
  activeExportedRun,
  exportedRunRecordOf,
  runProvenanceOf,
} from './run-contract'

export const HANDOFF_KIND = 'bikinpakeai-handoff'
export const RESULT_KIND = 'bikinpakeai-result'
/** Current contract version emitted by buildHandoff. */
export const HANDOFF_SCHEMA_VERSION = 3
export const RESULT_SCHEMA_VERSION = 3
export const HANDOFF_SCHEMA_VERSION_V3 = 3
export const RESULT_SCHEMA_VERSION_V3 = 3
/** Legacy contract version, still accepted on read/import. */
export const HANDOFF_SCHEMA_VERSION_V1 = 1
export const RESULT_SCHEMA_VERSION_V1 = 1
export const HANDOFF_FILENAME = 'bikinpakeai-handoff.v3.json'
export const RESULT_FILENAME = 'bikinpakeai-result.v3.json'
export const HANDOFF_FILENAME_V3 = HANDOFF_FILENAME
export const RESULT_FILENAME_V3 = RESULT_FILENAME
export const HANDOFF_FILENAME_V1 = 'bikinpakeai-handoff.v1.json'
export const RESULT_FILENAME_V1 = 'bikinpakeai-result.v1.json'
export const HANDOFF_MARKDOWN_FILENAME = 'handoff.md'
/** Transport filenames, preferred (v3) first, legacy v1 second. */
export const RESULT_FILENAMES = [RESULT_FILENAME_V3, RESULT_FILENAME_V1] as const
export const HANDOFF_FILENAMES = [HANDOFF_FILENAME_V3, HANDOFF_FILENAME_V1] as const
/**
 * Shared v3-first transport selection (bridge + MCP, Dot M4 P2):
 * a present-or-refused v3 always wins — never fall back to a legacy
 * v1 hiding behind a bad v3; v1 is selected only when v3 is absent.
 * Returns the chosen candidate, or the v3 candidate when neither
 * exists (reported absent under the preferred name).
 */
export function pickTransportFile<T extends { exists?: boolean; refused?: boolean }>(
  candidates: readonly [T, T],
): T {
  const [v3, v1] = candidates
  if (v3.exists || v3.refused) return v3
  if (v1.exists || v1.refused) return v1
  return v3
}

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

type HandoffBody = {
  ctxId: string
  exportedAt: string
  project: { id: string; name: string; template: ProjectTemplate }
  agent: { preferred: string; supported: string[]; model?: string; steps?: string[]; confirmationFingerprint?: string }
  repository: { suggestedSlug: string; branch: string; stack: Record<string, string> }
  plan: {
    overview: string
    acceptanceCriteria: string[]
    approvedIntent?: ReturnType<typeof approvedPlanIntent>
  }
  tasks: HandoffTask[]
  implementation: HandoffTask[]
  design: {
    settings: DesignSettings
    screens: { id: string; name: string; kind: string; starter?: string; variant?: string }[]
  }
  instructions: string[]
  result: { filename: string; contract: string }
}

export type HandoffV1 = {
  kind: typeof HANDOFF_KIND
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION_V1
} & HandoffBody

export type HandoffV3 = {
  kind: typeof HANDOFF_KIND
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION_V3
  run: HandoffRunBinding
} & HandoffBody

export type Handoff = HandoffV1 | HandoffV3

export type ResultTaskStatus = 'done' | 'in-progress' | 'blocked' | 'skipped'
type ResultBody = {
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

export type ResultV1 = {
  kind: typeof RESULT_KIND
  schemaVersion: typeof RESULT_SCHEMA_VERSION_V1
} & ResultBody

export type ResultV3 = {
  kind: typeof RESULT_KIND
  schemaVersion: typeof RESULT_SCHEMA_VERSION_V3
  run: ResultRunBinding
} & ResultBody

export type Result = ResultV1 | ResultV3

export type Validation<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] }

export const SUPPORTED_AGENTS = ['Pi', 'Claude Code', 'Codex', 'OpenCode', 'ZCode', 'Luna', 'Custom MCP']

export const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'

// FNV-1a 32-bit: stable across runs/platforms, no async crypto needed.
// v3 also binds the spec with a SHA-256 digest.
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
  plan: ProjectPlan
  boardTasks: BoardTask[]
  implementationTasks: { name: string; done: boolean }[]
  screens: Screen[]
  settings: DesignSettings
  exportedAt?: Date
  /** Injectable for tests/fixtures; default: a fresh unique runId. */
  runId?: string
  /** Bridge-observed repository identity when known, else null. */
  repositoryId?: string | null
  /** Bridge-observed HEAD the run starts from when known, else null
   * (unknown or brand-new repository — stated explicitly, not omitted). */
  baseCommit?: string | null
  /** Confirmed Design->Test execution binding (PR A gate): exact
   * harness model, confirmed steps, confirmation fingerprint.
   * Carried in the payload + handoffDigest, excluded from spec ctx. */
  execution?: { model: string; steps: string[]; confirmationFingerprint: string }
}

/** The spec object both ctxId (FNV) and run.specDigest (SHA-256) bind:
 * project/repository/plan/tasks/implementation/design, with volatile
 * progress (task status) stripped. Agent preference is excluded. */
function specFromBody(body: {
  project: HandoffBody['project']
  repository: HandoffBody['repository']
  plan: HandoffBody['plan']
  tasks: HandoffTask[]
  implementation: HandoffTask[]
  design: HandoffBody['design']
}) {
  return {
    project: body.project,
    repository: body.repository,
    plan: body.plan,
    tasks: body.tasks.map(({ status: _s, ...t }) => t),
    implementation: body.implementation.map(({ status: _s, ...t }) => t),
    design: body.design,
  }
}

/** Recompute the specDigest a v3 handoff must carry, from its fields. */
export function handoffSpecDigest(handoff: HandoffV3): string {
  return digestOf(specFromBody(handoff))
}

/** Recompute the handoffDigest: canonical handoff content excluding
 * `exportedAt` (re-export time) and `run.handoffDigest` itself. */
export function handoffContentDigest(handoff: HandoffV3): string {
  const { exportedAt: _exportedAt, run, ...rest } = handoff
  const { handoffDigest: _handoffDigest, ...runRest } = run
  return digestOf({ ...rest, run: runRest })
}

const STACK_LABELS = ['Frontend', 'Services', 'Database', 'Styling']

export const implTaskId = (index: number) =>
  `impl-${String(index + 1).padStart(2, '0')}`

/** Spec-only input: everything ctxId/specDigest bind, nothing volatile
 * (export time, runId, observed repository/base). */
export type SpecIdentityInput = Omit<
  HandoffInput,
  'exportedAt' | 'runId' | 'repositoryId' | 'baseCommit'
>

/** The handoff body fields the spec is derived from. Shared by
 * specIdentityOf (render/import checks) and buildHandoff (export) so
 * both hash byte-identical spec content. */
function handoffBody(input: SpecIdentityInput) {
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
    id: implTaskId(i),
    title: t.name,
    description: '',
    status: t.done ? 'done' : 'todo',
    acceptance: [],
  }))
  const body = {
    project: { id: slugify(input.project), name: input.project, template: input.template },
    agent: { preferred: input.agent, supported: [...SUPPORTED_AGENTS], ...(input.execution ? { model: input.execution.model, steps: [...input.execution.steps], confirmationFingerprint: input.execution.confirmationFingerprint } : {}) },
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
      approvedIntent: approvedPlanIntent(input.plan),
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
      // Provenance controls the screen renderer independently of its ID/kind.
      // Omit it for non-starter screens to preserve existing handoff identity.
      screens: input.screens.map(({ id, name, kind, starter, variant }) => ({
        id, name, kind,
        ...(starter === undefined && variant === undefined ? {} : { starter, variant }),
      })),
    },
  }
  return body
}

/**
 * Deterministic identity of the current spec: ctxId + specDigest only.
 * Render/import paths use this instead of building a full handoff —
 * no runId is minted and no handoff digest is computed just to throw
 * them away (Dot PR #16 P3). Only an actual export builds a handoff.
 *
 * ctxId is a content hash of the spec: identical project state exports
 * the same id, so a result file can be matched to the exact handoff it
 * answers. Agent preference is excluded — switching Pi/Claude Code does
 * not change the spec. Volatile progress (board status, impl done) is
 * NOT spec: importing a result flips those, and re-import must stay
 * idempotent. Everything else — plan, task content/ids, design, stack,
 * branch — binds the ctx, so a result for plan A cannot pass a changed
 * plan B with the same ids. specDigest binds the same spec object with
 * SHA-256; runId is unique per export even for an unchanged spec.
 */
export function specIdentityOf(input: SpecIdentityInput): {
  ctxId: string
  specDigest: string
} {
  const spec = specFromBody(handoffBody(input))
  return {
    ctxId: `ctx-${fnv1a(JSON.stringify(spec))}`,
    specDigest: digestOf(spec),
  }
}

export function buildHandoff(input: HandoffInput): HandoffV3 {
  const body = handoffBody(input)
  const spec = specFromBody(body)
  const ctxId = `ctx-${fnv1a(JSON.stringify(spec))}`
  const specDigest = digestOf(spec)
  const exportedAt = (input.exportedAt ?? new Date()).toISOString()
  const runId = input.runId ?? generateRunId()
  const baseCommit = input.baseCommit ?? null
  const instructions = [
    `You are working on "${input.project}" from a bikinpakeai handoff (${ctxId}, run ${runId})${input.execution ? ` — confirmed steps only: ${input.execution.steps.join(', ')}` : ''}.`,
    `If ${HANDOFF_FILENAME} is present, use it ONLY when its run.runId is exactly "${runId}" and its run.handoffDigest matches this handoff; otherwise ignore it as a stale companion file — this prompt/markdown is self-contained for task ids and scope.`,
    ...(input.execution ? [`Confirmed execution scope: only these steps — ${input.execution.steps.join(', ')} — with harness ${input.agent} / model ${input.execution.model} (confirmation ${input.execution.confirmationFingerprint}). Do not run steps outside this scope.`] : []),
    'Use the approved requirements, flows, and scope as product intent. The task board is editable and may retain older wording; it does not override the approved plan.',
    ...(!input.execution || input.execution.steps.includes('Design') ? ['Review/produce the design screens within the approved plan; do not change product scope.'] : []),
    ...(!input.execution || input.execution.steps.includes('Development') ? ['Implement the tasks in order, keeping changes scoped to the approved plan and design screens.'] : []),
    ...(!input.execution || input.execution.steps.includes('Testing') ? ['Run each required check separately — build, typecheck, unit tests, and UI/browser tests — and record every command with its real result in verification. One command establishes only its own check; report a check you did not run as skipped, never as passed.'] : []),
    `Write ${RESULT_FILENAME} in the repository root with kind "${RESULT_KIND}", schemaVersion ${RESULT_SCHEMA_VERSION_V3}, and ctxId "${ctxId}".`,
    `Echo the run binding exactly: run.runId "${runId}", run.specDigest "${specDigest}", run.handoffDigest exactly as shown in this handoff's own Run binding / run metadata (never from a companion file), and run.baseCommit ${baseCommit === null ? 'null' : `"${baseCommit}"`}. Set run.headCommit to the commit sha you produced, or null if the work is uncommitted (headCommit must equal commit.sha when both are present; headCommit is null exactly when commit is null).`,
    'In the result file, list each task id with status done/in-progress/blocked/skipped, every changed file, the commit sha (or null if uncommitted), verification commands with passed/failed/skipped, artifacts, and notes.',
    'Never claim a task or check passed without having run it; report partial/failed honestly.',
  ]
  const draft = {
    kind: HANDOFF_KIND as typeof HANDOFF_KIND,
    schemaVersion: HANDOFF_SCHEMA_VERSION_V3 as typeof HANDOFF_SCHEMA_VERSION_V3,
    ctxId,
    run: {
      runId,
      projectId: body.project.id,
      repositoryId: input.repositoryId ?? null,
      specDigest,
      baseCommit,
      createdAt: exportedAt,
    },
    ...body,
    instructions,
    result: {
      filename: RESULT_FILENAME,
      contract: 'docs/HANDOFF-CONTRACT.md (bikinpakeai-result v3)',
    },
  }
  return {
    ...draft,
    exportedAt,
    run: {
      runId: draft.run.runId,
      projectId: draft.run.projectId,
      repositoryId: draft.run.repositoryId,
      specDigest,
      handoffDigest: digestOf(draft),
      baseCommit,
      createdAt: exportedAt,
    },
  }
}

/**
 * Build the handoff for an export action (copy prompt / download
 * handoff.md / download handoff.json), reusing the stored run while
 * it is still outstanding and its binding is unchanged (Gemini PR #16
 * P3): companion exports of the same spec + baseCommit + repositoryId
 * must carry the SAME runId/handoffDigest, or a result answering the
 * first file is rejected against the second export's record.
 *
 * Reuse reproduces the stored handoff exactly (stored runId +
 * createdAt) and is accepted only when the rebuilt handoffDigest
 * still equals the stored one — drift in non-spec content (agent
 * preference, task statuses) or a legacy record without createdAt
 * mints a fresh run instead of silently rebinding the same runId to
 * different content. A changed spec/base/repository also mints, as
 * does re-export after a result for the stored run was accepted
 * (`acceptedRunId`): that is the explicit new-run intent that
 * supersedes the accepted result (Dot PR #16 P1).
 */
export function buildHandoffForExport(
  input: HandoffInput,
  storedRun: ExportedRunRecord | null | undefined,
  acceptedRunId?: string | null,
): HandoffV3 {
  if (storedRun && storedRun.runId !== acceptedRunId) {
    const identity = specIdentityOf(input)
    const bindingUnchanged =
      storedRun.ctxId === identity.ctxId &&
      storedRun.specDigest === identity.specDigest &&
      sameNullableCommit(storedRun.baseCommit, input.baseCommit ?? null) &&
      (storedRun.repositoryId ?? null) === (input.repositoryId ?? null)
    if (bindingUnchanged && storedRun.createdAt) {
      const reused = buildHandoff({
        ...input,
        runId: storedRun.runId,
        exportedAt: new Date(storedRun.createdAt),
      })
      if (reused.run.handoffDigest === storedRun.handoffDigest)
        return reused
    }
  }
  return buildHandoff(input)
}

export function renderHandoffMarkdown(h: Handoff): string {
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
  const isV3 = h.schemaVersion === HANDOFF_SCHEMA_VERSION_V3
  const intent = h.plan.approvedIntent
  return [
    `# Handoff: ${h.project.name} (${h.ctxId})`,
    '',
    `Exported ${h.exportedAt} from bikinpakeai. Preferred agent: ${h.agent.preferred} (supported: ${h.agent.supported.join(', ')}).`,
    ...(h.agent.model ? [`Confirmed execution: ${h.agent.preferred} / ${h.agent.model}, steps ${(h.agent.steps ?? []).join(', ')}, confirmation ${h.agent.confirmationFingerprint}.`] : []),
    ...(isV3
      ? [
          '',
          '## Run binding (echo exactly in the result file)',
          `- runId: \`${h.run.runId}\``,
          `- specDigest: \`${h.run.specDigest}\``,
          `- handoffDigest: \`${h.run.handoffDigest}\``,
          `- baseCommit: ${h.run.baseCommit === null ? 'null' : `\`${h.run.baseCommit}\``}`,
          '- headCommit: the commit sha you produce, or null if uncommitted',
        ]
      : []),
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
    ...(intent ? [
      '',
      '### Approved requirements',
      ...(intent.requirements.length ? intent.requirements.map((requirement) =>
        `- \`${requirement.id}\` ${requirement.text} (${requirement.priority}; ${requirement.branch})` +
        (requirement.note ? `\n  Note: ${requirement.note}` : ''),
      ) : ['- (none)']),
      '',
      '### Approved flows',
      ...(intent.flows.length ? intent.flows.map((flow) =>
        `- \`${flow.id}\` ${flow.name} (${flow.branch})\n  Steps: ${flow.steps}`,
      ) : ['- (none)']),
      '',
      '### Approved scope',
      ...(intent.scope.length ? intent.scope.map(({ name, included }) =>
        `- ${name}: ${included ? 'in scope' : 'out of scope'}`,
      ) : ['- (none listed)']),
    ] : ['', 'Approved requirements, flows, and scope were not recorded in this legacy handoff.']),
    '',
    '## Tasks',
    taskLines(h.tasks),
    '',
    '## Implementation checklist',
    taskLines(h.implementation),
    '',
    '## Design',
    `- Accent ${h.design.settings.accent}, typography ${h.design.settings.typography}, headline "${h.design.settings.headline}"`,
    ...h.design.screens.map((s) => `- Screen \`${s.id}\`: ${s.name} (${s.kind}${s.starter ? `, starter ${s.starter}/${s.variant}` : ''})`),
    '',
    '## Instructions',
    ...h.instructions.map((line, i) => `${i + 1}. ${line}`),
    '',
    `Machine contract: \`${isV3 ? HANDOFF_FILENAME : HANDOFF_FILENAME_V1}\`. Reply with \`${h.result.filename}\` (see docs/HANDOFF-CONTRACT.md).`,
    '',
  ].join('\n')
}

// --- Validation (handoff/result files are untrusted input) ---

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
  if (value.schemaVersion === 2)
    // No v2 handoff/result contract was ever shipped; 2 is the project
    // snapshot/store schema. Reject clearly instead of guessing.
    errors.push(
      'schemaVersion 2 is not a handoff/result contract version (2 is the project snapshot schema); expected 3, or 1 for a legacy file',
    )
  else if (
    value.schemaVersion !== HANDOFF_SCHEMA_VERSION_V1 &&
    value.schemaVersion !== HANDOFF_SCHEMA_VERSION_V3
  )
    errors.push(
      `schemaVersion must be ${HANDOFF_SCHEMA_VERSION_V3} (or ${HANDOFF_SCHEMA_VERSION_V1} legacy), got ${JSON.stringify(value.schemaVersion)}`,
    )
  if (!isNonEmptyString(value.ctxId)) errors.push('ctxId must be a non-empty string')
  return value
}

/** Shared run-binding field checks. `label` is 'run' in both files. */
function checkRunFields(
  run: Record<string, unknown>,
  errors: string[],
  fields: ('runId' | 'specDigest' | 'handoffDigest' | 'baseCommit')[],
) {
  for (const field of fields) {
    if (field === 'runId' && !isRunId(run.runId))
      errors.push('run.runId must be "run-<uuid>"')
    if (
      (field === 'specDigest' || field === 'handoffDigest') &&
      !isDigest(run[field])
    )
      errors.push(`run.${field} must be "sha256:<64 hex chars>"`)
    if (field === 'baseCommit' && !isNullableCommit(run.baseCommit))
      errors.push(
        'run.baseCommit must be present as null (unknown/new repo) or a 7-40 hex commit sha',
      )
  }
}

export function validateResult(value: unknown): Validation<Result> {
  const errors: string[] = []
  const root = checkEnvelope(value, RESULT_KIND, errors)
  if (!root) return { ok: false, errors }
  const isV3 = root.schemaVersion === RESULT_SCHEMA_VERSION_V3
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

  // Cross-field: "completed" cannot coexist with unfinished tasks.
  // An agent reporting completed while a task is blocked/in-progress
  // is contradictory evidence; accepting it let Deploy preflight go
  // ready over a blocked board task (Astra 2026-12-26). Report
  // "partial" instead. done/skipped are finished.
  if (root.status === 'completed' && Array.isArray(root.tasks))
    for (const t of root.tasks)
      if (
        isRecord(t) &&
        (t.status === 'blocked' || t.status === 'in-progress')
      )
        errors.push(
          `status "completed" contradicts task "${String(t.id)}" status "${String(t.status)}"; report "partial" until every task is done or skipped`,
        )

  if (!Array.isArray(root.changedFiles)) errors.push('changedFiles must be an array')
  else
    root.changedFiles.forEach((f, i) => {
      if (!isRecord(f) || !isNonEmptyString(f.path))
        errors.push(`changedFiles[${i}].path must be a non-empty string`)
      else if (!['added', 'modified', 'deleted'].includes(f.change as string))
        errors.push(`changedFiles[${i}].change must be added, modified, or deleted`)
    })

  if (root.commit !== null) {
    if (!isRecord(root.commit) || !isCommitSha(root.commit.sha))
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

  if (isV3) {
    if (!isRecord(root.run))
      errors.push(
        'run must be an object echoing the handoff run binding { runId, specDigest, handoffDigest, baseCommit, headCommit }',
      )
    else {
      checkRunFields(root.run, errors, [
        'runId',
        'specDigest',
        'handoffDigest',
        'baseCommit',
      ])
      if (!isNullableCommit(root.run.headCommit))
        errors.push(
          'run.headCommit must be present as null (uncommitted) or a 7-40 hex commit sha',
        )
      // Cross-field: headCommit and commit describe the same revision.
      const head = root.run.headCommit
      if (isNullableCommit(head)) {
        if (head === null && root.commit !== null)
          errors.push(
            'run.headCommit is null but commit is present; headCommit must equal commit.sha (null exactly when commit is null)',
          )
        else if (head !== null && root.commit === null)
          errors.push(
            'run.headCommit is set but commit is null; headCommit must be null exactly when commit is null',
          )
        else if (
          head !== null &&
          isRecord(root.commit) &&
          isCommitSha(root.commit.sha) &&
          root.commit.sha.toLowerCase() !== head.toLowerCase()
        )
          errors.push(
            `run.headCommit ${head} must equal commit.sha ${root.commit.sha}`,
          )
      }
    }
  } else if (root.schemaVersion === RESULT_SCHEMA_VERSION_V1 && root.run !== undefined) {
    // A legacy file must not carry a run binding it cannot be checked
    // against; v1 provenance is labeled legacy, never upgraded.
    errors.push(
      'run is only valid in schemaVersion 3 results; a legacy v1 result carries no run binding',
    )
  }

  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: root as unknown as Result }
}

export const MAX_RESULT_BYTES = 2 * 1024 * 1024

export function parseResultJson(text: string): Validation<Result> {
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

function checkApprovedIntent(value: unknown, errors: string[]) {
  const path = 'plan.approvedIntent'
  if (!isRecord(value)) {
    errors.push(`${path} must be an object`)
    return
  }
  if (!Array.isArray(value.requirements) || !value.requirements.every((requirement) =>
    isRecord(requirement) && isNonEmptyString(requirement.id) &&
    typeof requirement.text === 'string' && isNonEmptyString(requirement.branch) &&
    typeof requirement.priority === 'string' && ['High', 'Medium', 'Low'].includes(requirement.priority) &&
    typeof requirement.note === 'string',
  )) errors.push(`${path}.requirements must contain { id, text, priority, branch, note } records`)
  if (!Array.isArray(value.flows) || !value.flows.every((flow) =>
    isRecord(flow) && isNonEmptyString(flow.id) && typeof flow.name === 'string' &&
    typeof flow.steps === 'string' && isNonEmptyString(flow.branch),
  )) errors.push(`${path}.flows must contain { id, name, steps, branch } records`)
  if (!Array.isArray(value.scope) || !value.scope.every((item) =>
    isRecord(item) && isNonEmptyString(item.name) && typeof item.included === 'boolean',
  )) errors.push(`${path}.scope must contain { name, included } records`)
}

const SCREEN_KINDS = [
  'home', 'booking', 'success', 'login', 'patient', 'admin', 'detail', 'treatment', 'custom',
]

// A handoff that validates must be renderable (renderHandoffMarkdown) and
// answerable: task ids across tasks + implementation form ONE namespace in
// the result file, so empty/duplicate ids there are ambiguous (Dot P2).
// A v3 handoff must additionally be digest-consistent: specDigest and
// handoffDigest are recomputed from the content, so a tampered or
// hand-edited handoff is rejected instead of binding a run to a spec
// nobody exported.
export function validateHandoff(value: unknown): Validation<Handoff> {
  const errors: string[] = []
  const root = checkEnvelope(value, HANDOFF_KIND, errors)
  if (!root) return { ok: false, errors }
  const isV3 = root.schemaVersion === HANDOFF_SCHEMA_VERSION_V3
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
    const agentRec = root.agent as Record<string, unknown>
    const execFields = ['model', 'steps', 'confirmationFingerprint'] as const
    if (execFields.some((f) => agentRec[f] !== undefined)) {
      if (!isNonEmptyString(agentRec.model)) errors.push('agent.model must be a non-empty string when execution is bound')
      if (!isStringArray(agentRec.steps) || agentRec.steps.length === 0 || agentRec.steps.some((x) => !['Design', 'Development', 'Testing'].includes(x)))
        errors.push('agent.steps must be a non-empty subset of Design/Development/Testing')
      if (!isNonEmptyString(agentRec.confirmationFingerprint)) errors.push('agent.confirmationFingerprint must be a non-empty string when execution is bound')
    }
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
    if (root.plan.approvedIntent !== undefined)
      checkApprovedIntent(root.plan.approvedIntent, errors)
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
        else if ((s.starter !== undefined || s.variant !== undefined) &&
                 !isStarterScreenRef(s.starter, s.variant))
          errors.push(`design.screens[${i}] must specify a known starter + variant or omit both`)
      })
  }

  if (!isStringArray(root.instructions) ||
      root.instructions.some((line) => !isNonEmptyString(line)))
    errors.push('instructions must be an array of non-empty strings')

  if (!isRecord(root.result)) errors.push('result must be an object')
  else {
    const expectedFilename = isV3
      ? RESULT_FILENAME
      : root.schemaVersion === HANDOFF_SCHEMA_VERSION_V1
        ? RESULT_FILENAME_V1
        : null
    if (expectedFilename !== null && root.result.filename !== expectedFilename)
      errors.push(`result.filename must be "${expectedFilename}"`)
    if (!isNonEmptyString(root.result.contract))
      errors.push('result.contract must be a non-empty string')
  }

  if (isV3) {
    if (!isRecord(root.run))
      errors.push(
        'run must be an object { runId, projectId, repositoryId, specDigest, handoffDigest, baseCommit, createdAt }',
      )
    else {
      checkRunFields(root.run, errors, [
        'runId',
        'specDigest',
        'handoffDigest',
        'baseCommit',
      ])
      if (!isNonEmptyString(root.run.projectId))
        errors.push('run.projectId must be a non-empty string')
      else if (
        isRecord(root.project) &&
        isNonEmptyString(root.project.id) &&
        root.run.projectId !== root.project.id
      )
        errors.push(
          `run.projectId "${root.run.projectId}" must match project.id "${root.project.id}"`,
        )
      if (
        root.run.repositoryId !== null &&
        !isNonEmptyString(root.run.repositoryId)
      )
        errors.push('run.repositoryId must be present as null or a non-empty string')
      if (!isIsoDateTime(root.run.createdAt))
        errors.push('run.createdAt must be an ISO date string')
    }
    // Digest recomputation only on a structurally sound handoff: field
    // errors above already reject it, and recomputing over malformed
    // content would only add noise.
    if (errors.length === 0) {
      const handoff = root as unknown as HandoffV3
      if (handoffSpecDigest(handoff) !== handoff.run.specDigest)
        errors.push(
          'run.specDigest does not match the handoff spec content (tampered or stale handoff)',
        )
      if (handoffContentDigest(handoff) !== handoff.run.handoffDigest)
        errors.push(
          'run.handoffDigest does not match the handoff content (tampered or stale handoff)',
        )
    }
  } else if (
    root.schemaVersion === HANDOFF_SCHEMA_VERSION_V1 &&
    root.run !== undefined
  ) {
    errors.push(
      'run is only valid in schemaVersion 3 handoffs; a legacy v1 handoff carries no run binding',
    )
  }

  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: root as unknown as Handoff }
}

export function resultTaskMembershipErrors(
  result: Pick<Result, 'tasks'>,
  knownTaskIds: Iterable<string>,
): string[] {
  const errors: string[] = []
  const known = new Set<string>()
  for (const id of knownTaskIds) {
    if (known.has(id))
      errors.push(`duplicate task id "${id}": task ids must be unique across tasks and implementation.`)
    known.add(id)
  }
  for (const { id } of result.tasks)
    if (!known.has(id))
      errors.push(`unknown task id "${id}": not in this project's board or implementation checklist.`)
  return errors
}

/** Only an intent-bound v3 pair with matching run and task IDs may be current. */
export function validatePair(handoff: Handoff, result: Result): string[] {
  const errors: string[] = []
  if (handoff.schemaVersion !== result.schemaVersion)
    errors.push(
      `schema version mismatch: handoff v${handoff.schemaVersion} with result v${result.schemaVersion}`,
    )
  if (result.ctxId !== handoff.ctxId)
    errors.push(
      `ctxId mismatch: result answers ${result.ctxId}, handoff is ${handoff.ctxId} (stale or foreign result)`,
    )
  if (result.project.name !== handoff.project.name)
    errors.push(
      `project mismatch: result is for "${result.project.name}", handoff is "${handoff.project.name}"`,
    )
  if (handoff.schemaVersion === 3 && result.schemaVersion === 3) {
    for (const field of ['runId', 'specDigest', 'handoffDigest', 'baseCommit'] as const)
      if (result.run[field] !== handoff.run[field])
        errors.push(
          `run.${field} mismatch: result answers ${String(result.run[field])}, handoff run is ${String(handoff.run[field])} (stale result from a prior export)`,
        )
  }
  if (handoff.schemaVersion !== 3 || !handoff.plan.approvedIntent)
    errors.push('handoff does not bind approved intent; this pair is historical. Export a fresh handoff and run the agent against it.')
  errors.push(...resultTaskMembershipErrors(result, [
    ...handoff.tasks.map(({ id }) => id),
    ...handoff.implementation.map(({ id }) => id),
  ]))
  return errors
}

export type PairBinding = {
  status: 'current' | 'stale' | 'unpaired' | 'invalid'
  errors: string[]
}

/** Classify a handoff/result pair. Only `current` may present the
 * result status as answering the present handoff; stale is history,
 * unpaired has no counterpart, invalid failed validation/refusal. */
export function classifyPair(input: {
  handoff: Handoff | null
  result: Result | null
  invalidErrors?: string[]
}): PairBinding {
  if (input.invalidErrors?.length)
    return { status: 'invalid', errors: input.invalidErrors }
  if (!input.handoff || !input.result)
    return {
      status: 'unpaired',
      errors: [!input.handoff ? 'no handoff to pair with' : 'no result answers this handoff yet'],
    }
  const errors = validatePair(input.handoff, input.result)
  return errors.length
    ? { status: 'stale', errors }
    : { status: 'current', errors: [] }
}

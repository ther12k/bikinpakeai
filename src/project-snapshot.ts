// Project snapshot export/import + stored-state schema versioning (M1 Task 2).
// The full stored-state shape is documented in docs/SCHEMA.md. Validation is
// deliberately strict: an import file is untrusted input, so nothing is
// written to storage until the whole envelope validates.

import type { ProjectTemplate } from './model'
import { isStarterScreenRef } from './design-starters'
import { isIsoDateTime, validateResult } from './handoff-contract'
import {
  isDigest,
  isExportGeneration,
  isExportedRunHistory,
  isNullableCommit,
  isRunId,
} from './run-contract'
import { validateReleaseMetadata } from './release-metadata'
import {
  STORAGE_PREFIX,
  isGlobalStorageKey,
  legacyProjectKey,
  parseProjectKey,
  projectKey,
  tombstoneKey,
} from './storage-keys'

export const SCHEMA_VERSION = 1
export const SNAPSHOT_APP = 'bikinpakeai'
const PREFIX = STORAGE_PREFIX
export const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024

export type ProjectSnapshot = {
  app: typeof SNAPSHOT_APP
  schemaVersion: typeof SCHEMA_VERSION
  exportedAt: string
  project: { name: string; template: ProjectTemplate }
  /** Storage entries keyed by their unprefixed `useStored` key. */
  state: Record<string, unknown>
}

export interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export class SnapshotError extends Error {}

// Per-project keys are canonical length-prefixed keys (see storage-keys.ts:
// `p:<len>:<project>:<base>`); chat bases embed the mode: `chat-<mode>`.
// The legacy `<base>-<project name>` spelling is accepted on read/import
// and normalized to canonical. Bases are whitelisted so an import can
// never write arbitrary localStorage keys.
export const PROJECT_KEY_BASES = [
  'schema-version',
  'stage-v2',
  'approved-v2',
  'product-plan',
  'task-board',
  'task-plan-version',
  'plan-stage-review',
  'screens',
  'screen',
  'design',
  'branches',
  'branch',
  'branch-snapshots',
  'notes',
  'tasks',
  'tests',
  'test-fix',
  'environment',
  'releases',
  'preflight',
  'published',
  'planning-view',
  'task-view',
  'diagram-actors',
  'diagram-app',
  'diagram-infra',
  'appointments',
  'environment-vars',
  'imported-result',
  'handoff-ctx',
  // Last exported run binding (PR #16): { ctxId, runId, specDigest,
  // handoffDigest, baseCommit, repositoryId } or null. Optional — old
  // snapshots without it (or without repositoryId) stay readable; the
  // binding that cannot be checked is then labeled partial, not full.
  'handoff-run',
  'handoff-write-holds',
  // Bridge evidence strict mode + pin (PR #10): persisted per project
  // so the release gate survives reload/migration. Never a token.
  'evidence-strict',
  'evidence-pin',
  // Completion provenance + manual required-check attestation
  // (P1.1/P1.2): optional — old snapshots without them import with
  // provenance unrecorded, which never establishes completion.
  'task-sources',
  'manual-check-attestations',
] as const

// Workspace-global keys that still describe the project being exported
// (agent choice, stack, clinic sample data). User preferences are excluded.
export const GLOBAL_KEYS = [
  'coding-agent',
  'tech-stack',
  'environment-vars',
  'treatment-notes',
] as const

/**
 * Per-project bases a complete v1 snapshot must contain — exactly the keys
 * the workspace holds in active state and export always emits. Optional
 * keys (planning/task views, diagrams, chat, appointments, globals) are
 * validated when present but not required.
 */
export const REQUIRED_STATE_BASES = [
  'schema-version',
  'stage-v2',
  'approved-v2',
  'product-plan',
  'task-board',
  'task-plan-version',
  'plan-stage-review',
  'screens',
  'screen',
  'design',
  'branches',
  'branch',
  'branch-snapshots',
  'notes',
  'tasks',
  'tests',
  'test-fix',
  'environment',
  'releases',
  'preflight',
  'published',
] as const

const isValidBase = (base: string): boolean =>
  (PROJECT_KEY_BASES as readonly string[]).includes(base) ||
  /^chat-[A-Za-z]+$/.test(base)

const CHAT_BASES = ['chat-Planning', 'chat-Design'] as const

/**
 * Map any acceptable state/storage key for `project` to its canonical
 * spelling, or null when the key is not this project's (or a global's).
 * Accepts canonical keys, legacy `<base>-<project>` keys, and globals.
 * A legacy key that is also a global (`environment-vars` for project
 * "vars") maps to the global — never to that project's `environment`.
 */
function canonicalStateKey(key: string, project: string): string | null {
  if ((GLOBAL_KEYS as readonly string[]).includes(key)) return key
  const parsed = parseProjectKey(key)
  if (parsed)
    return parsed.project === project && isValidBase(parsed.base) ? key : null
  if (isGlobalStorageKey(key)) return null
  if (!key.endsWith(`-${project}`)) return null
  const base = key.slice(0, key.length - project.length - 1)
  return isValidBase(base) ? projectKey(base, project) : null
}

export function isProjectKey(key: string, project: string): boolean {
  return canonicalStateKey(key, project) !== null
}

/** Enumerate exportable keys without repairing or parsing their values. */
export function storedProjectStateKeys(storage: StorageLike, project: string): string[] {
  const keys = new Set<string>()
  for (let i = 0; i < storage.length; i++) {
    const full = storage.key(i)
    if (!full?.startsWith(PREFIX)) continue
    const canonical = canonicalStateKey(full.slice(PREFIX.length), project)
    if (canonical !== null) keys.add(canonical)
  }
  return [...keys]
}

/**
 * Every (base, project) pair a legacy key could belong to. Overlapping
 * bases make some legacy keys ambiguous: `branch-snapshots-demo` is
 * branch-snapshots/demo AND branch/snapshots-demo. Such an entry is the
 * only copy both projects can read until each has migrated, so it may
 * only be deleted once every other claimant has a canonical entry.
 */
function legacyInterpretations(
  key: string,
): { base: string; project: string }[] {
  if (isGlobalStorageKey(key) || parseProjectKey(key)) return []
  const found: { base: string; project: string }[] = []
  for (const base of PROJECT_KEY_BASES)
    if (key.startsWith(`${base}-`) && key.length > base.length + 1)
      found.push({ base, project: key.slice(base.length + 1) })
  const chat = /^(chat-[A-Za-z]+)-(.+)$/.exec(key)
  if (chat) found.push({ base: chat[1], project: chat[2] })
  return found
}

/** Parse a stored JSON entry; undefined when absent or corrupt. */
function parseStoredRaw(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** True when `raw` exists, parses as JSON, and is shape-valid for `base`. */
function isValidStoredRaw(base: string, raw: string | null): boolean {
  if (raw === null) return false
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return false
  }
  return isValidStoredEntry(base, value)
}

/**
 * True only for a well-formed tombstone marker (exactly JSON `true`, as
 * written by applyProjectSnapshot). A corrupt or non-`true` marker is
 * not a deletion record and must not block recovery from the legacy
 * copy or count a claimant as resolved.
 */
export function isValidTombstoneRaw(raw: string | null): boolean {
  return parseStoredRaw(raw) === true
}

function hasValidTombstone(
  storage: StorageLike,
  base: string,
  project: string,
): boolean {
  return isValidTombstoneRaw(
    storage.getItem(`${PREFIX}${tombstoneKey(base, project)}`),
  )
}

/**
 * True when a claimant no longer needs the shared legacy entry: its
 * canonical entry parses and is shape-valid for its base, or a valid
 * tombstone records that an import deleted it (P2-02). Mere existence
 * is not enough — a corrupt canonical entry (e.g. migration's repair
 * write failed on quota) still needs the valid legacy copy to recover
 * from, so counting it as resolved would discard the only good raw.
 */
function claimantResolved(
  storage: StorageLike,
  base: string,
  project: string,
): boolean {
  return (
    isValidStoredRaw(
      base,
      storage.getItem(`${PREFIX}${projectKey(base, project)}`),
    ) || hasValidTombstone(storage, base, project)
  )
}

/**
 * True when deleting legacy `key` cannot lose data: every claimant other
 * than (`exceptBase`, `exceptProject`) — whose claim the caller is
 * superseding — is already resolved in storage (see claimantResolved).
 */
function legacyKeyReleasable(
  storage: StorageLike,
  key: string,
  exceptBase: string,
  exceptProject: string,
): boolean {
  return legacyInterpretations(key)
    .filter((i) => !(i.base === exceptBase && i.project === exceptProject))
    .every((i) => claimantResolved(storage, i.base, i.project))
}

export const schemaVersionKey = (project: string) =>
  `${PREFIX}${projectKey('schema-version', project)}`

const legacySchemaVersionKey = (project: string) =>
  `${PREFIX}${legacyProjectKey('schema-version', project)}`

/** Stored schema version: canonical key wins, legacy key is the fallback. */
function readStoredSchemaVersion(
  storage: StorageLike,
  project: string,
): { found: boolean; version: unknown } {
  const raw =
    storage.getItem(schemaVersionKey(project)) ??
    storage.getItem(legacySchemaVersionKey(project))
  if (raw === null) return { found: false, version: undefined }
  try {
    return { found: true, version: JSON.parse(raw) }
  } catch {
    return { found: true, version: NaN }
  }
}

function unsupportedVersion(project: string, version: unknown): SnapshotError {
  return new SnapshotError(
    `Project "${project}" uses unsupported schema version ${String(version)}; this build understands version ${SCHEMA_VERSION}.`,
  )
}

/**
 * Migration-on-load. Two lossless steps, both best-effort per write (a
 * quota failure leaves the legacy copy in place, which every read path
 * still falls back to):
 *  1. v0 -> v1 stamp (M1 Task 2): no version key means pre-versioning
 *     state; the shape did not change.
 *  2. Legacy `<base>-<project>` keys (PR #7) are copied to canonical
 *     length-prefixed keys — but only when the value's shape is valid
 *     for the destination base (Dot P2-01). Colliding bases have
 *     disjoint shapes (`branch-snapshots` object vs `branch` string),
 *     so the compatible claimant keeps the raw value and an
 *     incompatible destination gets its default instead of freezing
 *     state its own export parser would reject. A canonical entry
 *     already poisoned by the pre-fix copy is repaired the same way
 *     (valid legacy copy wins, otherwise the default). A tombstoned
 *     entry (deleted by an import, P2-02) is never resurrected or
 *     materialized. A legacy entry is deleted only once every project
 *     that could claim it is resolved — its canonical entry parses and
 *     is shape-valid, or it has a valid tombstone — so colliding
 *     projects diverge independently and a repair write that failed
 *     (quota) never discards the valid legacy copy it still needs.
 * Throws only for an unsupported stored schema version.
 */
export function migrateStoredProject(
  storage: StorageLike,
  project: string,
): { from: number; to: number } {
  const { found, version } = readStoredSchemaVersion(storage, project)
  if (found && version !== SCHEMA_VERSION)
    throw unsupportedVersion(project, version)
  const tryWrite = (write: () => void) => {
    try {
      write()
    } catch {
      /* Best-effort: legacy fallback keeps the data readable. */
    }
  }
  for (const base of [...PROJECT_KEY_BASES, ...CHAT_BASES]) {
    const canonical = projectKey(base, project)
    const legacy = legacyProjectKey(base, project)
    if (isGlobalStorageKey(legacy)) continue
    const canonicalRaw = storage.getItem(`${PREFIX}${canonical}`)
    if (isValidStoredRaw(base, canonicalRaw)) continue
    const tombstoned = hasValidTombstone(storage, base, project)
    if (tombstoned) {
      // Deleted by an import: drop a poisoned canonical copy, but never
      // resurrect or materialize the entry from the shared legacy key.
      if (canonicalRaw !== null)
        tryWrite(() => storage.removeItem(`${PREFIX}${canonical}`))
      continue
    }
    const legacyRaw = storage.getItem(`${PREFIX}${legacy}`)
    if (legacyRaw !== null && isValidStoredRaw(base, legacyRaw))
      tryWrite(() => storage.setItem(`${PREFIX}${canonical}`, legacyRaw))
    else if (canonicalRaw !== null || legacyRaw !== null)
      // Present but shape-incompatible with this base (the raw value
      // belongs to the colliding claimant, or is corrupt): default.
      tryWrite(() =>
        storage.setItem(
          `${PREFIX}${canonical}`,
          JSON.stringify(defaultStoredEntry(base)),
        ),
      )
  }
  if (storage.getItem(schemaVersionKey(project)) === null)
    tryWrite(() =>
      storage.setItem(schemaVersionKey(project), JSON.stringify(SCHEMA_VERSION)),
    )
  for (const base of [...PROJECT_KEY_BASES, ...CHAT_BASES]) {
    const legacy = legacyProjectKey(base, project)
    if (isGlobalStorageKey(legacy)) continue
    // Own claim must be resolved too, by validity — not mere existence:
    // if the repair/default write above failed, the canonical entry is
    // still corrupt and this legacy copy is the only recoverable raw.
    if (
      storage.getItem(`${PREFIX}${legacy}`) !== null &&
      claimantResolved(storage, base, project) &&
      legacyKeyReleasable(storage, legacy, base, project)
    )
      tryWrite(() => storage.removeItem(`${PREFIX}${legacy}`))
  }
  return { from: found ? SCHEMA_VERSION : 0, to: SCHEMA_VERSION }
}

/**
 * Read-only version gate: throws for an unsupported stored version without
 * writing anything. Callers run this BEFORE rendering an editable
 * workspace or materializing an export, so a future-version project is
 * never edited or re-exported as v1. Absent version = v0, which is
 * supported (migration stamps it on workspace load).
 */
export function assertStoredSchemaVersion(
  storage: StorageLike,
  project: string,
): void {
  const { found, version } = readStoredSchemaVersion(storage, project)
  if (found && version !== SCHEMA_VERSION)
    throw unsupportedVersion(project, version)
}

/**
 * Persisted entries for `project`, keyed canonically. Every entry is
 * shape-validated for its destination base (Dot P2-01): a valid
 * canonical entry wins over the legacy copy, a valid legacy copy fills
 * in for a corrupt/incompatible canonical one, and an entry that is
 * invalid in both spellings exports as the base default when required
 * (omitted when optional) — never as state the import parser rejects.
 * A tombstoned entry (deleted by an import, P2-02) is omitted even
 * when a legacy copy is retained for another claimant.
 */
function collectStoredState(
  storage: StorageLike,
  project: string,
): Record<string, unknown> {
  const entries: { key: string; canonical: string; raw: string }[] = []
  for (let i = 0; i < storage.length; i++) {
    const full = storage.key(i)
    if (!full?.startsWith(PREFIX)) continue
    const key = full.slice(PREFIX.length)
    const canonical = canonicalStateKey(key, project)
    if (canonical === null) continue
    const raw = storage.getItem(full)
    if (raw !== null) entries.push({ key, canonical, raw })
  }
  const state: Record<string, unknown> = {}
  const invalidPresent = new Set<string>()
  // Canonical spellings first so they win over legacy copies.
  for (const pass of ['canonical', 'legacy'] as const)
    for (const { key, canonical, raw } of entries) {
      if ((key === canonical) !== (pass === 'canonical')) continue
      if (Object.prototype.hasOwnProperty.call(state, canonical)) continue
      const base = (GLOBAL_KEYS as readonly string[]).includes(canonical)
        ? canonical
        : parseProjectKey(canonical)!.base
      const value = parseStoredRaw(raw)
      if (!isValidStoredEntry(base, value)) {
        invalidPresent.add(canonical)
        continue
      }
      if (pass === 'legacy' && hasValidTombstone(storage, base, project))
        continue // Deleted by an import; legacy belongs to another claimant.
      state[canonical] = value
    }
  for (const canonical of invalidPresent) {
    if (Object.prototype.hasOwnProperty.call(state, canonical)) continue
    const parsed = parseProjectKey(canonical)
    if (!parsed) continue // Invalid global: omit rather than export junk.
    if (hasValidTombstone(storage, parsed.base, project)) continue
    if ((REQUIRED_STATE_BASES as readonly string[]).includes(parsed.base))
      state[canonical] = defaultStoredEntry(parsed.base)
  }
  return state
}

export function collectProjectSnapshot(
  storage: StorageLike,
  project: string,
  template: ProjectTemplate,
  now: Date = new Date(),
): ProjectSnapshot {
  migrateStoredProject(storage, project)
  const state = collectStoredState(storage, project)
  state[projectKey('schema-version', project)] = SCHEMA_VERSION
  return {
    app: SNAPSHOT_APP,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    project: { name: project, template },
    state,
  }
}

/**
 * Compose an export snapshot from the ACTIVE in-memory state, overlaid on
 * whatever is persisted. useStored swallows storage write failures (quota,
 * private browsing), so re-reading storage alone can silently export stale
 * data while the UI shows newer edits — the active values always win.
 * The version gate runs first and nothing is written to storage, so an
 * unsupported-version project cannot be materialized into a v1 export.
 */
export function composeProjectSnapshot(
  storage: StorageLike,
  project: string,
  template: ProjectTemplate,
  activeState: Record<string, unknown>,
  now: Date = new Date(),
): ProjectSnapshot {
  assertStoredSchemaVersion(storage, project)
  const state = collectStoredState(storage, project)
  for (const [key, value] of Object.entries(activeState)) {
    const canonical = canonicalStateKey(key, project)
    if (canonical === null)
      throw new SnapshotError(`Active state key "${key}" is not exportable for project "${project}".`)
    state[canonical] = value
  }
  state[projectKey('schema-version', project)] = SCHEMA_VERSION
  return {
    app: SNAPSHOT_APP,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    project: { name: project, template },
    state,
  }
}

/**
 * Filter the shared useStored session store down to entries exportable
 * for this project (its own keys + workspace globals). This is how
 * child-component state (tech-stack, environment-vars, coding-agent,
 * chat, diagrams, appointments...) reaches the export even when its
 * storage write failed and only the in-memory value is current.
 */
export function exportableSessionState(
  session: Record<string, unknown>,
  project: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(session).filter(([key]) => isProjectKey(key, project)),
  )
}

/**
 * Serialize a snapshot to the exact file text, validated by the same
 * parser import uses — including the 5 MiB byte limit on the final
 * indented UTF-8 JSON. Export must never report success for a file
 * that cannot be re-imported; this throws SnapshotError instead.
 */
export function serializeProjectSnapshot(snapshot: ProjectSnapshot): string {
  const text = JSON.stringify(snapshot, null, 2)
  parseProjectSnapshot(text)
  return text
}

// --- validation -----------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')
const isStrictExecutionId = (value: unknown): value is string =>
  typeof value === 'string' && /^exec-[0-9a-f]{8}$/.test(value)
const isBooleanArray = (v: unknown): v is boolean[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'boolean')
const isStageArray = (v: unknown): v is number[] =>
  Array.isArray(v) &&
  v.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 5)

function fail(message: string): never {
  throw new SnapshotError(message)
}

function checkPlan(value: unknown): void {
  if (!isRecord(value)) fail('state.product-plan must be an object.')
  if (typeof value.overview !== 'string') fail('product-plan.overview must be a string.')
  if (!Array.isArray(value.requirements)) fail('product-plan.requirements must be an array.')
  for (const r of value.requirements) {
    if (!isRecord(r) || typeof r.id !== 'string' || typeof r.text !== 'string' ||
      !['High', 'Medium', 'Low'].includes(r.priority as string) ||
      typeof r.branch !== 'string' || typeof r.note !== 'string')
      fail('product-plan.requirements entries need id, text, priority, branch and note.')
  }
  if (!Array.isArray(value.flows)) fail('product-plan.flows must be an array.')
  for (const f of value.flows) {
    if (!isRecord(f) || typeof f.id !== 'string' || typeof f.name !== 'string' ||
      typeof f.steps !== 'string' || typeof f.branch !== 'string')
      fail('product-plan.flows entries need id, name, steps and branch.')
  }
  if (!isBooleanArray(value.scope)) fail('product-plan.scope must be an array of booleans.')
  if (value.criteria !== undefined && !isStringArray(value.criteria))
    fail('product-plan.criteria must be an array of strings.')
}

function checkBoardTasks(value: unknown): void {
  if (!Array.isArray(value)) fail('state.task-board must be an array.')
  for (const t of value) {
    if (!isRecord(t) || typeof t.id !== 'string' || typeof t.number !== 'number' ||
      typeof t.title !== 'string' || typeof t.description !== 'string' ||
      !['backlog', 'todo', 'progress', 'done'].includes(t.status as string) ||
      !['High', 'Medium', 'Low'].includes(t.priority as string) ||
      typeof t.area !== 'string' || typeof t.assignee !== 'string' ||
      !Array.isArray(t.checklist))
      fail('task-board entries need id, number, title, description, status, priority, area, assignee and checklist.')
    for (const c of t.checklist as unknown[]) {
      if (!isRecord(c) || typeof c.id !== 'string' || typeof c.text !== 'string' ||
        typeof c.done !== 'boolean')
        fail('task-board checklist entries need id, text and done.')
    }
    if (t.source !== undefined &&
      (!isRecord(t.source) || typeof t.source.id !== 'string' ||
        typeof t.source.label !== 'string'))
      fail('task-board source needs id and label.')
    if (t.sourceReview !== undefined) {
      const review = t.sourceReview
      const snapshotOk = (s: unknown) =>
        isRecord(s) && typeof s.label === 'string' && typeof s.details === 'string'
      if (!isRecord(review) || !['changed', 'removed'].includes(review.kind as string) ||
        !snapshotOk(review.before) ||
        (review.kind === 'changed' && !snapshotOk(review.next)))
        fail('task-board sourceReview needs kind, before and (when changed) next.')
    }
  }
}

const SCREEN_KINDS = [
  'home', 'booking', 'success', 'login', 'patient', 'admin', 'detail',
  'treatment', 'custom',
]

/** Every entry must be a record with the given string fields. */
function checkRows(key: string, value: unknown, fields: string[]): void {
  if (!Array.isArray(value) || !value.every((row) =>
    isRecord(row) && fields.every((f) => typeof row[f] === 'string')))
    fail(`${key} must be an array of objects with string fields: ${fields.join(', ')}.`)
}

function checkScreens(key: string, value: unknown): void {
  if (!Array.isArray(value) || !value.every((s) =>
    isRecord(s) && typeof s.id === 'string' && typeof s.name === 'string' &&
    SCREEN_KINDS.includes(s.kind as string) &&
    // Design-starter provenance is optional (old snapshots omit it) but,
    // when present, starter+variant must appear together and name a real
    // starter screen — a forged pair must not import as a starter copy.
    ((s.starter === undefined && s.variant === undefined) ||
      isStarterScreenRef(s.starter, s.variant))))
    fail(`${key} must be an array of screens with id, name, a known kind and, when present, a known design starter + variant.`)
}

function checkDesign(key: string, value: unknown): void {
  if (!isRecord(value) || typeof value.accent !== 'string' ||
    !['Editorial', 'Modern'].includes(value.typography as string) ||
    typeof value.headline !== 'string')
    fail(`${key} must have accent, typography and headline.`)
}

function checkEntry(base: string, key: string, value: unknown): void {
  switch (base) {
    case 'schema-version':
      if (value !== SCHEMA_VERSION) fail(`${key} must be ${SCHEMA_VERSION}.`)
      break
    case 'stage-v2':
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 5)
        fail(`${key} must be a stage index between 0 and 5.`)
      break
    case 'approved-v2':
    case 'plan-stage-review':
      if (!isStageArray(value)) fail(`${key} must be an array of stage indexes.`)
      break
    case 'product-plan':
      checkPlan(value)
      break
    case 'task-board':
      checkBoardTasks(value)
      break
    case 'screens':
      checkScreens(key, value)
      break
    case 'design':
      checkDesign(key, value)
      break
    case 'branches':
      if (!isStringArray(value) || value.length === 0)
        fail(`${key} must be a non-empty array of branch names.`)
      break
    case 'branch-snapshots':
      if (!isRecord(value)) fail(`${key} must be an object.`)
      for (const [branchName, snap] of Object.entries(value)) {
        if (!isRecord(snap)) fail(`${key}.${branchName} must be an object.`)
        checkDesign(`${key}.${branchName}.settings`, snap.settings)
        checkScreens(`${key}.${branchName}.screens`, snap.screens)
      }
      break
    case 'notes':
      checkRows(key, value, ['id', 'text', 'time'])
      break
    case 'appointments':
      checkRows(key, value, ['name', 'email', 'service', 'date', 'time'])
      break
    case 'releases': {
      checkRows(key, value, ['version', 'env', 'date'])
      // Recorded releases carry evidence metadata; if present it must
      // pass full cross-field validation — partial or contradictory
      // metadata must not mint an evidence-backed record on import.
      // Imported labels remain unverified historical claims.
      for (const row of value as Record<string, unknown>[])
        if (row.metadata !== undefined && !validateReleaseMetadata(row.metadata))
          fail(`${key} release metadata must be complete, consistent evidence metadata.`)
      break
    }
    case 'diagram-actors':
    case 'diagram-app':
    case 'diagram-infra':
      checkRows(key, value, ['id', 'label', 'note'])
      break
    case 'tasks':
      if (!isBooleanArray(value)) fail(`${key} must be an array of booleans.`)
      break
    case 'preflight': {
      // Environment-scoped attestations { [env]: boolean[] }; a legacy
      // bare boolean[] (recorded without an environment) stays
      // readable and is attributed to no environment at use time.
      const scoped =
        isRecord(value) &&
        Object.entries(value).every(
          ([env, checks]) => env.trim().length > 0 && isBooleanArray(checks),
        )
      if (!isBooleanArray(value) && !scoped)
        fail(`${key} must be an array of booleans or an environment-scoped record of boolean arrays.`)
      break
    }
    case 'task-sources': {
      const sourceOk = (v: unknown) =>
        v === null ||
        v === 'agent' ||
        v === 'manual' ||
        v === 'simulated' ||
        v === 'unknown'
      // Current shape is a spec/result-bound record; a legacy bare
      // array is accepted as unbound provenance (establishes nothing).
      const ok =
        value === null ||
        (Array.isArray(value) && value.every(sourceOk)) ||
        (isRecord(value) &&
          typeof value.ctxId === 'string' &&
          (value.resultKey === null || typeof value.resultKey === 'string') &&
          Array.isArray(value.sources) &&
          value.sources.every(sourceOk))
      if (!ok)
        fail(
          `${key} must be null, a completion-source array, or { ctxId, resultKey, sources }.`,
        )
      break
    }
    case 'manual-check-attestations': {
      if (value === null) break
      const checksOk =
        isRecord(value) &&
        isRecord(value.checks) &&
        Object.entries(value.checks).every(
          ([id, v]) =>
            ['build', 'typecheck', 'unit', 'ui'].includes(id) &&
            typeof v === 'boolean',
        )
      if (
        !isRecord(value) ||
        typeof value.ctxId !== 'string' ||
        !(value.resultKey === null || typeof value.resultKey === 'string') ||
        !checksOk
      )
        fail(
          `${key} must be null or { ctxId, resultKey, checks } with boolean required-check attestations.`,
        )
      break
    }
    case 'tests':
      if (!Array.isArray(value) || !value.every((r) => r === null || typeof r === 'boolean'))
        fail(`${key} must be an array of booleans or nulls.`)
      break
    case 'test-fix':
    case 'published':
      if (typeof value !== 'boolean') fail(`${key} must be a boolean.`)
      break
    case 'screen':
    case 'branch':
    case 'environment':
    case 'task-plan-version':
    case 'coding-agent':
      if (typeof value !== 'string') fail(`${key} must be a string.`)
      break
    case 'planning-view':
      if (!['map', 'document', 'detailed'].includes(value as string))
        fail(`${key} must be a planning view name.`)
      break
    case 'task-view':
      if (!['board', 'list'].includes(value as string))
        fail(`${key} must be "board" or "list".`)
      break
    case 'tech-stack':
      if (!isStringArray(value)) fail(`${key} must be an array of strings.`)
      break
    case 'environment-vars':
      checkRows(key, value, ['key', 'value'])
      break
    case 'imported-result': {
      // Absent = old snapshot, null = new project. Anything else must be
      // a fully valid result + import stamp: a corrupt {} here used to
      // pass import, then crash the workspace on verification.length.
      if (value === null) break
      const validation = validateResult(value)
      if (!validation.ok)
        fail(`${key} is not a valid imported result: ${validation.errors.join('; ')}`)
      if (!isRecord(value) || !isIsoDateTime(value.importedAt))
        fail(`${key}.importedAt must be an ISO 8601 date-time string.`)
      break
    }
    case 'evidence-strict':
      if (value !== null &&
        (!isRecord(value) || typeof value.project !== 'string' ||
          !(value.resultId === null || typeof value.resultId === 'string') ||
          !(value.executionId === undefined ||
            value.executionId === null ||
            isStrictExecutionId(value.executionId)) ||
          !(value.priorExecutionIds === undefined ||
            (Array.isArray(value.priorExecutionIds) && value.priorExecutionIds.every(isStrictExecutionId)))))
        fail(`${key} must be null or { project, resultId, executionId?, priorExecutionIds? }.`)
      break
    case 'evidence-pin': {
      // Provenance and the five v3 binding fields are cross-checked
      // (Gemini PR #16 P2): 'run-v3' requires all five valid
      // (runId/specDigest/handoffDigest/baseCommit/headCommit, commits
      // explicit-nullable); 'legacy-v1' or absent provenance (pins
      // written before PR #16) requires all five absent — a partial
      // or stray binding must not mint a v3-bound pin on import, and
      // a legacy pin must not smuggle v3 identity. 'full' binding
      // likewise only exists on a complete run-v3 pin.
      const pinRunOk =
        !isRecord(value) ||
        (((value.provenance === 'run-v3' &&
            isRunId(value.runId) &&
            isDigest(value.specDigest) &&
            isDigest(value.handoffDigest) &&
            isNullableCommit(value.baseCommit) &&
            isNullableCommit(value.headCommit)) ||
            ((value.provenance === undefined ||
              value.provenance === 'legacy-v1') &&
              value.runId === undefined &&
              value.specDigest === undefined &&
              value.handoffDigest === undefined &&
              value.baseCommit === undefined &&
              value.headCommit === undefined &&
              value.binding !== 'full')) &&
          (value.repositoryId === undefined ||
            value.repositoryId === null ||
            (typeof value.repositoryId === 'string' &&
              value.repositoryId.trim().length > 0)) &&
          (value.binding === undefined ||
            value.binding === 'full' ||
            value.binding === 'partial') &&
          // Pin v2 provenance/version cross-check (Dot PR #17 P2):
          // schemaVersion must agree with provenance, pathVerification
          // must be a known value, and a 'full' claim on a v2 pin
          // requires complete path verification. Absent fields are
          // pre-v2 pins: accepted for compat (readable/importable),
          // but a stored 'full' claim without pathVerification is
          // NOT honored as full — evidenceLabel shows it as
          // historical/partial until a recheck records 'complete'.
          (value.pinVersion === undefined || value.pinVersion === 2) &&
          (value.schemaVersion === undefined ||
            (value.schemaVersion === 3 && value.provenance === 'run-v3') ||
            (value.schemaVersion === 1 &&
              value.provenance === 'legacy-v1')) &&
          (value.pathVerification === undefined ||
            ['complete', 'count-only', 'unchecked', 'unavailable', 'mismatch']
              .includes(value.pathVerification as string)) &&
          (value.pinVersion !== 2 ||
            value.binding !== 'full' ||
            value.pathVerification === 'complete'))
      if (value !== null &&
        (!isRecord(value) ||
          !['project', 'ctxId', 'resultId', 'repoId', 'branch', 'head', 'observedAt']
            .every((f) => typeof value[f] === 'string') ||
          !isStringArray(value.changedPaths) ||
          !pinRunOk))
        fail(`${key} must be null or a complete evidence pin.`)
      break
    }
    case 'handoff-run':
      if (value !== null && !isExportedRunHistory(value))
        fail(
          `${key} must be null or a valid export binding with optional priorSpecs for distinct specifications.`,
        )
      break
    case 'handoff-write-holds':
      if (!Array.isArray(value) || !value.every((hold) => isRecord(hold) &&
        isRunId(hold.attemptId) && typeof hold.ctxId === 'string' && /^ctx-[0-9a-f]{8}$/.test(hold.ctxId) &&
        isDigest(hold.specDigest) &&
        (hold.exportGeneration === undefined || isExportGeneration(hold.exportGeneration)) &&
        (hold.repositoryId === null ? isExportGeneration(hold.exportGeneration) :
          typeof hold.repositoryId === 'string' && hold.repositoryId.length > 0)) ||
        new Set(value.map((hold) => hold.attemptId)).size !== value.length)
        fail(`${key} must contain distinct unresolved export attempts with valid spec and transport identities.`)
      break
    case 'handoff-ctx':
      if (value === null || value === '') break
      if (typeof value !== 'string' || !/^ctx-[0-9a-f]{8}$/.test(value))
        fail(`${key} must be empty or a ctx id like ctx-0123abcd.`)
      break
    case 'treatment-notes':
      checkRows(key, value, ['id', 'title', 'note', 'date'])
      break
    default:
      if (base.startsWith('chat-')) {
        if (!Array.isArray(value) || !value.every((m) =>
          isRecord(m) && typeof m.id === 'string' &&
          ['user', 'agent'].includes(m.role as string) &&
          typeof m.text === 'string' && typeof m.time === 'string' &&
          (m.list === undefined || isStringArray(m.list)) &&
          (m.followup === undefined || typeof m.followup === 'string')))
          fail(`${key} must be an array of messages with id, role, text and time.`)
      }
  }
}

/**
 * Shape check for one stored entry, reusing the import parser's
 * per-base validation. Migration, collect, and useStored run every
 * legacy/canonical value through this before adopting it, so a
 * cross-type collision can never freeze invalid state (Dot P2-01).
 * Unknown bases are invalid: they are not exportable state.
 */
export function isValidStoredEntry(base: string, value: unknown): boolean {
  if (!isValidBase(base) && !(GLOBAL_KEYS as readonly string[]).includes(base))
    return false
  try {
    checkEntry(base, base, value)
    return true
  } catch {
    return false
  }
}

/**
 * Default value for a base whose stored entry is shape-incompatible
 * with it (the raw value belongs to a colliding claimant). Every
 * default passes isValidStoredEntry; fresh objects on each call.
 */
export function defaultStoredEntry(base: string): unknown {
  switch (base) {
    case 'schema-version':
      return SCHEMA_VERSION
    case 'stage-v2':
      return 0
    case 'product-plan':
      return { overview: '', requirements: [], flows: [], scope: [], criteria: [] }
    case 'design':
      return { accent: '#7250d5', typography: 'Modern', headline: '' }
    case 'branches':
      return ['main']
    case 'branch':
      return 'main'
    case 'branch-snapshots':
      return {}
    case 'preflight':
      return {}
    case 'test-fix':
    case 'published':
      return false
    case 'environment':
      return 'Production'
    case 'planning-view':
      return 'map'
    case 'task-view':
      return 'board'
    case 'imported-result':
    case 'evidence-strict':
    case 'evidence-pin':
    case 'handoff-run':
    case 'manual-check-attestations':
      return null
    case 'screen':
    case 'task-plan-version':
    case 'handoff-ctx':
    case 'coding-agent':
      return ''
    default:
      // approved-v2, plan-stage-review, task-board, screens, notes,
      // tasks, tests, releases, diagrams, appointments,
      // environment-vars, tech-stack, treatment-notes, chat-*.
      return []
  }
}

export function parseProjectSnapshot(text: string): ProjectSnapshot {
  if (new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES)
    fail('Snapshot file is larger than 5 MB and cannot be imported.')
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    fail('Snapshot file is not valid JSON.')
  }
  if (!isRecord(data)) fail('Snapshot must be a JSON object.')
  if (data.app !== SNAPSHOT_APP)
    fail('This file is not a bikinpakeai project snapshot.')
  if (data.schemaVersion !== SCHEMA_VERSION)
    fail(
      `Unsupported snapshot schema version ${String(data.schemaVersion)}; this build imports version ${SCHEMA_VERSION}.`,
    )
  if (!isRecord(data.project) || typeof data.project.name !== 'string' ||
    !data.project.name.trim() || data.project.name.trim().length > 50)
    fail('Snapshot project.name must be a non-empty string of 50 characters or fewer.')
  if (!['blank', 'clinic'].includes(data.project.template as string))
    fail('Snapshot project.template must be "blank" or "clinic".')
  if (
    typeof data.exportedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(data.exportedAt) ||
    Number.isNaN(Date.parse(data.exportedAt))
  )
    fail('Snapshot exportedAt must be an ISO 8601 date-time string.')
  if (!isRecord(data.state)) fail('Snapshot state must be an object.')
  const name = (data.project.name as string).trim()
  // Normalize to canonical keys: snapshots exported before PR #7 carry
  // legacy `<base>-<project>` keys and must still import; new exports
  // carry canonical keys. Both spellings of one entry in a single file
  // is ambiguous and rejected. Global keys win over suffix stripping: a
  // project named "vars" must not turn the global "environment-vars"
  // into its `environment` entry.
  const state: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data.state)) {
    const canonical = canonicalStateKey(key, name)
    if (canonical === null)
      fail(`Snapshot contains an unexpected state key "${key}" for project "${name}".`)
    if (Object.prototype.hasOwnProperty.call(state, canonical))
      fail(`Snapshot contains duplicate state for "${canonical}" (key "${key}").`)
    const base = (GLOBAL_KEYS as readonly string[]).includes(canonical)
      ? canonical
      : parseProjectKey(canonical)!.base
    checkEntry(base, key, value)
    state[canonical] = value
  }
  // Compat: a pre-PR#7 snapshot of a project named "vars" could not
  // represent both the global `environment-vars` rows and its own
  // `environment` entry — they were the same key, and the rows won.
  // Default the lost environment instead of rejecting the old file.
  if (
    !Object.prototype.hasOwnProperty.call(state, projectKey('environment', name)) &&
    legacyProjectKey('environment', name) === 'environment-vars' &&
    Object.prototype.hasOwnProperty.call(state, 'environment-vars')
  )
    state[projectKey('environment', name)] = 'Production'
  // A v1 snapshot is a complete project, not a patch: every key the app
  // materializes on export must be present. Without this, state:{} would
  // "import" successfully and replace (delete) the existing project.
  const missing = REQUIRED_STATE_BASES.filter(
    (base) =>
      !Object.prototype.hasOwnProperty.call(state, projectKey(base, name)),
  )
  if (missing.length)
    fail(
      `Snapshot is missing required project state: ${missing.join(', ')} (for project "${name}").`,
    )
  return {
    app: SNAPSHOT_APP,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: data.exportedAt,
    project: { name, template: data.project.template as ProjectTemplate },
    state,
  }
}

/** Cache hydration treats the stored bridge pin as historical evidence. */
export function restoredEvidencePin(pin: unknown): unknown {
  if (!isRecord(pin)) return pin
  const { pathVerification: _dropped, ...rest } = pin
  return { ...rest, binding: 'partial' }
}

/**
 * Write a validated snapshot into storage and register the project.
 * Existing entries for the same project are replaced wholesale so stale
 * keys from a previous incarnation cannot leak into the import. An
 * omitted entry whose legacy copy must be retained for another
 * colliding claimant gets a tombstone marker (P2-02) so the deleted
 * state cannot resurrect through the legacy fallback.
 */
export function applyProjectSnapshot(
  storage: StorageLike,
  snapshot: ProjectSnapshot,
): void {
  const { name, template } = snapshot.project
  // Normalize defensively (parseProjectSnapshot already does): legacy
  // keys become canonical, canonical wins over a legacy duplicate, and
  // foreign keys are refused rather than written to storage.
  const state: Record<string, unknown> = {}
  for (const pass of ['legacy', 'canonical'] as const)
    for (const [key, value] of Object.entries(snapshot.state)) {
      const canonical = canonicalStateKey(key, name)
      if (canonical === null)
        throw new SnapshotError(
          `Snapshot contains an unexpected state key "${key}" for project "${name}".`,
        )
      if ((key === canonical) === (pass === 'canonical')) state[canonical] = value
    }
  // Freshness after restore (PR #21): a snapshot is historical state,
  // not a live bridge observation. A restored evidence pin must not
  // present as fresh/full session evidence — downgrade its stored
  // claim to partial with no recorded path verification, exactly
  // like a pre-PR#17 pin. It stays readable as history (and strict
  // mode still gates release); only a live bridge recheck against
  // the observed run diff re-earns 'complete'/full. Verification
  // records and GitHub observations are session-only and are never
  // in a snapshot at all, so they cannot resurrect either.
  const pinKey = projectKey('evidence-pin', name)
  if (Object.prototype.hasOwnProperty.call(state, pinKey)) state[pinKey] = restoredEvidencePin(state[pinKey])
  // Deletion markers (Dot P2-02): an omitted entry whose legacy copy is
  // retained for another colliding claimant would otherwise resurrect
  // through migration/fallback/collect. Record a tombstone for it
  // instead of deleting the other claimant's only copy. An included
  // entry clears any earlier tombstone. Globals are never tombstoned:
  // an import omitting a global deliberately leaves it in place.
  const tombstonesToWrite: string[] = []
  const tombstonesToRemove: string[] = []
  for (const base of [...PROJECT_KEY_BASES, ...CHAT_BASES]) {
    const marker = `${PREFIX}${tombstoneKey(base, name)}`
    if (Object.prototype.hasOwnProperty.call(state, projectKey(base, name))) {
      if (storage.getItem(marker) !== null) tombstonesToRemove.push(marker)
      continue
    }
    const legacy = legacyProjectKey(base, name)
    if (isGlobalStorageKey(legacy)) continue
    if (
      storage.getItem(`${PREFIX}${legacy}`) !== null &&
      !legacyKeyReleasable(storage, legacy, base, name)
    )
      tombstonesToWrite.push(marker)
  }
  // Back up every entry we may touch so a mid-write failure (e.g.
  // QuotaExceededError) rolls back instead of leaving a half-replaced
  // project behind.
  const backup = new Map<string, string | null>()
  const remember = (full: string) => {
    if (!backup.has(full)) backup.set(full, storage.getItem(full))
  }
  const stale: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const full = storage.key(i)
    if (!full?.startsWith(PREFIX)) continue
    const key = full.slice(PREFIX.length)
    const canonical = canonicalStateKey(key, name)
    if (canonical !== null) {
      remember(full)
      // Workspace-global keys are never pruned by an import; only this
      // project's own stale entries are replaced wholesale. A legacy
      // entry is pruned (stale or superseded by the imported canonical
      // entry) only when every other colliding claimant is resolved by
      // validity (parseable shape-valid canonical entry or valid
      // tombstone) — a corrupt canonical entry still needs this legacy
      // copy, so it stays until that project can repair from it.
      const isGlobal = (GLOBAL_KEYS as readonly string[]).includes(key)
      if (isGlobal) continue
      if (key === canonical) {
        if (!Object.prototype.hasOwnProperty.call(state, key)) stale.push(full)
      } else if (
        legacyKeyReleasable(storage, key, parseProjectKey(canonical)!.base, name)
      ) {
        stale.push(full)
      }
    }
  }
  for (const key of Object.keys(state)) remember(`${PREFIX}${key}`)
  for (const full of [...tombstonesToWrite, ...tombstonesToRemove]) remember(full)
  for (const key of ['projects', 'project-templates', 'active-project'])
    remember(`${PREFIX}${key}`)
  remember(schemaVersionKey(name))

  try {
    for (const full of stale) storage.removeItem(full)
    for (const [key, value] of Object.entries(state))
      storage.setItem(`${PREFIX}${key}`, JSON.stringify(value))
    for (const full of tombstonesToWrite) storage.setItem(full, JSON.stringify(true))
    for (const full of tombstonesToRemove) storage.removeItem(full)
    storage.setItem(schemaVersionKey(name), JSON.stringify(SCHEMA_VERSION))

    const readJson = <T>(key: string, fallback: T): T => {
      try {
        const raw = storage.getItem(`${PREFIX}${key}`)
        return raw ? (JSON.parse(raw) as T) : fallback
      } catch {
        return fallback
      }
    }
    const projects = readJson<string[]>('projects', [])
    if (!projects.includes(name))
      storage.setItem(`${PREFIX}projects`, JSON.stringify([...projects, name]))
    const templates = readJson<Record<string, ProjectTemplate>>('project-templates', {})
    storage.setItem(
      `${PREFIX}project-templates`,
      JSON.stringify({ ...templates, [name]: template }),
    )
    storage.setItem(`${PREFIX}active-project`, JSON.stringify(name))
  } catch (error) {
    // Rollback under quota pressure: delete EVERY touched key first —
    // including keys whose old value we are about to restore. Restoring
    // in place can fail when a newly written value is larger than the
    // old one (the enlarged entry still occupies quota while its
    // neighbour is being restored). Deleting all touched keys first
    // returns total usage to at most the pre-import footprint, so the
    // old values fit again.
    for (const full of backup.keys()) {
      try { storage.removeItem(full) } catch { /* verified below */ }
    }
    for (const [full, value] of backup)
      if (value !== null) {
        try { storage.setItem(full, value) } catch { /* verified below */ }
      }
    // Verify, never assume: only claim restoration that actually holds.
    const unrestored: string[] = []
    for (const [full, value] of backup) {
      let current: string | null
      try {
        current = storage.getItem(full)
      } catch {
        current = undefined as unknown as null
      }
      if (current !== value) unrestored.push(full.slice(PREFIX.length))
    }
    const cause = error instanceof Error ? error.message : 'unknown error'
    if (unrestored.length)
      throw new SnapshotError(
        `Import failed while writing to browser storage (${cause}) and rollback could not restore: ${unrestored.join(', ')}. Those entries may be missing or incomplete — re-import from a snapshot file to recover.`,
      )
    throw new SnapshotError(
      `Import failed while writing to browser storage (${cause}); existing project data was restored and verified.`,
    )
  }
}

/** True when importing this snapshot would replace an existing project. */
export function snapshotOverwritesProject(
  storage: StorageLike,
  snapshot: ProjectSnapshot,
): boolean {
  try {
    const raw = storage.getItem(`${PREFIX}projects`)
    const projects = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(projects) && projects.includes(snapshot.project.name)
  } catch {
    return false
  }
}

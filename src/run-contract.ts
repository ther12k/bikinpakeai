// Run contract v3 primitives (M3 PR #16, docs/HANDOFF-CONTRACT.md).
//
// v1 identified only the specification (ctxId, a 32-bit FNV fingerprint).
// v3 additionally binds one execution attempt: a unique runId, the
// project/repository it was exported for, SHA-256 digests of the spec
// and of the exact handoff content, and the base/head commits the run
// started from / ended at. Digests are computed synchronously with the
// pure-TS SHA-256 below so buildHandoff/validators stay sync in the
// browser, in Bun tests, and in the bridge without async crypto.
//
// There is no contract v2: schemaVersion 2 is the project snapshot /
// store schema (docs/PROJECT-SCHEMA-V2.md), never a handoff/result
// version. Validators reject it explicitly instead of guessing.

/** Where a result's identity comes from. Legacy v1 results are never
 * upgraded: missing run identity stays missing, it is not fabricated. */
export type RunProvenance = 'run-v3' | 'legacy-v1'

/** Run binding carried by a v3 handoff (exported by bikinpakeai). */
export type HandoffRunBinding = {
  /** Unique per export, immutable: `run-<uuid>`. */
  runId: string
  /** Project identity; the slug id for now (matches handoff project.id). */
  projectId: string
  /** Bridge-observed repository identity when known, else null. */
  repositoryId: string | null
  /** `sha256:<hex>` of the canonical spec (same spec object ctxId hashes). */
  specDigest: string
  /** `sha256:<hex>` of the canonical handoff content, excluding
   * `exportedAt` and this field itself. */
  handoffDigest: string
  /** Commit the run starts from when observed (bridge HEAD), else null.
   * Null is explicit: unknown or a brand-new repository. */
  baseCommit: string | null
  /** ISO 8601 export instant of this run. */
  createdAt: string
}

/** Run binding echoed by a v3 result (written by the agent). The agent
 * copies runId/specDigest/handoffDigest/baseCommit from the handoff and
 * reports the headCommit it produced (null when uncommitted). */
export type ResultRunBinding = {
  runId: string
  specDigest: string
  handoffDigest: string
  baseCommit: string | null
  headCommit: string | null
}

/** An exported run binding, persisted per project so an
 * imported v3 result can be checked against the exact export it claims
 * to answer, not just against the current spec. `repositoryId` is the
 * bridge-observed repository identity at export (explicit null when
 * the bridge was not connected); it is optional only so records written
 * before it was persisted stay readable — new records always set it. */
export type ExportedRunRecord = {
  ctxId: string
  runId: string
  specDigest: string
  handoffDigest: string
  baseCommit: string | null
  repositoryId?: string | null
  /** Export instant of the run (handoff run.createdAt). Persisted so a
   * companion export (copy prompt / handoff.md / handoff.json) of the
   * same unchanged binding reproduces the identical handoff — same
   * runId AND handoffDigest — instead of minting a conflicting run
   * (Gemini PR #16 P3). Optional only so records written before it was
   * persisted stay readable; such a record cannot be reproduced
   * byte-identically, so the next export mints a fresh run once. */
  createdAt?: string
  exportGeneration?: number
  /** Confirmed delivery mechanism; absent on legacy bindings. */
  settlement?: 'repo-write' | 'download' | 'clipboard'
  /** Exact same-spec runs this binding replaced, not a cross-origin clock. */
  supersededRunIds?: readonly string[]
}

/** `handoff-run` keeps the latest export at the top level for legacy
 * backups, plus the latest binding for each other spec. */
export type ExportedRunHistory = ExportedRunRecord & {
  priorSpecs?: readonly ExportedRunRecord[]
  /** Durable receipts independent of the latest delivery/transport. */
  settledHolds?: readonly SettledHandoffWriteHold[]
}

const runSpecKey = (run: ExportedRunRecord) => `${run.ctxId}:${run.specDigest}`

export type HandoffWriteHold = Pick<ExportedRunRecord, 'ctxId' | 'specDigest'> & {
  attemptId: string
  repositoryId: string | null
  exportGeneration?: number
  /** Compatibility marker from when older holds had a restore fallback. */
  receiptRequired?: true
}

type SettledHandoffWriteHold = HandoffWriteHold & {
  deliveryGeneration: number
  transport: NonNullable<ExportedRunRecord['settlement']>
}

const supportsHold = (run: ExportedRunRecord, hold: HandoffWriteHold) =>
  run.ctxId === hold.ctxId && run.specDigest === hold.specDigest && (hold.repositoryId === null
    ? run.settlement === 'download' || run.settlement === 'clipboard'
    : run.settlement === 'repo-write' && run.repositoryId === hold.repositoryId)

/** Order within a live reservation; not settlement proof on restore. */
export function exportSettlesHold(run: ExportedRunRecord, hold: HandoffWriteHold): boolean {
  return isExportGeneration(hold.exportGeneration) && isExportGeneration(run.exportGeneration) &&
    run.exportGeneration > hold.exportGeneration && supportsHold(run, hold)
}

export const holdIdentity = (hold: HandoffWriteHold) =>
  JSON.stringify([hold.attemptId, hold.ctxId, hold.specDigest, hold.repositoryId, hold.exportGeneration])

export function mergeSettledHolds(...histories: (ExportedRunHistory | null | undefined)[]): SettledHandoffWriteHold[] {
  const receipts = new Map<string, SettledHandoffWriteHold>()
  for (const history of histories) {
    for (const receipt of history?.settledHolds ?? []) {
      const key = holdIdentity(receipt)
      if (!receipts.has(key)) receipts.set(key, receipt)
    }
  }
  return [...receipts.values()]
}

/** Called only after confirmed delivery. A captured reservation proves the
 * exact attempt, or proves an older hold was present before a new delivery.
 * Store the receipt before removing any hold; a generation alone cannot
 * prove order across origins or for an old unnumbered hold. */
export function recordHoldSettlement(
  history: ExportedRunHistory,
  confirmed: ExportedRunRecord,
  holds: readonly HandoffWriteHold[],
  observed: readonly HandoffWriteHold[],
  attemptId?: string,
  superseded = false,
): ExportedRunHistory {
  const { exportGeneration, settlement } = confirmed
  if (!isExportGeneration(exportGeneration) || !settlement) return history
  const seen = new Set(observed.map(holdIdentity))
  // A newer companion may own history without changing the execution.
  // The completed write still covers the older holds it actually saw.
  const current = selectExportedRun(history, confirmed.ctxId, confirmed.specDigest)
  const sameRun = current.status === 'active' && sameExportBinding(current.run, confirmed)
  const settledHolds = holds.filter((hold) => seen.has(holdIdentity(hold)) && supportsHold(confirmed, hold) &&
    (hold.attemptId === attemptId || ((!superseded || sameRun) &&
      (hold.exportGeneration === undefined || exportSettlesHold(confirmed, hold)))))
    .map((hold) => ({ ...hold, deliveryGeneration: exportGeneration, transport: settlement }))
  if (!settledHolds.length) return history
  return { ...history, settledHolds: mergeSettledHolds(history, { ...history, settledHolds }) }
}

export const hasHandoffWriteHold = (
  holds: readonly HandoffWriteHold[],
  ctxId: string,
  specDigest: string,
) => holds.some((hold) => hold.ctxId === ctxId || hold.specDigest === specDigest)

export function recordExportedRun(
  history: ExportedRunHistory | null,
  run: ExportedRunRecord,
  promote = true,
): ExportedRunHistory {
  if (!history) return run
  const { priorSpecs = [], settledHolds, ...latest } = history
  const key = runSpecKey(run)
  const records = [latest, ...priorSpecs]
  const previous = records.find((record) => runSpecKey(record) === key)
  const ancestors = previous ? [
    ...(previous.supersededRunIds ?? []), ...(previous.runId !== run.runId ? [previous.runId] : []),
  ] : []
  if (ancestors.length) run = { ...run, supersededRunIds: ancestors }
  const otherSpecs = records.filter((record) => runSpecKey(record) !== key)
  const receipts = settledHolds?.length ? { settledHolds } : {}
  if (!promote && runSpecKey(latest) !== key)
    return { ...latest, ...receipts, priorSpecs: [run, ...priorSpecs.filter((record) => runSpecKey(record) !== key)] }
  return { ...run, ...receipts, ...(otherSpecs.length ? { priorSpecs: otherSpecs } : {}) }
}

export function historyRecords(history: ExportedRunHistory | null | undefined): ExportedRunRecord[] {
  if (!history) return []
  const { priorSpecs = [], settledHolds: _receipts, ...latest } = history
  return [latest, ...priorSpecs]
}

export function nextExportGeneration(history: ExportedRunHistory | null, holds: readonly HandoffWriteHold[]): number {
  return [...historyRecords(history), ...holds].reduce((max, record) => Math.max(max, record.exportGeneration ?? 0), 0) + 1
}

export function exportGenerationPosition(history: ExportedRunHistory | null, run: ExportedRunRecord, generation: number) {
  if (historyRecords(history).some((record) => runSpecKey(record) === runSpecKey(run) &&
    ((record.exportGeneration ?? 0) >= generation || record.supersededRunIds?.includes(run.runId))))
    return 'superseded'
  return generation < (history?.exportGeneration ?? 0) ? 'historical' : 'latest'
}

export const isExportGeneration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** Persisted record for one exact export. The repository identity the
 * handoff was exported against is part of the record: without it, a
 * later repo observation could not be checked against the export. */
export const exportedRunRecordOf = (handoff: {
  ctxId: string
  run: HandoffRunBinding
}): ExportedRunRecord => ({
  ctxId: handoff.ctxId,
  runId: handoff.run.runId,
  specDigest: handoff.run.specDigest,
  handoffDigest: handoff.run.handoffDigest,
  baseCommit: handoff.run.baseCommit,
  repositoryId: handoff.run.repositoryId,
  createdAt: handoff.run.createdAt,
})

/** Match both spec identifiers. A partial match cannot act as either
 * an active export or unrelated history: it blocks evidence until re-export. */
export function selectExportedRun(
  history: ExportedRunHistory | null | undefined,
  currentCtxId: string,
  currentSpecDigest?: string,
): { status: 'absent' | 'unrelated'; run: null } | { status: 'inconsistent' | 'active'; run: ExportedRunRecord } {
  if (!history) return { status: 'absent', run: null }
  for (const run of [history, ...(history.priorSpecs ?? [])]) {
    const ctxMatches = run.ctxId === currentCtxId
    const digestMatches = currentSpecDigest === undefined ? ctxMatches : run.specDigest === currentSpecDigest
    if (ctxMatches || digestMatches)
      return { status: ctxMatches && digestMatches ? 'active' : 'inconsistent', run }
  }
  return { status: 'unrelated', run: null }
}

export const sameExportBinding = (a: ExportedRunRecord, b: ExportedRunRecord) =>
  a.ctxId === b.ctxId && a.specDigest === b.specDigest && a.runId === b.runId &&
  a.handoffDigest === b.handoffDigest && a.baseCommit === b.baseCommit && a.repositoryId === b.repositoryId

export const exportedRunStatus = (
  history: ExportedRunHistory | null | undefined,
  currentCtxId: string,
  currentSpecDigest?: string,
) => selectExportedRun(history, currentCtxId, currentSpecDigest).status

export function activeExportedRun(
  history: ExportedRunHistory | null | undefined,
  currentCtxId: string,
  currentSpecDigest?: string,
): ExportedRunRecord | null {
  const { status, run } = selectExportedRun(history, currentCtxId, currentSpecDigest)
  return status === 'active' ? run : null
}

export const RUN_ID_RE =
  /^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/
export const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i

export const isRunId = (v: unknown): v is string =>
  typeof v === 'string' && RUN_ID_RE.test(v)
export const isDigest = (v: unknown): v is string =>
  typeof v === 'string' && DIGEST_RE.test(v)
export const isCommitSha = (v: unknown): v is string =>
  typeof v === 'string' && COMMIT_SHA_RE.test(v)
/** Explicit null (unknown / new repo / uncommitted) or a 7-40 hex sha.
 * `undefined` (field absent) is NOT valid: v3 states it explicitly. */
export const isNullableCommit = (v: unknown): v is string | null =>
  v === null || isCommitSha(v)

/** Short SHAs from agents match a full commit only as a >=7-char prefix. */
export const commitMatchesHead = (sha: string, head: string) =>
  sha.length >= 7 &&
  /^[0-9a-f]+$/i.test(sha) &&
  head.toLowerCase().startsWith(sha.toLowerCase())

/** Same commit, allowing one side to be a >=7-char prefix of the other. */
export const sameCommit = (a: string, b: string) =>
  commitMatchesHead(a, b) || commitMatchesHead(b, a)

export const runProvenanceOf = (result: {
  schemaVersion: number
}): RunProvenance => (result.schemaVersion === 3 ? 'run-v3' : 'legacy-v1')

/** Short display form: `run-12345678` (prefix + first uuid group). */
export const shortRunId = (runId: string): string => runId.slice(0, 12)

export function generateRunId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `run-${uuid}`
  // Fallback for environments without randomUUID: format 16 random
  // bytes as a version-4-shaped uuid. Uniqueness, not secrecy, matters.
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `run-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Canonical JSON: object keys sorted recursively, array order kept,
 * JSON.stringify scalar/undefined semantics. Two structurally equal
 * values canonicalize identically regardless of key insertion order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(',')}}`
  }
  // JSON.stringify(undefined/function/symbol) is undefined; in arrays
  // JSON renders those as null, and digests only cover JSON data.
  return JSON.stringify(value) ?? 'null'
}

// --- Pure-TS SHA-256 (FIPS 180-4), synchronous ---

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

/** SHA-256 of the UTF-8 encoding of `text`, lowercase hex. */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  // 64-bit big-endian bit length; inputs here are far below 2^32 bits,
  // but write both words so the padding stays correct regardless.
  view.setUint32(paddedLength - 4, bitLength >>> 0)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000))

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Uint32Array(64)
  for (let block = 0; block < paddedLength; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const sum1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + ch + SHA256_K[i] + w[i]) | 0
      const sum0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + maj) | 0
      h = g; g = f; f = e; e = (d + temp1) | 0
      d = c; c = b; b = a; a = (temp1 + temp2) | 0
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((h) => (h >>> 0).toString(16).padStart(8, '0'))
    .join('')
}

/** `sha256:<hex>` digest of a value's canonical JSON. */
export const digestOf = (value: unknown): string =>
  `sha256:${sha256Hex(canonicalJson(value))}`

/** Shape check for a persisted exported-run record (snapshot import and
 * stored-state adoption run untrusted values through this). */
export function isExportedRunRecord(
  value: unknown,
): value is ExportedRunRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const record = value as Record<string, unknown>
  return (
    typeof record.ctxId === 'string' &&
    /^ctx-[0-9a-f]{8}$/.test(record.ctxId) &&
    isRunId(record.runId) &&
    isDigest(record.specDigest) &&
    isDigest(record.handoffDigest) &&
    isNullableCommit(record.baseCommit) &&
    (record.exportGeneration === undefined || isExportGeneration(record.exportGeneration)) &&
    (record.supersededRunIds === undefined || (Array.isArray(record.supersededRunIds) &&
      record.supersededRunIds.every((id) => isRunId(id) && id !== record.runId) &&
      new Set(record.supersededRunIds).size === record.supersededRunIds.length)) &&
    (record.settlement === undefined || (isExportGeneration(record.exportGeneration) && (
      record.settlement === 'download' || record.settlement === 'clipboard' ||
      (record.settlement === 'repo-write' && typeof record.repositoryId === 'string' && record.repositoryId.trim().length > 0)
    ))) &&
    // Optional for records written before repositoryId was persisted;
    // when present it must be explicit null or a non-empty identity.
    (record.repositoryId === undefined ||
      record.repositoryId === null ||
      (typeof record.repositoryId === 'string' &&
        record.repositoryId.trim().length > 0)) &&
    // Optional for records written before createdAt was persisted;
    // when present it must be a strict ISO date-time (same shape
    // validateHandoff requires of run.createdAt).
    (record.createdAt === undefined ||
      (typeof record.createdAt === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
          record.createdAt,
        ) &&
        !Number.isNaN(Date.parse(record.createdAt))))
  )
}

export function isHandoffWriteHold(value: unknown): value is HandoffWriteHold {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const hold = value as Record<string, unknown>
  return isRunId(hold.attemptId) && typeof hold.ctxId === 'string' && /^ctx-[0-9a-f]{8}$/.test(hold.ctxId) &&
    isDigest(hold.specDigest) && (hold.exportGeneration === undefined || isExportGeneration(hold.exportGeneration)) &&
    (hold.receiptRequired === undefined || (hold.receiptRequired === true && isExportGeneration(hold.exportGeneration))) &&
    (hold.repositoryId === null ? isExportGeneration(hold.exportGeneration) :
      typeof hold.repositoryId === 'string' && hold.repositoryId.length > 0)
}

function isSettledHold(value: unknown): value is SettledHandoffWriteHold {
  if (!isHandoffWriteHold(value)) return false
  const { deliveryGeneration, transport } = value as HandoffWriteHold & { deliveryGeneration?: unknown; transport?: unknown }
  return isExportGeneration(deliveryGeneration) && deliveryGeneration >= (value.exportGeneration ?? 1) &&
    (value.repositoryId === null ? transport === 'clipboard' ||
      (transport === 'download' && deliveryGeneration > (value.exportGeneration ?? 0)) : transport === 'repo-write')
}

export function isExportedRunHistory(value: unknown): value is ExportedRunHistory {
  if (!isExportedRunRecord(value)) return false
  const { priorSpecs, settledHolds } = value as ExportedRunRecord & { priorSpecs?: unknown; settledHolds?: unknown }
  if (settledHolds !== undefined && (!Array.isArray(settledHolds) || !settledHolds.every(isSettledHold) ||
    new Set(settledHolds.map(holdIdentity)).size !== settledHolds.length)) return false
  if (priorSpecs === undefined) return true
  if (!Array.isArray(priorSpecs)) return false
  const seen = new Set([runSpecKey(value)])
  for (const run of priorSpecs) {
    if (!isExportedRunRecord(run) || 'priorSpecs' in run || 'settledHolds' in run) return false
    const key = runSpecKey(run)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}

import { useCallback, useSyncExternalStore, type SetStateAction } from 'react'
import {
  STORAGE_PREFIX,
  legacyFallbackKey,
  parseProjectKey,
  pendingSyncKey,
  storedWriteProject,
  tombstoneKeyFor,
} from './storage-keys'
// project-snapshot imports only the ProjectTemplate *type* from this
// module, so this runtime import creates no cycle.
import {
  GLOBAL_KEYS,
  isValidStoredEntry,
  isValidTombstoneRaw,
} from './project-snapshot'
import {
  House,
  CalendarDays,
  CircleCheck,
  UserRound,
  PanelsTopLeft,
  LayoutDashboard,
  ContactRound,
  ClipboardList,
  PanelTop,
} from 'lucide-react'

export const stages = [
  'Planning',
  'Tasks',
  'Design',
  'Development',
  'Testing',
  'Deploy',
] as const
export type Stage = (typeof stages)[number]
export type Device = 'Desktop' | 'Tablet' | 'Mobile'
export type ProjectTemplate = 'blank' | 'clinic'
export type ScreenKind =
  | 'home'
  | 'booking'
  | 'success'
  | 'login'
  | 'patient'
  | 'admin'
  | 'detail'
  | 'treatment'
  | 'custom'
export type Screen = {
  id: string
  name: string
  kind: ScreenKind
  /**
   * Design-starter provenance (see design-starters.ts): set together on
   * screens copied from a starter, absent on clinic/custom screens.
   * Optional so pre-starter stored state and snapshots stay valid.
   */
  starter?: string
  variant?: string
}
export const initialScreens: Screen[] = [
  { id: 'home', name: 'Landing / Home', kind: 'home' },
  { id: 'booking', name: 'Book Appointment', kind: 'booking' },
  { id: 'success', name: 'Booking Success', kind: 'success' },
  { id: 'login', name: 'Login / Register', kind: 'login' },
  { id: 'patient', name: 'Patient Dashboard', kind: 'patient' },
  { id: 'admin', name: 'Admin Dashboard', kind: 'admin' },
  { id: 'detail', name: 'Patient Details', kind: 'detail' },
  { id: 'treatment', name: 'Treatment Record', kind: 'treatment' },
]
export function createInitialScreens(template: ProjectTemplate): Screen[] {
  return template === 'clinic' ? initialScreens.map((screen) => ({ ...screen })) : []
}
export const screenIcons = {
  home: House,
  booking: CalendarDays,
  success: CircleCheck,
  login: UserRound,
  patient: PanelsTopLeft,
  admin: LayoutDashboard,
  detail: ContactRound,
  treatment: ClipboardList,
  custom: PanelTop,
}
export const themes = [
  { name: 'Iris', value: '#7250d5' },
  { name: 'Ocean', value: '#3778bd' },
  { name: 'Sage', value: '#487c68' },
  { name: 'Terracotta', value: '#b66a4b' },
]
export type DesignSettings = {
  accent: string
  typography: 'Editorial' | 'Modern'
  headline: string
}
export function createInitialDesignSettings(template: ProjectTemplate): DesignSettings {
  return template === 'clinic'
    ? { accent: themes[0].value, typography: 'Editorial', headline: 'Expert care.' }
    : { accent: themes[0].value, typography: 'Modern', headline: '' }
}
export type Booking = {
  name: string
  email: string
  service: string
  date: string
  time: string
}
export type Message = {
  id: string
  role: 'user' | 'agent'
  text: string
  list?: string[]
  followup?: string
  time: string
}
export type Note = { id: string; text: string; time: string }
export const makeId = () => Math.random().toString(36).slice(2, 10)
export const nowTime = () =>
  new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
/**
 * Session store of the latest value for every useStored key, shared across
 * components. Storage writes can fail silently (quota/private browsing),
 * so the newest value may exist only in memory — in whichever component
 * edited it (e.g. environment variables in WorkflowStages). A remounting
 * component re-reads the session value instead of stale storage. Durable
 * backups read storage directly rather than mixing saved and unsaved data.
 */
const sessionStore = new Map<string, unknown>()
const storedSubscribers = new Map<string, Set<() => void>>()
const storedGenerations = new Map<string, number>()
let storedCacheRevision = 0
const cacheRefreshSubscribers = new Set<() => void>()
export const getStoredCacheRevision = () => storedCacheRevision
export function subscribeStoredCacheRefresh(notify: () => void): () => void {
  cacheRefreshSubscribers.add(notify)
  return () => { cacheRefreshSubscribers.delete(notify) }
}
const storedGeneration = (key: string) => {
  const generation = storedGenerations.get(key) ?? 0
  storedGenerations.set(key, generation)
  return generation
}
const sharedStoredRaw = new Map<string, string | null>()
const unsavedSharedKeys = new Set<string>()
// Ordinary child settings also keep a session value on write failure.
// Track failures, not all session values (many are just unedited defaults).
const unsavedSessionKeys = new Set<string>()

/** Cache recovery replaces the base of these fields without using a
 * setter. Drop the old values and fence callbacks from before recovery. */
export function invalidateStoredCache(matches: (key: string) => boolean): void {
  const keys = [...new Set([...storedGenerations.keys(), ...sessionStore.keys(), ...unsavedSharedKeys])].filter(matches)
  for (const key of keys) {
    storedGenerations.set(key, storedGeneration(key) + 1)
    sessionStore.delete(key)
    sharedStoredRaw.delete(key)
    unsavedSharedKeys.delete(key)
    unsavedSessionKeys.delete(key)
  }
  storedCacheRevision++
  cacheRefreshSubscribers.forEach((notify) => notify())
}

export function getUnsavedStoredKeys(): string[] {
  return [...new Set([...unsavedSessionKeys, ...unsavedSharedKeys])]
}
const sharedEvidenceBases = new Set([
  'handoff-run', 'handoff-write-holds', 'evidence-strict', 'imported-result', 'releases', 'preflight', 'approved-v2',
  'tasks', 'task-sources', 'manual-check-attestations', 'plan-stage-review',
])
const sharedEvidenceBase = (key: string) => {
  const base = parseProjectKey(key)?.base
  return base && sharedEvidenceBases.has(base) ? base : null
}

export function registerStoredValue(key: string, value: unknown): void {
  sessionStore.set(key, value)
}

export function getStoredSessionState(): Record<string, unknown> {
  return Object.fromEntries(sessionStore)
}

/**
 * Drop every in-memory session value (Gemini M1T2 P2). Import/reset paths
 * replace storage wholesale and reload; without this, a remount before the
 * reload (or a failed reload) would re-read stale session values that no
 * longer match storage.
 */
export function clearStoredSessionState(): void {
  sessionStore.clear()
  sharedStoredRaw.clear()
  unsavedSharedKeys.clear()
  unsavedSessionKeys.clear()
}

/**
 * Write-through hook (PR #10): project-store registers here so every
 * edit journals a pending-sync intent and syncs into IndexedDB.
 * The listener runs in two phases: 'intent' BEFORE the cache write
 * (journal first — if it throws, the cache write is aborted so boot
 * hydration can never silently overwrite an unjournaled edit; the
 * value stays in session state and the listener surfaces a notice),
 * and 'persist-failed' when the cache write itself failed after the
 * intent landed (intent kept, listener notified).
 */
export type StoredWritePhase = 'intent' | 'persist-failed'
let storedWriteListener:
  | ((key: string, phase: StoredWritePhase) => void)
  | null = null
export function setStoredWriteListener(
  listener: ((key: string, phase: StoredWritePhase) => void) | null,
): void {
  storedWriteListener = listener
}

/**
 * Resolve a stored entry on mount, extracted for regression tests.
 *
 * Read-compat: state written before PR #7 used the ambiguous
 * `<base>-<project>` spelling. A legacy value is adopted (and copied to
 * the canonical key so colliding projects diverge) only when its shape
 * is valid for this key's base (Dot P2-01) — `branch-snapshots/demo`
 * needs an object, `branch/snapshots-demo` a string, and the shared
 * legacy entry belongs to whichever claimant it fits. An incompatible
 * destination resolves to `initial` and materializes it canonically;
 * a canonical entry already poisoned by the pre-fix copy is repaired
 * the same way (a shape-valid legacy copy wins over it). The legacy
 * entry itself is never deleted here — it may be the only copy
 * another colliding project can still read; migrateStoredProject
 * removes it once every claimant is resolved. A tombstone (entry
 * deleted by an import, P2-02) blocks the legacy fallback entirely
 * and resolves to `initial` without materializing anything, unless a
 * shape-valid canonical entry exists (the user re-created it).
 * Keys with no known state shape (registry/preferences) keep the
 * plain parse-or-initial behavior.
 */
export function resolveStoredValue<T>(
  key: string,
  initial: T,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): T {
  const parsed = parseProjectKey(key)
  const base =
    parsed?.base ??
    ((GLOBAL_KEYS as readonly string[]).includes(key) ? key : null)
  const shapeValid = (value: unknown) =>
    base === null || isValidStoredEntry(base, value)
  const tryWrite = (write: () => void) => {
    try {
      write()
    } catch {
      /* Best-effort; the resolved value still loads from memory. */
    }
  }
  const parse = (raw: string): { ok: boolean; value: unknown } => {
    try {
      return { ok: true, value: JSON.parse(raw) }
    } catch {
      return { ok: false, value: undefined }
    }
  }
  try {
    const canonicalRaw = storage.getItem(`${STORAGE_PREFIX}${key}`)
    if (canonicalRaw !== null) {
      const { ok, value } = parse(canonicalRaw)
      if (ok && shapeValid(value)) return value as T
      // Poisoned/corrupt canonical: fall through to legacy repair.
    }
    const tombstone = tombstoneKeyFor(key)
    if (
      tombstone &&
      // Only a well-formed (`true`) marker is a deletion record; a
      // corrupt marker must not block recovery from the legacy copy.
      isValidTombstoneRaw(storage.getItem(`${STORAGE_PREFIX}${tombstone}`))
    ) {
      if (canonicalRaw !== null)
        tryWrite(() => storage.removeItem(`${STORAGE_PREFIX}${key}`))
      return initial
    }
    const legacy = legacyFallbackKey(key)
    const legacyRaw = legacy
      ? storage.getItem(`${STORAGE_PREFIX}${legacy}`)
      : null
    if (legacyRaw !== null) {
      const { ok, value } = parse(legacyRaw)
      if (ok && shapeValid(value)) {
        tryWrite(() => storage.setItem(`${STORAGE_PREFIX}${key}`, legacyRaw))
        return value as T
      }
      // Incompatible with this base: it is the colliding claimant's
      // value. Default here, keep the raw legacy entry for its owner.
      tryWrite(() =>
        storage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(initial)),
      )
      return initial
    }
    if (canonicalRaw !== null)
      // Poisoned canonical with no legacy copy to repair from.
      tryWrite(() =>
        storage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(initial)),
      )
    return initial
  } catch {
    return initial
  }
}

export function readSharedEvidence<T>(key: string, initial: T, storage?: Pick<Storage, 'getItem'>): { value: T } | null {
  if (!sharedEvidenceBase(key)) return null
  return readPersistedEntry(key, initial, storage, true)
}

export function readPersistedValue<T>(key: string, initial: T, storage?: Pick<Storage, 'getItem'>): { value: T } | null {
  return readPersistedEntry(key, initial, storage, false)
}

function readPersistedEntry<T>(key: string, initial: T, storage: Pick<Storage, 'getItem'> | undefined, cacheShared: boolean): { value: T } | null {
  const base = parseProjectKey(key)?.base ?? ((GLOBAL_KEYS as readonly string[]).includes(key) ? key : null)
  if (unsavedSharedKeys.has(key)) return null
  try {
    const store = storage ?? localStorage
    let raw = store.getItem(`${STORAGE_PREFIX}${key}`)
    if (raw === null) {
      const tombstone = tombstoneKeyFor(key)
      const legacy = legacyFallbackKey(key)
      if (legacy && !(tombstone && isValidTombstoneRaw(store.getItem(`${STORAGE_PREFIX}${tombstone}`))))
        raw = store.getItem(`${STORAGE_PREFIX}${legacy}`)
    }
    if (cacheShared && sharedStoredRaw.has(key) && sharedStoredRaw.get(key) === raw)
      return { value: sessionStore.get(key) as T }
    const value = raw === null ? initial : JSON.parse(raw)
    if (raw !== null && base && !isValidStoredEntry(base, value)) return null
    if (cacheShared) {
      sharedStoredRaw.set(key, raw)
      sessionStore.set(key, value)
    }
    return { value }
  } catch {
    return null
  }
}

export function readStoredValue<T>(key: string, initial: T): T {
  if (sharedEvidenceBase(key)) {
    const shared = readSharedEvidence(key, initial)
    if (shared) return shared.value
    if (sessionStore.has(key)) return sessionStore.get(key) as T
    sessionStore.set(key, initial)
    return initial
  }
  if (sessionStore.has(key)) return sessionStore.get(key) as T
  const resolved = resolveStoredValue(key, initial, localStorage)
  sessionStore.set(key, resolved)
  return resolved
}

export function updateStoredValue<T>(key: string, initial: T, update: SetStateAction<T>): boolean {
  const previous = readStoredValue(key, initial)
  const latest = { current: previous }
  return createStoredSetter(key, latest, () => {
    if (!Object.is(previous, latest.current))
      storedSubscribers.get(key)?.forEach((notify) => notify())
  }, () => localStorage)(update)
}

export function commitSharedEvidenceBatch(writes: Array<() => boolean>, keys: string[], storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): boolean {
  const before = new Map<string, string | null>()
  const remember = (key: string) => {
    if (!before.has(key)) before.set(key, storage.getItem(key))
  }
  const sessionBefore = keys.map((key) => ({
    key,
    hasValue: sessionStore.has(key),
    value: sessionStore.get(key),
    raw: sharedStoredRaw.get(key),
    unsaved: unsavedSharedKeys.has(key),
    unsavedSession: unsavedSessionKeys.has(key),
  }))
  try {
    for (const key of keys) {
      remember(`${STORAGE_PREFIX}${key}`)
      const tombstone = tombstoneKeyFor(key)
      if (tombstone) remember(`${STORAGE_PREFIX}${tombstone}`)
      const project = storedWriteProject(key, storage)
      if (project) remember(pendingSyncKey(project))
    }
  } catch { return false }
  for (const write of writes) {
    let committed = false
    try { committed = write() } catch { committed = false }
    if (committed) continue
    const matches = (key: string, raw: string | null) => {
      try { return storage.getItem(key) === raw } catch { return false }
    }
    // Release space before restoring prior entries. Leave unchanged keys
    // alone, including a key whose failed write never changed its value.
    // Journals were captured with the batch and must settle before notifying.
    const changed = [...before].filter(([key, raw]) => !matches(key, raw))
    for (const [key] of changed) {
      try { storage.removeItem(key) } catch { /* verified below */ }
    }
    for (const [key, raw] of changed) {
      if (raw === null) continue
      try { storage.setItem(key, raw) } catch { /* verified below */ }
    }
    const restored = [...before].every(([key, raw]) => matches(key, raw))
    for (const { key, hasValue, value, raw, unsaved, unsavedSession } of sessionBefore) {
      if (hasValue) sessionStore.set(key, value)
      else sessionStore.delete(key)
      if (restored && raw !== undefined) sharedStoredRaw.set(key, raw)
      else sharedStoredRaw.delete(key)
      if (!restored || unsaved) unsavedSharedKeys.add(key)
      else unsavedSharedKeys.delete(key)
      if (unsavedSession) unsavedSessionKeys.add(key)
      else unsavedSessionKeys.delete(key)
    }
    for (const key of keys) storedSubscribers.get(key)?.forEach((notify) => notify())
    return false
  }
  return true
}

export function persistSharedEvidenceBatch(writes: Array<() => boolean>, keys: string[]): boolean {
  return commitSharedEvidenceBatch(writes, keys, localStorage)
}

export function persistSharedEvidence<T>(key: string, initial: T, update: SetStateAction<T>, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): boolean {
  const previous = readSharedEvidence(key, initial, storage)
  if (!previous) return false
  const next = typeof update === 'function' ? (update as (value: T) => T)(previous.value) : update
  if (Object.is(previous.value, next)) return true
  return createStoredSetter(key, { current: previous.value }, () => {
    storedSubscribers.get(key)?.forEach((notify) => notify())
  }, () => storage, true)(() => next)
}

export function useStored<T>(key: string, initial: T) {
  const subscribe = useCallback((notify: () => void) => {
    const subscribers = storedSubscribers.get(key) ?? new Set<() => void>()
    storedSubscribers.set(key, subscribers)
    subscribers.add(notify)
    const shared = sharedEvidenceBase(key)
    const observedKeys = [key, legacyFallbackKey(key), tombstoneKeyFor(key)]
      .filter(Boolean).map((entry) => `${STORAGE_PREFIX}${entry}`)
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === null || observedKeys.includes(event.key)))
        notify()
    }
    if (shared) window.addEventListener('storage', onStorage)
    return () => {
      if (shared) window.removeEventListener('storage', onStorage)
      subscribers.delete(notify)
      if (!subscribers.size) storedSubscribers.delete(key)
    }
  }, [key])
  const value = useSyncExternalStore(subscribe, () => readStoredValue(key, initial))
  const generation = storedGeneration(key)
  const setValue = useCallback((update: SetStateAction<T>) => {
    if (generation === storedGeneration(key)) updateStoredValue(key, initial, update)
  }, [key, generation])
  return [value, setValue] as const
}

/**
 * The useStored setter itself, extracted so it can be regression-tested
 * under a throwing setItem (quota/private browsing): state, the latest
 * ref, and the shared session store must still advance to the newest
 * value even when persistence fails, unless the caller requires durable writes.
 */
export function createStoredSetter<T>(
  key: string,
  latest: { current: T },
  setState: (next: T) => void,
  storage: () => Pick<Storage, 'setItem'> &
    Partial<Pick<Storage, 'removeItem'>>,
  durableOnly = false,
) {
  const generation = storedGeneration(key)
  return (update: SetStateAction<T>) => {
    if (generation !== storedGeneration(key)) return false
    const next =
      typeof update === 'function'
        ? (update as (previous: T) => T)(latest.current)
        : update
    const shared = sharedEvidenceBase(key)
    // Journal before edit (Dot P2): intent and cache state are one
    // operation. If the intent cannot be written, abort the cache
    // write — an unjournaled cache edit could be overwritten by boot
    // hydration without a trace. Session state still advances and
    // the listener has already surfaced the failure.
    let journaled = true
    try {
      storedWriteListener?.(key, 'intent')
    } catch {
      journaled = false
    }
    let persisted = false
    if (journaled) {
      // Commit before navigating: a preview screen may unmount in the same event.
      try {
        const store = storage()
        const raw = JSON.stringify(next)
        store.setItem(`${STORAGE_PREFIX}${key}`, raw)
        persisted = true
        // The value exists again: clear any import tombstone (P2-02).
        // Only after a successful persist — if the write failed, the
        // marker must stay so a reload cannot resurrect the legacy copy.
        const tombstone = tombstoneKeyFor(key)
        if (tombstone) store.removeItem?.(`${STORAGE_PREFIX}${tombstone}`)
      } catch {
        // Persist result is reported back: intent stays journaled,
        // the listener warns that this edit is session-only.
        try { storedWriteListener?.(key, 'persist-failed') } catch { /* notice only */ }
      }
    }
    if (durableOnly && !persisted) return false
    latest.current = next
    sessionStore.set(key, next)
    if (persisted) unsavedSessionKeys.delete(key)
    else unsavedSessionKeys.add(key)
    if (shared) {
      sharedStoredRaw.delete(key)
      if (persisted) unsavedSharedKeys.delete(key)
      else unsavedSharedKeys.add(key)
    }
    setState(next)
    return persisted
  }
}

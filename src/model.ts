import { useCallback, useRef, useState, type SetStateAction } from 'react'
import { STORAGE_PREFIX, legacyFallbackKey } from './storage-keys'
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
export type Screen = { id: string; name: string; kind: ScreenKind }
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
 * edited it (e.g. tech-stack/environment-vars in WorkflowStages, not the
 * Workspace). Export reads this store so child-component changes are
 * never silently replaced by stale persisted values, and a remounting
 * component re-reads the session value instead of stale storage.
 */
const sessionStore = new Map<string, unknown>()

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
}

export function useStored<T>(key: string, initial: T) {
  const [value, setState] = useState<T>(() => {
    if (sessionStore.has(key)) return sessionStore.get(key) as T
    let resolved = initial
    try {
      const old = localStorage.getItem(`${STORAGE_PREFIX}${key}`)
      if (old) {
        resolved = JSON.parse(old) as T
      } else {
        // Read-compat: state written before PR #7 used the ambiguous
        // `<base>-<project>` spelling. Copy it to the canonical key so
        // colliding projects diverge from now on, but do NOT delete the
        // legacy entry here — it may be the only copy another colliding
        // project (not yet opened since the upgrade) can still read.
        // migrateStoredProject removes it once every project that could
        // claim it has a canonical entry.
        const legacy = legacyFallbackKey(key)
        const legacyRaw = legacy
          ? localStorage.getItem(`${STORAGE_PREFIX}${legacy}`)
          : null
        if (legacyRaw) {
          resolved = JSON.parse(legacyRaw) as T
          try {
            localStorage.setItem(`${STORAGE_PREFIX}${key}`, legacyRaw)
          } catch {
            /* Best-effort migration; the legacy copy still loads. */
          }
        }
      }
    } catch {
      resolved = initial
    }
    sessionStore.set(key, resolved)
    return resolved
  })
  const latest = useRef(value)
  const setValue = useCallback(
    createStoredSetter(key, latest, setState, () => localStorage),
    [key],
  )
  return [value, setValue] as const
}

/**
 * The useStored setter itself, extracted so it can be regression-tested
 * under a throwing setItem (quota/private browsing): state, the latest
 * ref, and the shared session store must still advance to the newest
 * value even when persistence fails, so export carries the newest value.
 */
export function createStoredSetter<T>(
  key: string,
  latest: { current: T },
  setState: (next: T) => void,
  storage: () => Pick<Storage, 'setItem'>,
) {
  return (update: SetStateAction<T>) => {
    const next =
      typeof update === 'function'
        ? (update as (previous: T) => T)(latest.current)
        : update
    latest.current = next
    sessionStore.set(key, next)
    // Commit before navigating: a preview screen may unmount in the same event.
    try {
      storage().setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(next))
    } catch {
      /* Storage is optional in private browsing. */
    }
    setState(next)
  }
}

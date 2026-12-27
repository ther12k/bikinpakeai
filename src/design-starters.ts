// Design starters: original, copy-on-apply screen sets for projects that
// do not use the clinic sample (blank and Q&A-created projects start with
// zero screens). A starter definition is immutable source data — applying
// it copies fresh Screen objects into the project, so later edits to the
// project's screens never mutate the definition, and re-applying always
// produces pristine copies.
//
// Copied screen IDs embed the starter + variant (`umkm-catalog`,
// `booking-slots`, ...), and handoffs also bind the explicit provenance.

import type { DesignSettings, Screen, ScreenKind } from './model'

export type StarterId = 'umkm' | 'booking' | 'crud'

export type StarterScreenDef = {
  /** Stable variant key within the starter; also the preview switch. */
  variant: string
  name: string
  kind: ScreenKind
  /** One line shown in the gallery so the choice is informed. */
  summary: string
}

export type DesignStarter = {
  id: StarterId
  name: string
  tagline: string
  description: string
  /** Applied to design settings on empty/replace apply (not on append). */
  settings: DesignSettings
  screens: readonly StarterScreenDef[]
}

const freezeStarter = (starter: DesignStarter): DesignStarter => {
  for (const screen of starter.screens) Object.freeze(screen)
  Object.freeze(starter.screens)
  Object.freeze(starter.settings)
  return Object.freeze(starter)
}

export const designStarters: readonly DesignStarter[] = Object.freeze([
  freezeStarter({
    id: 'umkm',
    name: 'UMKM catalog & ordering',
    tagline: 'Jualan online untuk usaha kecil',
    description:
      'Product catalog with search and categories, product detail, cart with quantities and totals, order tracking, and a seller order board.',
    settings: {
      accent: '#487c68',
      typography: 'Modern',
      headline: 'Produk lokal, pesan gampang.',
    },
    screens: [
      { variant: 'catalog', name: 'Katalog Produk', kind: 'home', summary: 'Search, category filter, add to cart' },
      { variant: 'product', name: 'Detail Produk', kind: 'detail', summary: 'Quantity picker and stock note' },
      { variant: 'cart', name: 'Keranjang & Checkout', kind: 'custom', summary: 'Quantities, totals, checkout validation' },
      { variant: 'tracking', name: 'Lacak Pesanan', kind: 'success', summary: 'Order status timeline' },
      { variant: 'seller', name: 'Pesanan Masuk (Penjual)', kind: 'admin', summary: 'Incoming orders, advance status' },
    ],
  }),
  freezeStarter({
    id: 'booking',
    name: 'Booking & appointments',
    tagline: 'Reservasi barber, studio, atau jasa lain',
    description:
      'Generic service booking (barber/studio example): service list, day and time-slot picker with full slots disabled, confirmation, my bookings, and a staff schedule.',
    settings: {
      accent: '#3778bd',
      typography: 'Modern',
      headline: 'Pilih jadwal, langsung beres.',
    },
    screens: [
      { variant: 'services', name: 'Layanan & Harga', kind: 'home', summary: 'Services with duration and price' },
      { variant: 'slots', name: 'Pilih Jadwal', kind: 'booking', summary: 'Staff, day, and time-slot selection' },
      { variant: 'confirm', name: 'Konfirmasi Booking', kind: 'detail', summary: 'Summary, contact form, confirm state' },
      { variant: 'mine', name: 'Booking Saya', kind: 'custom', summary: 'Upcoming bookings, cancel action' },
      { variant: 'schedule', name: 'Jadwal Tim', kind: 'admin', summary: 'Staff day schedule at a glance' },
    ],
  }),
  freezeStarter({
    id: 'crud',
    name: 'Internal CRUD dashboard',
    tagline: 'Kelola data operasional tim',
    description:
      'Internal records tool: overview counts derived from the data, searchable/filterable records table, record detail, add-record form with validation, and team roles.',
    settings: {
      accent: '#7250d5',
      typography: 'Modern',
      headline: 'Data tim, rapi dan cepat dicari.',
    },
    screens: [
      { variant: 'overview', name: 'Ringkasan', kind: 'admin', summary: 'Counts by status, recent activity' },
      { variant: 'records', name: 'Data Records', kind: 'custom', summary: 'Search, filter, add, status toggle' },
      { variant: 'record', name: 'Detail Record', kind: 'detail', summary: 'Fields, status, internal note' },
      { variant: 'add', name: 'Tambah Record', kind: 'custom', summary: 'Validated create form' },
      { variant: 'team', name: 'Tim & Peran', kind: 'login', summary: 'Members and role badges' },
    ],
  }),
])

export function getDesignStarter(id: string): DesignStarter | undefined {
  return designStarters.find((starter) => starter.id === id)
}

/** True when (starter, variant) names a real starter screen definition. */
export function isStarterScreenRef(starter: unknown, variant: unknown): boolean {
  if (typeof starter !== 'string' || typeof variant !== 'string') return false
  return Boolean(
    getDesignStarter(starter)?.screens.some((screen) => screen.variant === variant),
  )
}

function nextScreenId(base: string, usedIds: Set<string>) {
  let id = base
  for (let n = 2; usedIds.has(id); n += 1) id = `${base}-${n}`
  return id
}

/** Verify a contiguous copy against the IDs occupied when it was appended.
 * An incomplete window never joins a session, but its surviving IDs still
 * count as occupied for verifying a later append. */
export function starterCopyFor(screens: readonly Screen[], from: Screen) {
  const starter = getDesignStarter(from.starter ?? '')
  if (!starter) return undefined
  const usedIds = new Set<string>()
  const duplicateIds = new Set<string>()
  for (const { id } of screens) {
    if (usedIds.has(id)) duplicateIds.add(id)
    usedIds.add(id)
  }
  usedIds.clear()
  for (const [i, screen] of screens.entries()) {
    if (screen.starter === starter.id && screen.variant === starter.screens[0].variant) {
      const copy = screens.slice(i, i + starter.screens.length)
      if (copy.some(({ id }) => id === from.id) && starter.screens.every((def, j) => {
        const sibling = copy[j]
        return sibling?.starter === starter.id && sibling.variant === def.variant &&
          !duplicateIds.has(sibling.id) && sibling.id === nextScreenId(`${starter.id}-${def.variant}`, usedIds)
      })) return copy
    }
    usedIds.add(screen.id)
  }
  return undefined
}

export type StarterApplyMode = 'append' | 'replace'

export type StarterApplyResult = {
  screens: Screen[]
  /** First copied screen id, for selecting it after apply. */
  firstScreenId: string
  /** Settings to store, or null to keep the project's current settings. */
  settings: DesignSettings | null
}

/**
 * Copy a starter's screens into a project.
 *
 * - `append` keeps every existing screen and adds copies after them;
 *   current design settings are kept (settings: null).
 * - `replace` discards existing screens — callers must only pass it
 *   after an explicit user choice — and adopts the starter's settings.
 * - Applying to an empty project behaves like replace for settings even
 *   in append mode, since there is nothing to preserve.
 *
 * Ids are deterministic (`<starter>-<variant>`); when an id already
 * exists (appending the same starter twice, or a colliding custom id)
 * a numeric suffix keeps ids unique without randomness.
 */
export function applyDesignStarter(
  existing: readonly Screen[],
  starterId: StarterId,
  mode: StarterApplyMode,
): StarterApplyResult {
  const starter = getDesignStarter(starterId)
  if (!starter) throw new Error(`Unknown design starter: ${starterId}`)
  const kept = mode === 'replace' ? [] : existing.map((screen) => ({ ...screen }))
  const usedIds = new Set(kept.map((screen) => screen.id))
  const copies: Screen[] = starter.screens.map((def) => {
    const id = nextScreenId(`${starter.id}-${def.variant}`, usedIds)
    usedIds.add(id)
    return {
      id,
      name: def.name,
      kind: def.kind,
      starter: starter.id,
      variant: def.variant,
    }
  })
  return {
    screens: [...kept, ...copies],
    firstScreenId: copies[0].id,
    settings:
      mode === 'replace' || existing.length === 0
        ? { ...starter.settings }
        : null,
  }
}

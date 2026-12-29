/**
 * First-value journey content + local-only measurement.
 *
 * Measurement is deliberately boring: aggregate event counts with
 * first/last timestamps in this browser's localStorage. No project
 * names, no idea text, no identifiers, and nothing is ever sent
 * anywhere — there is no analytics endpoint to send it to.
 */
export const FIRST_VALUE_STORAGE_KEY = 'bikinpakeai:first-value:v1'

export const VALUE_PROP =
  'Workspace untuk membawa ide sampai bukti implementasi, dengan coding agent pilihanmu sendiri.'

export const EXAMPLE_IDEA =
  'Aplikasi booking klinik gigi: pasien pilih dokter dan jadwal, admin konfirmasi, pengingat otomatis sebelum kunjungan.'

export const CLI_WALKTHROUGH = [
  'bun cli/cli.ts status .',
  'bun cli/cli.ts task next .',
  'bun cli/cli.ts validate bikinpakeai-handoff.v3.json bikinpakeai-result.v3.json',
].join('\n')

export interface FirstValueStep {
  id: 'example' | 'task' | 'handoff' | 'cli'
  title: string
  detail: string
}

export const FIRST_VALUE_STEPS: readonly FirstValueStep[] = [
  {
    id: 'example',
    title: '1 · Salin contoh ide',
    detail: 'Mulai dari contoh nyata, lalu ubah jadi idemu sendiri di Planning.',
  },
  {
    id: 'task',
    title: '2 · Pecah jadi task',
    detail: 'Spec yang disetujui dipecah jadi task berurutan yang bisa dikerjakan agent.',
  },
  {
    id: 'handoff',
    title: '3 · Handoff ke agent pilihanmu',
    detail: 'Export handoff, kerjakan di coding agent apa pun, lalu import result-nya.',
  },
  {
    id: 'cli',
    title: '4 · Cek bukti lewat CLI lokal',
    detail: 'Export handoff + result ke satu folder dulu, lalu CLI read-only membacanya di mesinmu — tanpa akun, tanpa server.',
  },
]

export type FirstValueEvent =
  | 'viewed'
  | 'example_copied'
  | 'cli_copied'
  | 'qa_started'
  | 'project_created'

const EVENTS: readonly FirstValueEvent[] = [
  'viewed',
  'example_copied',
  'cli_copied',
  'qa_started',
  'project_created',
]

export interface FirstValueStats {
  counts: Record<FirstValueEvent, number>
  firstSeenAt: string | null
  lastAt: string | null
}

const emptyStats = (): FirstValueStats => ({
  counts: { viewed: 0, example_copied: 0, cli_copied: 0, qa_started: 0, project_created: 0 },
  firstSeenAt: null,
  lastAt: null,
})

function sanitize(raw: unknown): FirstValueStats {
  const stats = emptyStats()
  if (!raw || typeof raw !== 'object') return stats
  const record = raw as Record<string, unknown>
  const counts =
    record.counts && typeof record.counts === 'object'
      ? (record.counts as Record<string, unknown>)
      : {}
  for (const event of EVENTS) {
    const value = counts[event]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      stats.counts[event] = Math.min(Math.floor(value), 1_000_000)
  }
  if (typeof record.firstSeenAt === 'string') stats.firstSeenAt = record.firstSeenAt
  if (typeof record.lastAt === 'string') stats.lastAt = record.lastAt
  return stats
}

export function readFirstValueStats(
  storage: Pick<Storage, 'getItem'>,
): FirstValueStats {
  try {
    const raw = storage.getItem(FIRST_VALUE_STORAGE_KEY)
    return raw ? sanitize(JSON.parse(raw)) : emptyStats()
  } catch {
    return emptyStats()
  }
}

/** Record one aggregate count locally. Never throws, never sends. */
export function recordFirstValueEvent(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  event: FirstValueEvent,
  now: Date = new Date(),
): FirstValueStats {
  const stats = readFirstValueStats(storage)
  stats.counts[event] = Math.min(stats.counts[event] + 1, 1_000_000)
  const stamp = now.toISOString()
  stats.firstSeenAt ??= stamp
  stats.lastAt = stamp
  try {
    storage.setItem(FIRST_VALUE_STORAGE_KEY, JSON.stringify(stats))
  } catch {
    // Storage full/blocked: measurement is best-effort, journey continues.
  }
  return stats
}

/**
 * QA onboarding save contract: '' means the project was saved, any
 * other string is the error shown to the user. Count creation only
 * on the success branch so the funnel never credits a failed save.
 */
export function recordQaProjectCreated(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  saveResult: string,
): boolean {
  if (saveResult !== '') return false
  recordFirstValueEvent(storage, 'project_created')
  return true
}

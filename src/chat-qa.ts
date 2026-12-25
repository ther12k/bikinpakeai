// Thin chat Q&A onboarding: five structured questions -> a draft
// Planning spec + starter tasks, generated deterministically on this
// device. No model/provider call, no API key, no network. The draft
// lives only in component state until the user explicitly saves it
// as a brand-new project; cancelling mutates nothing, and saving
// refuses an existing project name so an approved spec is never
// overwritten by a draft.
import {
  generatePlanTasks,
  planFingerprint,
  type BoardTask,
  type BranchId,
  type Priority,
  type ProjectPlan,
} from './planning'
import { isValidStoredEntry } from './project-snapshot'
import { STORAGE_PREFIX, projectKey } from './storage-keys'

export type QaAnswers = {
  /** Mau bikin apa? (the only required answer) */
  idea: string
  /** Untuk siapa? */
  audience: string
  /** Fitur inti, one per line or comma separated. */
  features: string
  /** Platform / stack. */
  platform: string
  /** Batasan (waktu, budget, hal yang tidak boleh). */
  constraints: string
}

export const qaQuestions: Array<{
  id: keyof QaAnswers
  prompt: string
  hint: string
  placeholder: string
  required: boolean
}> = [
  {
    id: 'idea',
    prompt: 'Mau bikin apa?',
    hint: 'Satu-dua kalimat saja. Ini jadi ringkasan Planning spec kamu.',
    placeholder: 'mis. Aplikasi kasir sederhana untuk warung kopi',
    required: true,
  },
  {
    id: 'audience',
    prompt: 'Untuk siapa?',
    hint: 'Siapa pengguna utamanya? Boleh dikosongkan, bisa diedit nanti.',
    placeholder: 'mis. Pemilik warung dan kasirnya',
    required: false,
  },
  {
    id: 'features',
    prompt: 'Fitur inti apa saja?',
    hint: 'Satu fitur per baris (atau pisahkan dengan koma), maksimal 8.',
    placeholder: 'Catat pesanan\nHitung kembalian\nLaporan harian',
    required: false,
  },
  {
    id: 'platform',
    prompt: 'Platform / stack apa?',
    hint: 'mis. Web, Android, atau stack tertentu. Boleh dikosongkan.',
    placeholder: 'mis. Web, jalan di browser HP',
    required: false,
  },
  {
    id: 'constraints',
    prompt: 'Ada batasan?',
    hint: 'Waktu, budget, atau hal yang tidak boleh ada. Boleh dikosongkan.',
    placeholder: 'mis. Jadi dalam 2 minggu, tanpa login dulu',
    required: false,
  },
]

export const emptyQaAnswers = (): QaAnswers => ({
  idea: '',
  audience: '',
  features: '',
  platform: '',
  constraints: '',
})

const MAX_FEATURES = 8
const cap = (text: string, max: number) => text.trim().slice(0, max).trimEnd()

/** Split the free-text feature answer into a clean, capped list. */
export function parseQaFeatures(raw: string): string[] {
  const seen = new Set<string>()
  const features: string[] = []
  for (const part of raw.split(/[\n;,]+/)) {
    // Strip only explicit list markers: a bullet, or a numeric list
    // prefix with punctuation + space ("1. ", "2) "). trimStart first so
    // indented or comma-separated markers ("  - x", "a, 2. b") strip too.
    // Ordinary leading digits are content ("2FA login", "24/7") and stay.
    const text = cap(part.trimStart().replace(/^(?:[-*•]\s*|\d+[.)]\s+)/, ''), 120)
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    features.push(text)
    if (features.length >= MAX_FEATURES) break
  }
  return features
}

function branchForFeature(text: string): BranchId {
  if (/login|daftar|akun|profil|pengguna|user|auth/i.test(text))
    return 'experience'
  if (/laporan|data|riwayat|arsip|database|export|impor|backup/i.test(text))
    return 'data'
  if (/admin|kelola|pengaturan|jadwal|operasional|dashboard/i.test(text))
    return 'operations'
  return 'features'
}

export type QaDraft = {
  plan: ProjectPlan
  tasks: BoardTask[]
}

/**
 * Build the draft spec deterministically from the answers. Returns
 * null when the one required answer (the idea) is empty, so an empty
 * form can never produce a spec. Skipped answers stay visible as
 * explicit "belum ditentukan" notes instead of invented content.
 */
export function buildQaDraft(
  answers: QaAnswers,
  projectName: string,
): QaDraft | null {
  const idea = cap(answers.idea, 400)
  if (!idea) return null
  const audience = cap(answers.audience, 200)
  const platform = cap(answers.platform, 200)
  const constraints = cap(answers.constraints, 400)
  const features = parseQaFeatures(answers.features)

  const overview = [
    idea,
    audience
      ? `Untuk: ${audience}.`
      : 'Pengguna utama belum ditentukan — lengkapi sebelum approve.',
    platform
      ? `Platform/stack: ${platform}.`
      : 'Platform/stack belum ditentukan — lengkapi sebelum approve.',
    constraints ? `Batasan: ${constraints}` : '',
    'Draft dari tanya-jawab onboarding bikinpakeai (deterministik, tanpa AI/provider). Edit bebas sebelum approve; belum ada yang terverifikasi.',
  ]
    .filter(Boolean)
    .join('\n')

  const requirements = (features.length
    ? features
    : ['Tentukan fitur inti versi pertama']
  ).map((text, i) => ({
    id: `req-${i + 1}`,
    text,
    priority: (i === 0 ? 'High' : 'Medium') as Priority,
    branch: branchForFeature(text),
    note: features.length
      ? 'Dari jawaban onboarding — validasi dengan pengguna nyata.'
      : 'Belum diisi saat onboarding.',
  }))

  const plan: ProjectPlan = {
    overview,
    requirements,
    flows: [
      {
        id: 'flow-1',
        name: 'Alur utama pengguna',
        steps: [
          audience ? `${audience} membuka aplikasi` : 'Pengguna membuka aplikasi',
          features[0] ?? 'Mencoba fitur inti pertama',
          'Selesai dengan hasil yang jelas',
        ].join(' > '),
        branch: 'experience',
      },
    ],
    scope: [],
    criteria: [
      ...(constraints ? [`Batasan terpenuhi: ${constraints}`] : []),
      'Fitur inti di atas bisa dicoba pengguna utama dari awal sampai selesai.',
      'Draft ini sudah diedit/disetujui pemilik proyek sebelum Development.',
    ],
  }
  return {
    plan,
    tasks: generatePlanTasks(plan, [], projectName || 'Proyek baru', 'blank'),
  }
}

/** Suggest a project name (<= 50 chars) from the idea answer. */
export function suggestQaProjectName(idea: string): string {
  const words = cap(idea, 200)
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join(' ')
  const name = words.charAt(0).toUpperCase() + words.slice(1)
  return cap(name, 50)
}

/** A draft is saveable only if it matches the stored schema exactly. */
export function isValidQaDraft(draft: QaDraft): boolean {
  return (
    isValidStoredEntry('product-plan', draft.plan) &&
    isValidStoredEntry('task-board', draft.tasks)
  )
}

export type QaSaveStorage = Pick<Storage, 'getItem' | 'setItem'> &
  Partial<Pick<Storage, 'removeItem'>>

function readRegistry<T>(storage: QaSaveStorage, key: string, fallback: T): T {
  const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    // Never overwrite a registry we cannot read.
    throw new Error(
      `Existing "${key}" data in this browser is unreadable; save stopped without changing anything.`,
    )
  }
}

/**
 * Save the (possibly user-edited) draft as a brand-new project in the
 * same store the workspace and export/import already use. Refuses an
 * existing project name — a draft can never overwrite a spec that is
 * already there, approved or not. Every touched key is journaled
 * before writing, so a failure at any write restores the exact
 * pre-save state (same pattern as the public-example copy).
 */
export function saveQaProject(
  storage: QaSaveStorage,
  name: string,
  draft: QaDraft,
): { name: string } {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 50)
    throw new Error('Project name must be 1-50 characters.')
  if (!isValidQaDraft(draft))
    throw new Error('Draft does not match the project schema; save stopped.')
  const projects = readRegistry<string[]>(storage, 'projects', [])
  if (!Array.isArray(projects) || projects.some((p) => typeof p !== 'string'))
    throw new Error('Existing project list in this browser is unreadable; save stopped without changing anything.')
  if (projects.some((p) => p.trim().toLowerCase() === trimmed.toLowerCase()))
    throw new Error(
      `A project named "${trimmed}" already exists; the draft was not saved over it.`,
    )
  const templates = readRegistry<Record<string, string>>(
    storage,
    'project-templates',
    {},
  )
  if (!templates || typeof templates !== 'object' || Array.isArray(templates))
    throw new Error('Existing project templates in this browser are unreadable; save stopped without changing anything.')

  // If the user edited/removed the first feature during review, the
  // generated main flow would still describe the original answer.
  // Refresh its middle step from the final first requirement.
  const plan: ProjectPlan = {
    ...draft.plan,
    flows: draft.plan.flows.map((flow) => {
      if (flow.id !== 'flow-1' || !draft.plan.requirements[0]) return flow
      const steps = flow.steps.split('>').map((s) => s.trim())
      if (steps.length !== 3) return flow
      steps[1] = draft.plan.requirements[0].text
      return { ...flow, steps: steps.join(' > ') }
    }),
  }
  // Regenerate starter tasks from the final edited plan so the board
  // always matches the spec the user actually reviewed.
  const tasks = generatePlanTasks(plan, [], trimmed, 'blank')
  if (!isValidStoredEntry('task-board', tasks))
    throw new Error('Generated tasks do not match the project schema; save stopped.')

  const entries: Array<[string, unknown]> = [
    [projectKey('product-plan', trimmed), plan],
    [projectKey('task-board', trimmed), tasks],
    [projectKey('task-plan-version', trimmed), planFingerprint(plan)],
    [
      projectKey('notes', trimmed),
      [
        {
          id: 'chat-qa-note',
          text: 'Draft Planning spec dari tanya-jawab onboarding (deterministik lokal, tanpa AI/provider). Belum terverifikasi — edit dan approve sendiri.',
          time: '',
        },
      ],
    ],
    [projectKey('stage-v2', trimmed), 0],
    [projectKey('approved-v2', trimmed), []],
  ]
  const writes: Array<[string, string]> = [
    ...entries.map(
      ([key, value]) =>
        [`${STORAGE_PREFIX}${key}`, JSON.stringify(value)] as [string, string],
    ),
    [
      `${STORAGE_PREFIX}project-templates`,
      JSON.stringify({ ...templates, [trimmed]: 'blank' }),
    ],
    [`${STORAGE_PREFIX}projects`, JSON.stringify([...projects, trimmed])],
    [`${STORAGE_PREFIX}active-project`, JSON.stringify(trimmed)],
  ]
  const journal = new Map<string, string | null>()
  for (const [key] of writes)
    if (!journal.has(key)) journal.set(key, storage.getItem(key))
  try {
    for (const [key, value] of writes) storage.setItem(key, value)
  } catch (error) {
    for (const [key, previous] of journal) {
      try {
        if (previous === null) storage.removeItem?.(key)
        else storage.setItem(key, previous)
      } catch {
        /* best-effort rollback */
      }
    }
    throw error
  }
  return { name: trimmed }
}

import { expect, test } from 'bun:test'
import {
  buildQaDraft,
  emptyQaAnswers,
  isValidQaDraft,
  parseQaFeatures,
  qaQuestions,
  saveQaProject,
  suggestQaProjectName,
  type QaSaveStorage,
} from '../src/chat-qa'
import { isValidStoredEntry } from '../src/project-snapshot'
import { STORAGE_PREFIX, projectKey } from '../src/storage-keys'

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  const storage: QaSaveStorage & { map: Map<string, string> } = {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
  return storage
}

const fullAnswers = {
  idea: 'Aplikasi kasir sederhana untuk warung kopi',
  audience: 'Pemilik warung dan kasirnya',
  features: 'Catat pesanan\nHitung kembalian, Laporan harian',
  platform: 'Web di browser HP',
  constraints: 'Jadi dalam 2 minggu, tanpa login dulu',
}

test('five structured questions, only the idea is required', () => {
  expect(qaQuestions.map((q) => q.id)).toEqual([
    'idea',
    'audience',
    'features',
    'platform',
    'constraints',
  ])
  expect(qaQuestions.filter((q) => q.required).map((q) => q.id)).toEqual(['idea'])
})

test('empty answers produce no draft; whitespace idea is empty', () => {
  expect(buildQaDraft(emptyQaAnswers(), 'X')).toBeNull()
  expect(buildQaDraft({ ...emptyQaAnswers(), idea: '   ' }, 'X')).toBeNull()
})

test('partial answers still draft, skipped parts stay honestly unfilled', () => {
  const draft = buildQaDraft(
    { ...emptyQaAnswers(), idea: 'Catatan belanja keluarga' },
    'Catatan belanja',
  )
  expect(draft).not.toBeNull()
  expect(draft!.plan.overview).toContain('Catatan belanja keluarga')
  expect(draft!.plan.overview).toContain('belum ditentukan')
  expect(draft!.plan.requirements).toHaveLength(1)
  expect(draft!.plan.requirements[0].note).toContain('Belum diisi')
  expect(isValidQaDraft(draft!)).toBe(true)
  expect(draft!.tasks.length).toBeGreaterThanOrEqual(3)
})

test('full answers map deterministically into spec + starter tasks', () => {
  const a = buildQaDraft(fullAnswers, 'Kasir warung')!
  const b = buildQaDraft(fullAnswers, 'Kasir warung')!
  // Deterministic content (task ids are random by design in planning.ts).
  expect(a.plan).toEqual(b.plan)
  expect(a.tasks.map((t) => t.title)).toEqual(b.tasks.map((t) => t.title))
  expect(a.plan.overview).toContain('Pemilik warung')
  expect(a.plan.overview).toContain('Web di browser HP')
  expect(a.plan.overview).toContain('tanpa AI/provider')
  expect(a.plan.requirements.map((r) => r.text)).toEqual([
    'Catat pesanan',
    'Hitung kembalian',
    'Laporan harian',
  ])
  expect(a.plan.requirements[0].priority).toBe('High')
  expect(a.plan.criteria[0]).toContain('2 minggu')
  expect(a.plan.flows[0].steps).toContain('Catat pesanan')
  expect(isValidStoredEntry('product-plan', a.plan)).toBe(true)
  expect(isValidStoredEntry('task-board', a.tasks)).toBe(true)
})

test('feature parsing dedupes, strips bullets, and caps at eight', () => {
  expect(parseQaFeatures('- Satu\n* dua; SATU, tiga')).toEqual([
    'Satu',
    'dua',
    'tiga',
  ])
  // Numeric list prefixes strip; ordinary leading digits are content.
  expect(parseQaFeatures('1. Satu\n2) Dua\n2FA login\n24/7 monitoring')).toEqual([
    'Satu',
    'Dua',
    '2FA login',
    '24/7 monitoring',
  ])
  // Indented and comma-separated list markers strip like flush ones;
  // indented ordinary leading digits stay content.
  expect(
    parseQaFeatures('  - Satu\n\t* dua, 3. Tiga;  4) Empat\n  2FA login, 24/7 monitoring'),
  ).toEqual(['Satu', 'dua', 'Tiga', 'Empat', '2FA login', '24/7 monitoring'])
  const many = Array.from({ length: 12 }, (_, i) => `Fitur ${i + 1}`).join('\n')
  expect(parseQaFeatures(many)).toHaveLength(8)
  expect(parseQaFeatures('  \n , ; ')).toEqual([])
})

test('suggested name is short and capitalized', () => {
  expect(suggestQaProjectName('aplikasi kasir sederhana untuk warung kopi sekali'))
    .toBe('Aplikasi kasir sederhana untuk warung')
  expect(suggestQaProjectName('')).toBe('')
})

test('save creates a new project in the shared store schema', () => {
  const storage = memoryStorage({
    [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Lama']),
    [`${STORAGE_PREFIX}project-templates`]: JSON.stringify({ Lama: 'clinic' }),
  })
  const draft = buildQaDraft(fullAnswers, 'Kasir warung')!
  const { name } = saveQaProject(storage, 'Kasir warung', draft)
  expect(name).toBe('Kasir warung')
  const read = (key: string) => JSON.parse(storage.map.get(`${STORAGE_PREFIX}${key}`)!)
  expect(read('projects')).toEqual(['Lama', 'Kasir warung'])
  expect(read('active-project')).toBe('Kasir warung')
  expect(read('project-templates')['Kasir warung']).toBe('blank')
  const plan = read(projectKey('product-plan', name))
  const board = read(projectKey('task-board', name))
  expect(isValidStoredEntry('product-plan', plan)).toBe(true)
  expect(isValidStoredEntry('task-board', board)).toBe(true)
  expect(read(projectKey('task-plan-version', name))).toBe(JSON.stringify(plan))
  expect(read(projectKey('approved-v2', name))).toEqual([])
})

test('edited draft is what gets saved, tasks regenerate from edited plan', () => {
  const storage = memoryStorage()
  const draft = buildQaDraft(fullAnswers, 'Kasir warung')!
  draft.plan.overview = 'Ringkasan hasil edit pengguna.'
  draft.plan.requirements = draft.plan.requirements.slice(0, 1)
  draft.plan.requirements[0].text = 'Fitur hasil edit'
  saveQaProject(storage, 'Kasir warung', draft)
  const plan = JSON.parse(
    storage.map.get(`${STORAGE_PREFIX}${projectKey('product-plan', 'Kasir warung')}`)!,
  )
  const board = JSON.parse(
    storage.map.get(`${STORAGE_PREFIX}${projectKey('task-board', 'Kasir warung')}`)!,
  )
  expect(plan.overview).toBe('Ringkasan hasil edit pengguna.')
  expect(board.some((t: { title: string }) => t.title.includes('fitur hasil edit'))).toBe(true)
  expect(board.some((t: { title: string }) => t.title.includes('kembalian'))).toBe(false)
  // Main flow follows the edited first feature, not the original answer.
  expect(plan.flows[0].steps).toContain('Fitur hasil edit')
  expect(plan.flows[0].steps).not.toContain('Catat pesanan')
})

test('draft never overwrites an existing (approved) project: zero mutation', () => {
  const approvedPlan = JSON.stringify({
    overview: 'Spec approved lama',
    requirements: [],
    flows: [],
    scope: [],
    criteria: [],
  })
  const storage = memoryStorage({
    [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Kasir warung']),
    [`${STORAGE_PREFIX}${projectKey('product-plan', 'Kasir warung')}`]: approvedPlan,
    [`${STORAGE_PREFIX}${projectKey('approved-v2', 'Kasir warung')}`]: '[0,1]',
  })
  const before = new Map(storage.map)
  const draft = buildQaDraft(fullAnswers, 'Kasir warung')!
  expect(() => saveQaProject(storage, 'kasir WARUNG', draft)).toThrow(/already exists/)
  expect(storage.map).toEqual(before)
})

test('cancel path is zero mutation: building a draft writes nothing', () => {
  const storage = memoryStorage({
    [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Lama']),
  })
  const before = new Map(storage.map)
  const draft = buildQaDraft(fullAnswers, 'Baru')!
  draft.plan.overview = 'edit lalu batal'
  expect(storage.map).toEqual(before)
})

test('failure at any write rolls back to the exact pre-save state', () => {
  const draft = buildQaDraft(fullAnswers, 'Kasir warung')!
  for (let failAt = 1; failAt <= 9; failAt++) {
    const base = memoryStorage({
      [`${STORAGE_PREFIX}projects`]: JSON.stringify(['Lama']),
      [`${STORAGE_PREFIX}active-project`]: JSON.stringify('Lama'),
    })
    const before = new Map(base.map)
    let writes = 0
    const storage: QaSaveStorage = {
      getItem: base.getItem,
      removeItem: base.removeItem,
      setItem: (key, value) => {
        writes++
        if (writes === failAt) throw new Error('quota')
        base.setItem(key, value)
      },
    }
    expect(() => saveQaProject(storage, 'Kasir warung', draft)).toThrow('quota')
    expect(base.map).toEqual(before)
  }
})

test('invalid draft or name is refused before any write', () => {
  const storage = memoryStorage()
  const draft = buildQaDraft(fullAnswers, 'Kasir warung')!
  expect(() => saveQaProject(storage, '  ', draft)).toThrow(/1-50/)
  const broken = {
    plan: { ...draft.plan, requirements: [{ id: 1 }] },
    tasks: draft.tasks,
  } as never
  expect(() => saveQaProject(storage, 'Kasir warung', broken)).toThrow(/schema/)
  expect(storage.map.size).toBe(0)
})

import { describe, expect, test } from 'bun:test'
import {
  CLI_WALKTHROUGH,
  EXAMPLE_IDEA,
  FIRST_VALUE_STEPS,
  FIRST_VALUE_STORAGE_KEY,
  VALUE_PROP,
  readFirstValueStats,
  recordFirstValueEvent,
  recordQaProjectCreated,
} from '../src/first-value'

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    dump: () => Object.fromEntries(map),
  }
}

describe('first-value journey content', () => {
  test('value prop is the approved positioning line', () => {
    expect(VALUE_PROP).toBe(
      'Workspace untuk membawa ide sampai bukti implementasi, dengan coding agent pilihanmu sendiri.',
    )
  })

  test('journey runs example -> task -> handoff -> cli in order', () => {
    expect(FIRST_VALUE_STEPS.map((step) => step.id)).toEqual([
      'example',
      'task',
      'handoff',
      'cli',
    ])
    expect(EXAMPLE_IDEA.length).toBeGreaterThan(20)
  })

  test('CLI walkthrough only uses documented read-only commands', () => {
    const lines = CLI_WALKTHROUGH.split('\n')
    expect(lines).toHaveLength(3)
    for (const line of lines) expect(line.startsWith('bun cli/cli.ts ')).toBe(true)
    expect(CLI_WALKTHROUGH).toContain('status')
    expect(CLI_WALKTHROUGH).toContain('task next')
    expect(CLI_WALKTHROUGH).toContain('validate')
  })
})

describe('local-only measurement', () => {
  test('records aggregate counts with first/last stamps, no content', () => {
    const storage = fakeStorage()
    recordFirstValueEvent(storage, 'viewed', new Date('2026-12-29T00:00:00Z'))
    const stats = recordFirstValueEvent(
      storage,
      'example_copied',
      new Date('2026-12-29T00:01:00Z'),
    )
    expect(stats.counts.viewed).toBe(1)
    expect(stats.counts.example_copied).toBe(1)
    expect(stats.counts.project_created).toBe(0)
    expect(stats.firstSeenAt).toBe('2026-12-29T00:00:00.000Z')
    expect(stats.lastAt).toBe('2026-12-29T00:01:00.000Z')
    const stored = storage.dump()[FIRST_VALUE_STORAGE_KEY]
    expect(stored).not.toContain(EXAMPLE_IDEA)
    expect(Object.keys(JSON.parse(stored)).sort()).toEqual([
      'counts',
      'firstSeenAt',
      'lastAt',
    ])
  })

  test('corrupt or hostile stored value resets to empty stats', () => {
    const storage = fakeStorage({ [FIRST_VALUE_STORAGE_KEY]: '{"counts":{"viewed":"x","evil":9}}' })
    const stats = readFirstValueStats(storage)
    expect(stats.counts.viewed).toBe(0)
    expect(JSON.stringify(stats)).not.toContain('evil')
    const broken = fakeStorage({ [FIRST_VALUE_STORAGE_KEY]: 'not json' })
    expect(readFirstValueStats(broken).counts.viewed).toBe(0)
  })

  test('QA creation counted only after successful save, not on error', () => {
    const storage = fakeStorage()
    expect(recordQaProjectCreated(storage, 'Save failed; nothing was changed.')).toBe(false)
    expect(readFirstValueStats(storage).counts.project_created).toBe(0)
    expect(recordQaProjectCreated(storage, '')).toBe(true)
    expect(readFirstValueStats(storage).counts.project_created).toBe(1)
  })

  test('storage failure never throws', () => {
    const storage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    }
    expect(() => recordFirstValueEvent(storage, 'viewed')).not.toThrow()
  })
})

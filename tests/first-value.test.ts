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
import { applySiteUrl, normalizeSiteUrl } from '../src/site-url'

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

  test('CLI walkthrough is exactly the documented read-only commands', () => {
    expect(CLI_WALKTHROUGH.split('\n')).toEqual([
      'bun cli/cli.ts status .',
      'bun cli/cli.ts task next .',
      'bun cli/cli.ts validate bikinpakeai-handoff.v3.json bikinpakeai-result.v3.json',
    ])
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

describe('first-value presentation regressions (Neon PR52)', () => {
  function metaTags(html: string) {
    const tags = new Map<string, string>()
    for (const match of html.matchAll(/<meta\s+([^>]*?)\/>/gs)) {
      const attrs = new Map(
        [...match[1].matchAll(/(\S+)="([^"]*)"/g)].map((a) => [a[1], a[2]]),
      )
      const key = attrs.get('property') ?? attrs.get('name')
      if (key && attrs.has('content')) tags.set(key, attrs.get('content')!)
    }
    return tags
  }

  test('CLI block wraps instead of clipping long commands', async () => {
    const css = await Bun.file(new URL('../src/styles/project-create.css', import.meta.url)).text()
    const block = css.match(/\.first-value-cli \{([^}]*)\}/)?.[1] ?? ''
    const decls = new Map(
      block
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => {
          const i = d.indexOf(':')
          return [d.slice(0, i).trim(), d.slice(i + 1).trim()] as const
        }),
    )
    expect(decls.get('white-space')).toBe('pre-wrap')
    expect(decls.get('overflow-wrap')).toBe('anywhere')
    expect(decls.has('overflow-x')).toBe(false)
  })

  test('og meta is exact, local, and alt-texted; no domain claim', async () => {
    const html = await Bun.file(new URL('../index.html', import.meta.url)).text()
    const meta = metaTags(html)
    expect(meta.get('og:image')).toBe('/og.png')
    expect(meta.get('twitter:image')).toBe('/og.png')
    expect(meta.get('og:image:type')).toBe('image/png')
    expect(meta.get('og:image:width')).toBe('1200')
    expect(meta.get('og:image:height')).toBe('630')
    expect(meta.get('og:image:alt')).toBe(
      'bikinpakeai — workspace untuk membawa ide sampai bukti implementasi',
    )
    expect(meta.get('twitter:image:alt')).toBe(meta.get('og:image:alt'))
    expect(meta.has('og:url')).toBe(false)
    const png = new Uint8Array(await Bun.file(new URL('../public/og.png', import.meta.url)).arrayBuffer())
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    const width = new DataView(png.buffer).getUint32(16)
    const height = new DataView(png.buffer).getUint32(20)
    expect([width, height]).toEqual([1200, 630])
  })

  test('SITE_URL build transform: unset is identity, set absolutizes', async () => {
    const html = await Bun.file(new URL('../index.html', import.meta.url)).text()
    expect(applySiteUrl(html, undefined)).toBe(html)
    expect(applySiteUrl(html, '  ')).toBe(html)
    const meta = metaTags(applySiteUrl(html, 'https://example.test/app/'))
    expect(meta.get('og:image')).toBe('https://example.test/app/og.png')
    expect(meta.get('twitter:image')).toBe('https://example.test/app/og.png')
    expect(meta.get('og:url')).toBe('https://example.test/app/')
    expect(meta.get('og:image:alt')).toBeTruthy()
    const rebased = metaTags(
      applySiteUrl(html.split('content="/og.png"').join('content="./og.png"'), 'https://example.test'),
    )
    expect(rebased.get('og:image')).toBe('https://example.test/og.png')
    expect(rebased.get('twitter:image')).toBe('https://example.test/og.png')
  })

  test('SITE_URL rejects non-http, credentials, query, fragment, garbage', () => {
    for (const bad of [
      'ftp://example.test',
      'https://user:pass@example.test',
      'https://example.test/?x=1',
      'https://example.test/#frag',
      'not a url',
    ])
      expect(() => normalizeSiteUrl(bad)).toThrow()
    expect(normalizeSiteUrl('https://example.test/')).toBe('https://example.test')
  })
})

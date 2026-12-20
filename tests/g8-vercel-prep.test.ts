// G8 recruit-ready pack + Vercel dry-run mock: prep documents must
// stay honestly labeled. These assertions pin the labels so a later
// edit cannot silently upgrade prep/mock into a shipped claim.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const pack = readFileSync(join(root, 'docs/dogfood/G8-RECRUIT-READY-PACK.md'), 'utf8')
const mock = readFileSync(join(root, 'docs/VERCEL-DRYRUN-MOCK.md'), 'utf8')

describe('g8/vercel prep labels', () => {
  test('recruit pack is prep only, gate open, no fake users', () => {
    expect(pack).toContain('prep only')
    expect(pack).toContain('OPEN/unproven')
    expect(pack).toContain('No fake users')
    expect(pack).toContain('explicit approval')
    expect(pack).not.toMatch(/participants? (completed|passed|validated)/i)
    // Aligned with the fixed protocol: 60–90 min, S1–S2 own repo,
    // cohort 5 repos / 3 agent families (Dot PR34 R1 P2).
    expect(pack).toContain('60–90')
    expect(pack).toContain('5 materially different repositories')
    expect(pack).toContain('3 CLI')
    expect(pack).not.toContain('45-min')
  })
  test('vercel dry-run is mock, not operator evidence', () => {
    expect(mock).toContain('worked MOCK record only')
    expect(mock).toContain('not an executed')
    expect(mock).toContain('not operator evidence')
    expect(mock).toContain('gate stays OPEN')
    expect(mock).not.toMatch(/correlation rendered `exact`/)
  })
})

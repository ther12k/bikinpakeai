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
  })
  test('vercel dry-run is mock, not operator evidence', () => {
    expect(mock).toContain('MOCK dry-run only')
    expect(mock).toContain('not operator evidence')
    expect(mock).toContain('gate stays OPEN')
    expect(mock).not.toMatch(/correlation rendered `exact`/)
  })
})

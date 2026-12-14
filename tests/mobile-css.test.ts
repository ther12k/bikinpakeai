import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const mobile = readFileSync(join(root, 'src/styles/mobile.css'), 'utf8')
const index = readFileSync(join(root, 'src/index.css'), 'utf8')

describe('mobile pass stylesheet', () => {
  test('mobile.css is imported last so small-width rules win', () => {
    const imports = index.trim().split('\n')
    expect(imports[imports.length - 1]).toContain('mobile.css')
  })

  test('repo/bridge panel stacks to one column on phones', () => {
    expect(mobile).toContain('.repo-panel > .workflow-padding')
    expect(mobile).toMatch(
      /\.repo-panel > \.workflow-padding \{\s*grid-template-columns: minmax\(0, 1fr\);/,
    )
  })

  test('touch targets and iOS input zoom guard are present', () => {
    expect(mobile).toContain('min-height: 40px')
    expect(mobile).toContain('font-size: 16px')
    expect(mobile).toContain('@media (max-width: 650px)')
    expect(mobile).toContain('@media (max-width: 440px)')
  })
})

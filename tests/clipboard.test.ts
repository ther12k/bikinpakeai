import { expect, test } from 'bun:test'
import { copyTextToClipboard } from '../src/clipboard'

test('copyTextToClipboard writes the exact text and reports success', async () => {
  const written: string[] = []
  const ok = await copyTextToClipboard('# Handoff: bikinpakeai (ctx-63e562bf)', {
    writeText: async (text: string) => {
      written.push(text)
    },
  })
  expect(ok).toBe(true)
  expect(written).toEqual(['# Handoff: bikinpakeai (ctx-63e562bf)'])
})

test('copyTextToClipboard reports failure instead of throwing', async () => {
  const denied = await copyTextToClipboard('prompt', {
    writeText: async () => {
      throw new Error('permission denied')
    },
  })
  expect(denied).toBe(false)
  expect(await copyTextToClipboard('prompt', undefined)).toBe(false)
})

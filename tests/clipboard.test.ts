import { expect, test } from 'bun:test'
import { copyAgentPrompt, copyTextToClipboard, writeClipboardText } from '../src/clipboard'

test('a successful copy still reports its export when its UI is stale', async () => {
  const callbacks: string[] = []
  expect(await copyAgentPrompt({
    text: 'prompt', ctxId: 'ctx-original',
    clipboard: { writeText: async () => {} },
    isCurrent: () => false,
    onExportHandoff: (ctxId) => callbacks.push(ctxId),
    onStale: () => callbacks.push('stale feedback'),
  })).toBe(true)
  expect(callbacks).toEqual(['ctx-original', 'stale feedback'])
})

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

test('clipboard permission denial differs from an uncertain write outcome', async () => {
  expect(await writeClipboardText('prompt', {
    writeText: async () => { throw new DOMException('Permission denied', 'NotAllowedError') },
  })).toBe('not-written')
  expect(await writeClipboardText('prompt', {
    writeText: async () => { throw new Error('Clipboard outcome unavailable') },
  })).toBe('unknown')
})

test('copyAgentPrompt records the handoff only on clipboard success', async () => {
  const exported: string[] = []
  const ok = await copyAgentPrompt({
    text: '# Handoff',
    ctxId: 'ctx-63e562bf',
    onExportHandoff: (ctxId) => exported.push(ctxId),
    clipboard: { writeText: async () => {} },
  })
  expect(ok).toBe(true)
  expect(exported).toEqual(['ctx-63e562bf'])
})

test('copyAgentPrompt does not record the handoff on clipboard failure', async () => {
  const exported: string[] = []
  const denied = await copyAgentPrompt({
    text: '# Handoff',
    ctxId: 'ctx-63e562bf',
    onExportHandoff: (ctxId) => exported.push(ctxId),
    clipboard: {
      writeText: async () => {
        throw new Error('permission denied')
      },
    },
  })
  expect(denied).toBe(false)
  expect(exported).toEqual([])
})

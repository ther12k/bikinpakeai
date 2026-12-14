/**
 * Copy text to the clipboard, reporting success instead of throwing.
 * Clipboard access can be unavailable (non-secure context, denied
 * permission, older browser) — callers show a fallback message and the
 * user can still download the same content as a file.
 */
export async function copyTextToClipboard(
  text: string,
  clipboard: Pick<Clipboard, 'writeText'> | undefined =
    typeof navigator === 'undefined' ? undefined : navigator.clipboard,
): Promise<boolean> {
  if (!clipboard) return false
  try {
    await clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * Copy the agent prompt and record the handoff as exported ONLY when the
 * copy actually succeeded — a failed copy must not mark the ctx as
 * handed off (the stored handoff ctx gates result expiry messaging).
 * Extracted from WorkflowStages so the callback contract is testable.
 */
export async function copyAgentPrompt(input: {
  text: string
  ctxId: string
  onExportHandoff: (ctxId: string) => void
  clipboard?: Pick<Clipboard, 'writeText'> | undefined
}): Promise<boolean> {
  const copied = await copyTextToClipboard(input.text, input.clipboard)
  if (copied) input.onExportHandoff(input.ctxId)
  return copied
}

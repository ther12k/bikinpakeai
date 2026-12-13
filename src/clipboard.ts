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

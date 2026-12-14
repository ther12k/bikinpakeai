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
 * Ordering guard for export actions (Dot PR #16 P2): every export
 * (copy prompt, download handoff.md/.json) begins a new generation
 * for a workspace owner (project). An async copy that finishes after
 * a newer export — or after the workspace switched/unmounted — is
 * stale: its completion must not overwrite the newer export's
 * persisted run record.
 */
export class ExportOrderGuard {
  #generation = 0
  #owner: string | null = null

  /** Start an export for `owner`; returns its generation token. Any
   * earlier unfinished export for any owner becomes stale. */
  begin(owner: string): number {
    this.#owner = owner
    return ++this.#generation
  }

  isCurrent(generation: number, owner: string): boolean {
    return generation === this.#generation && owner === this.#owner
  }

  /** Workspace unmounted/switched: pending completions are stale. */
  invalidate(): void {
    this.#generation++
    this.#owner = null
  }
}

/**
 * Copy the agent prompt and record the handoff as exported ONLY when the
 * copy actually succeeded — a failed copy must not mark the ctx/run as
 * handed off (the stored handoff ctx gates result expiry messaging and
 * the stored run gates v3 result binding). When `isCurrent` is given
 * it is rechecked AFTER the clipboard await: a copy superseded by a
 * newer export (or a workspace switch) during the await does not
 * record its run over the newer one; `onStale` fires instead so the
 * caller can warn that the clipboard may hold the older prompt.
 * Extracted from WorkflowStages so the callback contract is testable.
 */
export async function copyAgentPrompt<R>(input: {
  text: string
  ctxId: string
  /** Exported run record to persist alongside the ctx (PR #16). */
  run?: R
  onExportHandoff: (ctxId: string, run?: R) => void
  clipboard?: Pick<Clipboard, 'writeText'> | undefined
  /** Ordering guard rechecked after the await (export generation +
   * workspace owner). Absent = always current. */
  isCurrent?: () => boolean
  onStale?: () => void
}): Promise<boolean> {
  const copied = await copyTextToClipboard(input.text, input.clipboard)
  if (copied) {
    if (input.isCurrent && !input.isCurrent()) input.onStale?.()
    else input.onExportHandoff(input.ctxId, input.run)
  }
  return copied
}

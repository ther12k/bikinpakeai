/**
 * Copy text to the clipboard, distinguishing denial from uncertainty.
 * Clipboard access can be unavailable (non-secure context, denied
 * permission, older browser) — callers show a fallback message and the
 * user can still download the same content as a file.
 */
export async function writeClipboardText(
  text: string,
  clipboard?: Pick<Clipboard, 'writeText'>,
): Promise<'written' | 'not-written' | 'unknown'> {
  try {
    const target = clipboard ?? (typeof navigator === 'undefined' ? undefined : navigator.clipboard)
    if (!target) return 'not-written'
    await target.writeText(text)
    return 'written'
  } catch (error) {
    return error instanceof DOMException && error.name === 'NotAllowedError' ? 'not-written' : 'unknown'
  }
}

export async function copyTextToClipboard(text: string, clipboard?: Pick<Clipboard, 'writeText'>): Promise<boolean> {
  return await writeClipboardText(text, clipboard) === 'written'
}

/**
 * UI feedback guard for clipboard actions. The project export ledger
 * independently orders successful exports, including stale copies.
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
 * copy actually succeeded — even if its UI is no longer current.
 * `onExportHandoff` submits the success for project-level ordering;
 * `onStale` only lets the caller adjust its feedback.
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
    input.onExportHandoff(input.ctxId, input.run)
    if (input.isCurrent && !input.isCurrent()) input.onStale?.()
  }
  return copied
}

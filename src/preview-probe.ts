// Localhost preview probe (M2 slice 3, docs/LOCAL-BRIDGE.md).
// Pure validation/label logic shared by the bridge (which performs the
// one read-only HTTP GET) and the workspace (which labels the result).
//
// The bridge never starts a dev server and never executes commands.
// The user explicitly provides a loopback URL for a server they started
// themselves; the bridge only checks reachability. That makes this an
// SSRF-shaped feature, so the guard is strict:
// - http(s) loopback host literals only (127.0.0.1 / localhost / ::1)
// - an explicit port is required (the user-confirmed allowlist entry)
// - no credentials, no fragment
// - redirects are followed manually, same-origin only, max 3 — a
//   redirect to a non-loopback (or different loopback) origin is refused

export type PreviewProbe = {
  /** User-provided URL, normalized. */
  url: string
  /** URL after same-origin redirects. */
  finalUrl: string
  reachable: boolean
  /** HTTP status, or null when the request never completed. */
  status: number | null
  title: string | null
  contentType: string | null
  redirects: number
  latencyMs: number
  checkedAt: string
  /** Repo HEAD the bridge observed at probe time (pin for the label). */
  repoHead: string
  branch: string
  dirty: boolean
  error?: string
}

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1', '[::1]']

export function validatePreviewUrl(
  input: unknown,
): { ok: true; url: URL } | { ok: false; error: string } {
  if (typeof input !== 'string' || !input.trim())
    return { ok: false, error: 'preview URL is required' }
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return { ok: false, error: 'preview URL is not a valid URL' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return { ok: false, error: 'preview URL must be http(s)' }
  if (!LOOPBACK_HOSTS.includes(url.hostname))
    return {
      ok: false,
      error: 'preview URL must be loopback (127.0.0.1, localhost, or ::1)',
    }
  if (!url.port)
    return {
      ok: false,
      error: 'preview URL must include the explicit port of your dev server',
    }
  const port = Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return { ok: false, error: 'preview port is out of range' }
  if (url.username || url.password)
    return { ok: false, error: 'preview URL must not contain credentials' }
  if (url.hash)
    return { ok: false, error: 'preview URL must not contain a fragment' }
  return { ok: true, url }
}

/** A redirect target is acceptable only on the exact same origin. */
export function validateRedirect(
  from: URL,
  location: string,
): { ok: true; url: URL } | { ok: false; error: string } {
  let next: URL
  try {
    next = new URL(location, from)
  } catch {
    return { ok: false, error: 'preview redirect is not a valid URL' }
  }
  const checked = validatePreviewUrl(next.toString())
  if (!checked.ok)
    return { ok: false, error: `preview redirect refused: ${checked.error}` }
  if (checked.url.origin !== from.origin)
    return {
      ok: false,
      error: 'preview redirect to a different origin is refused',
    }
  return checked
}

const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")

/** Extract <title> from a bounded HTML prefix; null when absent. */
export function extractTitle(html: string): string | null {
  const match = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html)
  if (!match) return null
  const title = decodeEntities(match[1]).replace(/\s+/g, ' ').trim()
  return title || null
}

export type PreviewEvidence =
  | { label: 'Locally verified'; detail: string }
  | { label: 'Preview reachable'; detail: string }
  | { label: 'Preview offline'; detail: string }
  | { label: 'Not probed'; detail: string }

/** "Locally verified" is earned only by an actually-executed probe that
 * passed against the same HEAD the run is Repo matched to. A reachable
 * preview on an unmatched/dirty/moved revision is just reachable —
 * it never raises the run's evidence label or the release gate. */
export function previewEvidence(input: {
  probe: PreviewProbe | null
  repoHead: string | null
  evidenceLabel: string
}): PreviewEvidence {
  const { probe } = input
  if (!probe)
    return {
      label: 'Not probed',
      detail: 'Start your dev server, enter its loopback URL, and probe it via the bridge.',
    }
  if (!probe.reachable || probe.status === null || probe.status >= 400)
    return {
      label: 'Preview offline',
      detail: probe.error
        ? `Probe failed: ${probe.error}`
        : `Probe returned HTTP ${probe.status}.`,
    }
  if (
    input.evidenceLabel === 'Repo matched' &&
    input.repoHead !== null &&
    probe.repoHead === input.repoHead &&
    !probe.dirty
  )
    return {
      label: 'Locally verified',
      detail: `Bridge probe passed (HTTP ${probe.status}) against matched HEAD ${probe.repoHead.slice(0, 7)}.`,
    }
  return {
    label: 'Preview reachable',
    detail:
      input.repoHead !== null && probe.repoHead !== input.repoHead
        ? 'Preview answered, but HEAD moved since the probe — re-probe to verify the current revision.'
        : 'Preview answered; Locally verified requires a Repo matched run on a clean tree at the probed HEAD.',
  }
}

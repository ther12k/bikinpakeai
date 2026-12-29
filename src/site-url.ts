/**
 * Build-time SITE_URL handling for social meta (local only).
 *
 * Without SITE_URL the built HTML keeps root-relative /og.png and
 * makes no domain claim. When the operator builds with an explicit
 * SITE_URL (their own deploy decision), og:image/twitter:image are
 * rewritten to absolute URLs under it and og:url is added. Nothing
 * here picks or implies a domain on its own.
 */
export function normalizeSiteUrl(raw: string | undefined): string | null {
  const value = raw?.trim()
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`SITE_URL is not a valid URL: ${value}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error(`SITE_URL must be http(s), got ${url.protocol}`)
  if (url.username || url.password)
    throw new Error('SITE_URL must not contain credentials')
  if (url.search || url.hash)
    throw new Error('SITE_URL must not contain a query or fragment')
  return url.href.replace(/\/+$/, '')
}

export function applySiteUrl(html: string, rawSiteUrl: string | undefined): string {
  const siteUrl = normalizeSiteUrl(rawSiteUrl)
  if (!siteUrl) return html
  const absolute = `${siteUrl}/og.png`
  // Vite may already have rebased /og.png to ./og.png by transform time.
  let out = html
  for (const attr of ['property="og:image"', 'name="twitter:image"'])
    for (const rel of ['/og.png', './og.png'])
      out = out.split(`${attr} content="${rel}"`).join(`${attr} content="${absolute}"`)
  if (!out.includes('property="og:url"'))
    out = out.replace(
      '<meta property="og:type" content="website" />',
      `<meta property="og:type" content="website" />\n    <meta property="og:url" content="${siteUrl}/" />`,
    )
  return out
}

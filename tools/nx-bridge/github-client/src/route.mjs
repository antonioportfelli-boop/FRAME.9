/**
 * Route templates. `{name}` expands to a single encoded path segment and
 * `{+name}` expands to a slash-separated value whose segments are encoded
 * individually (used for content paths and ref names that contain `/`).
 */

const PLACEHOLDER_RE = /\{(\+?)([A-Za-z_][A-Za-z0-9_]*)\}/g

export function encodeSegments(value) {
  return String(value)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/** Returns the placeholder names used by a template, in order. */
export function routeParams(template) {
  const names = []
  for (const match of String(template).matchAll(PLACEHOLDER_RE)) names.push(match[2])
  return names
}

/**
 * Expands `template` with `params`. Returns `null` if a placeholder has no
 * value, so callers can reject rather than request a malformed path.
 */
export function expandRoute(template, params) {
  let missing = false
  const path = String(template).replace(PLACEHOLDER_RE, (_, plus, name) => {
    const value = params?.[name]
    if (value === undefined || value === null || value === '') {
      if (plus) return ''
      missing = true
      return ''
    }
    return plus ? encodeSegments(value) : encodeURIComponent(String(value))
  })
  if (missing) return null
  return path.replace(/\/+$/, '') || '/'
}

/** Serialises a query object deterministically (sorted keys, no empties). */
export function canonicalQuery(query) {
  const out = {}
  if (!query || typeof query !== 'object') return out
  for (const key of Object.keys(query).sort()) {
    const value = query[key]
    if (value === undefined || value === null || value === '') continue
    out[key] = typeof value === 'boolean' ? String(value) : value
  }
  return out
}

export function formatQueryString(query) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(canonicalQuery(query))) params.set(key, String(value))
  const text = params.toString()
  return text ? `?${text}` : ''
}

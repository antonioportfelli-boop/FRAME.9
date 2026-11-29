/**
 * Minimal path router for the fake server.
 *
 * Patterns use `:name` for one segment and `*name` for one or more segments.
 * A splat may be followed by fixed suffix segments (`/commits/*ref/status`),
 * which are matched from the end of the path.
 */

export function compilePattern(pattern) {
  const segments = pattern.split('/').filter(Boolean)
  const splat = segments.findIndex((s) => s.startsWith('*'))
  return Object.freeze({ pattern, segments, splat })
}

/** Splits and percent-decodes a request path; returns null if malformed. */
export function splitPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  const out = []
  for (const raw of path.split('/').slice(1)) {
    if (raw === '') continue
    try {
      out.push(decodeURIComponent(raw))
    } catch {
      return null
    }
  }
  return out
}

function matchFixed(patternSegs, pathSegs, params) {
  if (patternSegs.length !== pathSegs.length) return false
  for (let i = 0; i < patternSegs.length; i += 1) {
    const p = patternSegs[i]
    if (p.startsWith(':')) params[p.slice(1)] = pathSegs[i]
    else if (p !== pathSegs[i]) return false
  }
  return true
}

export function matchPattern(compiled, pathSegs) {
  const params = {}
  if (compiled.splat === -1) return matchFixed(compiled.segments, pathSegs, params) ? params : null
  const prefix = compiled.segments.slice(0, compiled.splat)
  const suffix = compiled.segments.slice(compiled.splat + 1)
  if (pathSegs.length < prefix.length + suffix.length + 1) return null
  if (!matchFixed(prefix, pathSegs.slice(0, prefix.length), params)) return null
  if (!matchFixed(suffix, pathSegs.slice(pathSegs.length - suffix.length), params)) return null
  params[compiled.segments[compiled.splat].slice(1)] = pathSegs.slice(prefix.length, pathSegs.length - suffix.length).join('/')
  return params
}

/**
 * @param {Array<[string, Function]>} routes ordered most-specific first
 */
export function createRouter(routes) {
  const compiled = routes.map(([pattern, handler]) => ({ ...compilePattern(pattern), handler }))
  return function route(path) {
    const segs = splitPath(path)
    if (!segs) return { error: 'malformed_path' }
    for (const entry of compiled) {
      const params = matchPattern(entry, segs)
      if (params) return { handler: entry.handler, params, pattern: entry.pattern }
    }
    return null
  }
}

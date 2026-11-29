/** Human and machine renderings of validator error lists. Pure helpers. */

/** One line per error: `<code> at <path>: <message>`. */
export function formatErrors(errors, { max = 20 } = {}) {
  if (!Array.isArray(errors) || errors.length === 0) return 'valid'
  const lines = errors.slice(0, max).map((e) => `${e.code} at ${e.instancePath === '' ? '(root)' : e.instancePath}: ${e.message}`)
  if (errors.length > max) lines.push(`... ${errors.length - max} more`)
  return lines.join('\n')
}

/** `{ code: count }`, keys sorted for stable output. */
export function countByCode(errors) {
  const counts = {}
  for (const e of Array.isArray(errors) ? errors : []) counts[e.code] = (counts[e.code] ?? 0) + 1
  return Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((k) => [k, counts[k]]),
  )
}

/** Group errors by instancePath, preserving first-seen order. */
export function groupByPath(errors) {
  const groups = new Map()
  for (const e of Array.isArray(errors) ? errors : []) {
    if (!groups.has(e.instancePath)) groups.set(e.instancePath, [])
    groups.get(e.instancePath).push(e)
  }
  return [...groups.entries()].map(([instancePath, list]) => ({ instancePath, codes: list.map((e) => e.code) }))
}

/**
 * Collapse composite errors: drop `all_of_failed`, `if_then_failed` and
 * `if_else_failed` wrappers when a more specific error at the same path exists.
 */
export function primaryErrors(errors) {
  const list = Array.isArray(errors) ? errors : []
  const wrappers = new Set(['all_of_failed', 'if_then_failed', 'if_else_failed'])
  const specificPaths = new Set(list.filter((e) => !wrappers.has(e.code)).map((e) => e.instancePath))
  return list.filter((e) => !wrappers.has(e.code) || !specificPaths.has(e.instancePath))
}

/** Compact JSON-safe projection, safe to log (no instance values, no params). */
export function toLogRecord(errors) {
  return (Array.isArray(errors) ? errors : []).map((e) => ({ code: e.code, path: e.instancePath, keyword: e.keyword }))
}

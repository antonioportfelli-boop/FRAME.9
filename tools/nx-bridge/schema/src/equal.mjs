/** Structural JSON equality and stable hashing used by const/enum/uniqueItems. */

export function jsonEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (typeof a === 'number') return Number.isNaN(a) && Number.isNaN(b)
  if (a === null || b === null || typeof a !== 'object') return false
  const aArr = Array.isArray(a)
  if (aArr !== Array.isArray(b)) return false
  if (aArr) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false
    return true
  }
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false
    if (!jsonEqual(a[k], b[k])) return false
  }
  return true
}

/**
 * Key-sorted serialisation; equal JSON values produce equal strings. Used to
 * bucket array items so uniqueItems is O(n log n) rather than O(n^2).
 */
export function stableKey(value) {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableKey(value[k])}`)
      .join(',')}}`
  }
  if (typeof value === 'number' && Object.is(value, -0)) return '0'
  return JSON.stringify(value) ?? 'null'
}

/** Return the index pair of the first duplicate, or null. */
export function firstDuplicate(items) {
  const seen = new Map()
  for (let i = 0; i < items.length; i++) {
    const k = stableKey(items[i])
    if (seen.has(k)) return [seen.get(k), i]
    seen.set(k, i)
  }
  return null
}

export function jsonTypeOf(v) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

/** Deep-freeze a JSON value in place and return it. */
export function deepFreeze(value) {
  const stack = [value]
  const seen = new Set()
  while (stack.length) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object' || seen.has(v)) continue
    seen.add(v)
    Object.freeze(v)
    for (const k of Object.keys(v)) stack.push(v[k])
  }
  return value
}

/** Deep clone of plain JSON data (no prototype carry-over). */
export function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const k of Object.keys(value)) {
      Object.defineProperty(out, k, { value: cloneJson(value[k]), enumerable: true, writable: true, configurable: true })
    }
    return out
  }
  return value
}

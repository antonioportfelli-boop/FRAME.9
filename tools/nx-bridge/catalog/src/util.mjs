/**
 * Small, dependency-free helpers used across the catalog lane.
 * Pure functions only: no I/O, no clock, no randomness.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Recursively freezes plain objects and arrays. Returns the same reference. */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item)
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return Object.freeze(value)
}

/**
 * JSON-safe deep clone. Drops functions, symbols and undefined object members,
 * converts non-finite numbers to null. Never throws; cyclic input yields null.
 */
export function jsonClone(value) {
  const seen = new WeakSet()
  function walk(v) {
    if (v === null) return null
    if (typeof v === 'number') return Number.isFinite(v) ? v : null
    if (typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'bigint') return v.toString()
    if (typeof v !== 'object') return undefined
    if (seen.has(v)) throw new Error('cycle')
    seen.add(v)
    let out
    if (Array.isArray(v)) {
      out = v.map((item) => {
        const w = walk(item)
        return w === undefined ? null : w
      })
    } else {
      out = {}
      for (const key of Object.keys(v)) {
        const w = walk(v[key])
        if (w !== undefined) out[key] = w
      }
    }
    seen.delete(v)
    return out
  }
  try {
    const result = walk(value)
    return result === undefined ? null : result
  } catch {
    return null
  }
}

export function digestOf(value) {
  return sha256Hex(canonicalize(value))
}

export function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

export function asTrimmed(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

export function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

export function asArray(value) {
  return Array.isArray(value) ? value : []
}

export function uniqueStrings(values) {
  const out = []
  const seen = new Set()
  for (const v of asArray(values)) {
    if (typeof v !== 'string') continue
    const t = v.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/**
 * Total order over JSON-like scalars used by sort():
 * null/undefined < booleans < numbers < strings. Strings compare by code unit
 * (never the host locale). With `caseInsensitive` they compare case-folded
 * first and fall back to a case-sensitive comparison only on a tie.
 */
export function compareScalars(a, b, { caseInsensitive = true } = {}) {
  const rank = (v) => (v === null || v === undefined ? 0 : typeof v === 'boolean' ? 1 : typeof v === 'number' ? 2 : 3)
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  if (ra === 0) return 0
  if (ra === 1 || ra === 2) {
    const na = Number(a)
    const nb = Number(b)
    return na === nb ? 0 : na < nb ? -1 : 1
  }
  let sa = String(a)
  let sb = String(b)
  if (caseInsensitive) {
    const fa = sa.toLowerCase()
    const fb = sb.toLowerCase()
    if (fa !== fb) {
      sa = fa
      sb = fb
    }
  }
  return sa === sb ? 0 : sa < sb ? -1 : 1
}

/** Reads a dotted path (`currentDeploy.state`) from a plain object. */
export function getPath(obj, path) {
  if (typeof path !== 'string' || !path) return undefined
  let cur = obj
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined
    cur = cur[part]
  }
  return cur
}

/** Stable sort that never mutates the input array. */
export function stableSort(items, compare) {
  return asArray(items)
    .map((item, index) => ({ item, index }))
    .sort((x, y) => compare(x.item, y.item) || x.index - y.index)
    .map((entry) => entry.item)
}

/** Deterministic request id from a seed and a monotonically increasing counter. */
export function deterministicId(prefix, seed, counter) {
  return `${prefix}_${sha256Hex(`${seed ?? ''}:${counter}`).slice(0, 24)}`
}

/** Returns a new object with keys in sorted order, recursively. */
export function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key])
    return out
  }
  return value
}

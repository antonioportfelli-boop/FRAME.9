/**
 * Hostile-input inspector. Walks an instance iteratively (no recursion, so a
 * 100k-deep payload cannot blow the stack) and reports anything that is not
 * safe plain JSON: prototype-polluting keys, unpaired surrogates, cycles,
 * non-JSON values and resource-limit breaches.
 *
 * The inspector never throws and never mutates its input.
 */
import { makeError } from './error-codes.mjs'
import { appendPointer } from './pointer.mjs'

export const DEFAULT_LIMITS = Object.freeze({
  maxDepth: 64,
  maxNodes: 100_000,
  maxStringBytes: 1_048_576,
  maxErrors: 50,
})

export const PROTOTYPE_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype'])

/** True when `s` contains a high surrogate not followed by a low one, or a stray low surrogate. */
export function hasLoneSurrogate(s) {
  if (typeof s !== 'string') return false
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
      if (n >= 0xdc00 && n <= 0xdfff) {
        i++
        continue
      }
      return true
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true
  }
  return false
}

/** UTF-8 byte length without allocating a Buffer for every string. */
export function utf8Length(s) {
  let bytes = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) bytes += 1
    else if (c < 0x800) bytes += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const n = s.charCodeAt(i + 1)
      if (n >= 0xdc00 && n <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function describeType(v) {
  if (v === undefined) return 'undefined'
  if (typeof v === 'number') return Number.isNaN(v) ? 'NaN' : 'non-finite number'
  if (typeof v === 'object') return v?.constructor?.name ? `instance of ${v.constructor.name}` : 'exotic object'
  return typeof v
}

/**
 * Inspect `value` and return `{ ok, errors, stats }`.
 * `stats` = `{ nodes, maxDepth }` for observability.
 */
export function inspectInstance(value, limits = {}) {
  const lim = { ...DEFAULT_LIMITS, ...pickLimits(limits) }
  const errors = []
  const push = (code, instancePath, params) => {
    if (errors.length < lim.maxErrors) errors.push(makeError(code, { instancePath, keyword: 'hostile', params }))
  }
  const stack = [{ v: value, path: '', depth: 0 }]
  const onPath = new Set()
  let nodes = 0
  let deepest = 0
  let aborted = false

  while (stack.length > 0) {
    const frame = stack.pop()
    if (frame.exit) {
      onPath.delete(frame.v)
      continue
    }
    const { v, path, depth } = frame
    nodes++
    if (depth > deepest) deepest = depth
    if (nodes > lim.maxNodes) {
      push('node_limit_exceeded', path, { limit: lim.maxNodes })
      aborted = true
      break
    }
    if (depth > lim.maxDepth) {
      push('depth_exceeded', path, { limit: lim.maxDepth })
      aborted = true
      break
    }
    if (v === null || typeof v === 'boolean') continue
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) push('non_json_value', path, { found: describeType(v) })
      continue
    }
    if (typeof v === 'string') {
      if (hasLoneSurrogate(v)) push('lone_surrogate', path, {})
      if (v.length > lim.maxStringBytes || utf8Length(v) > lim.maxStringBytes) {
        push('string_limit_exceeded', path, { limit: lim.maxStringBytes })
      }
      continue
    }
    if (typeof v !== 'object') {
      push('non_json_value', path, { found: describeType(v) })
      continue
    }
    if (!Array.isArray(v) && !isPlainObject(v)) {
      push('non_json_value', path, { found: describeType(v) })
      continue
    }
    if (onPath.has(v)) {
      push('cycle_detected', path, {})
      continue
    }
    onPath.add(v)
    stack.push({ exit: true, v })
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) {
        if (!Object.prototype.hasOwnProperty.call(v, i)) {
          push('non_json_value', appendPointer(path, i), { found: 'array hole' })
          continue
        }
        stack.push({ v: v[i], path: appendPointer(path, i), depth: depth + 1 })
      }
      continue
    }
    if (Object.getOwnPropertySymbols(v).length > 0) push('non_json_value', path, { found: 'symbol key' })
    const keys = Object.keys(v)
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i]
      const childPath = appendPointer(path, k)
      if (PROTOTYPE_KEYS.includes(k)) push('prototype_key', childPath, { key: k })
      if (hasLoneSurrogate(k)) push('lone_surrogate', childPath, { inKey: true })
      const desc = Object.getOwnPropertyDescriptor(v, k)
      if (desc && (desc.get || desc.set)) {
        push('non_json_value', childPath, { found: 'accessor property' })
        continue
      }
      stack.push({ v: v[k], path: childPath, depth: depth + 1 })
    }
  }
  return Object.freeze({
    ok: errors.length === 0,
    aborted,
    errors: Object.freeze(errors),
    stats: Object.freeze({ nodes, maxDepth: deepest }),
  })
}

function pickLimits(limits) {
  const out = {}
  if (!limits || typeof limits !== 'object') return out
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    const n = limits[key]
    if (Number.isInteger(n) && n > 0) out[key] = n
  }
  return out
}

export function normalizeLimits(limits) {
  return Object.freeze({ ...DEFAULT_LIMITS, ...pickLimits(limits) })
}

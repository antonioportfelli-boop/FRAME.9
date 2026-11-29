/** Safe inspection of policy requests. Hostile values fail closed; never throws. */
import { types } from 'node:util'

export const MAX_DEPTH = 12
export const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'prototype', 'constructor'])

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isProxyValue(value) {
  try {
    return Boolean(value) && typeof value === 'object' && types.isProxy(value)
  } catch {
    return true
  }
}

/**
 * A JSON-like plain object: Object.prototype, not array/proxy/class/null-proto.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  try {
    if (value === null || typeof value !== 'object') return false
    if (Array.isArray(value)) return false
    if (isProxyValue(value)) return false
    if (Object.getPrototypeOf(value) !== Object.prototype) return false
    if (typeof value.then === 'function') return false
    return true
  } catch {
    return false
  }
}

/**
 * A plain array of inspectable cells (Array.prototype only).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainArray(value) {
  try {
    if (!Array.isArray(value)) return false
    if (isProxyValue(value)) return false
    if (Object.getPrototypeOf(value) !== Array.prototype) return false
    return true
  } catch {
    return false
  }
}

function ownKeys(value) {
  return Reflect.ownKeys(value).filter((k) => typeof k === 'string')
}

/**
 * Walk a candidate request (or nested value) and reject hostility.
 * Arrays are allowed only as nested values, never as the root request.
 *
 * @param {unknown} value
 * @param {{ root?: boolean, maxDepth?: number }} [opts]
 * @returns {{ ok: true, value: unknown } | { ok: false, reason: string }}
 */
export function inspectValue(value, opts = {}) {
  const root = opts.root === true
  const maxDepth = Number.isFinite(opts.maxDepth) ? opts.maxDepth : MAX_DEPTH
  try {
    return walk(value, 0, new WeakSet(), root, maxDepth)
  } catch {
    return { ok: false, reason: 'hostile_input' }
  }
}

function walk(value, depth, seen, root, maxDepth) {
  if (depth > maxDepth) return { ok: false, reason: 'depth_exceeded' }

  if (value === null || value === undefined) {
    if (root) return { ok: false, reason: 'non_plain_request' }
    return { ok: true, value }
  }

  const typ = typeof value
  if (typ === 'string' || typ === 'boolean') return { ok: true, value }
  if (typ === 'number') {
    if (!Number.isFinite(value)) return { ok: false, reason: 'non_plain_request' }
    return { ok: true, value }
  }
  if (typ !== 'object') return { ok: false, reason: 'non_plain_request' }

  if (isProxyValue(value)) return { ok: false, reason: 'proxy_input' }

  if (Array.isArray(value)) {
    if (root) return { ok: false, reason: 'array_request' }
    if (!isPlainArray(value)) return { ok: false, reason: 'non_plain_request' }
    if (seen.has(value)) return { ok: false, reason: 'cyclic_input' }
    seen.add(value)
    const out = []
    const len = value.length
    for (let i = 0; i < len; i++) {
      let cell
      try {
        cell = value[i]
      } catch {
        return { ok: false, reason: 'throwing_getter' }
      }
      const inner = walk(cell, depth + 1, seen, false, maxDepth)
      if (!inner.ok) return inner
      out.push(inner.value)
    }
    return { ok: true, value: out }
  }

  if (!isPlainObject(value)) return { ok: false, reason: 'non_plain_request' }
  if (seen.has(value)) return { ok: false, reason: 'cyclic_input' }
  seen.add(value)

  const names = ownKeys(value)
  for (const name of names) {
    if (FORBIDDEN_KEYS.includes(name)) return { ok: false, reason: 'forbidden_key' }
    let descriptor
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, name)
    } catch {
      return { ok: false, reason: 'throwing_getter' }
    }
    if (!descriptor) return { ok: false, reason: 'hostile_input' }
    if (descriptor.get || descriptor.set) {
      try {
        void value[name]
      } catch {
        return { ok: false, reason: 'throwing_getter' }
      }
    }
  }

  const copy = {}
  for (const name of names) {
    let cell
    try {
      cell = value[name]
    } catch {
      return { ok: false, reason: 'throwing_getter' }
    }
    const inner = walk(cell, depth + 1, seen, false, maxDepth)
    if (!inner.ok) return inner
    copy[name] = inner.value
  }
  return { ok: true, value: copy }
}

/**
 * @param {unknown} request
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, reason: string }}
 */
export function inspectRequest(request) {
  const result = inspectValue(request, { root: true })
  if (!result.ok) return result
  if (!isPlainObject(result.value) && result.value !== null) {
    return { ok: false, reason: 'non_plain_request' }
  }
  if (!isPlainObject(request)) return { ok: false, reason: 'non_plain_request' }
  return /** @type {{ ok: true, value: Record<string, unknown> }} */ (result)
}

export function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      for (const item of value) deepFreeze(item, seen)
    } else {
      for (const key of Object.keys(value)) deepFreeze(value[key], seen)
    }
    Object.freeze(value)
  } catch {
    try {
      Object.freeze(value)
    } catch {
      /* fail closed later if a caller needs a frozen result */
    }
  }
  return value
}

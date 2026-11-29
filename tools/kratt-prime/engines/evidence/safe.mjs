/**
 * Hostile-input sanitizer: copies an untrusted value into plain JSON data or reports why it cannot.
 * Rejects cycles, accessors, symbols, non-plain prototypes, non-finite numbers and oversized trees.
 * Never throws.
 */
export const LIMITS = Object.freeze({
  maxDepth: 32,
  maxNodes: 20000,
  maxString: 16384,
  maxKeys: 256,
  maxArray: 1024,
})

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

class DataError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export function toPlainData(value, limits = LIMITS) {
  const state = { nodes: 0, seen: new Set() }
  try {
    return { ok: true, value: walk(value, 0, state, limits) }
  } catch (error) {
    return { ok: false, reason: error instanceof DataError ? error.code : 'input_unreadable' }
  }
}

function walk(value, depth, state, limits) {
  state.nodes += 1
  if (state.nodes > limits.maxNodes) throw new DataError('too_large')
  if (depth > limits.maxDepth) throw new DataError('too_deep')
  if (value === null) return null
  switch (typeof value) {
    case 'boolean':
      return value
    case 'number':
      if (!Number.isFinite(value)) throw new DataError('non_finite_number')
      return Object.is(value, -0) ? 0 : value
    case 'string':
      if (value.length > limits.maxString) throw new DataError('string_too_long')
      return value
    case 'object':
      break
    default:
      throw new DataError('unsupported_type')
  }
  if (state.seen.has(value)) throw new DataError('cycle')
  state.seen.add(value)
  let out
  if (Array.isArray(value)) {
    if (value.length > limits.maxArray) throw new DataError('array_too_long')
    out = []
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i)
      if (!desc) throw new DataError('sparse_array')
      if (!('value' in desc)) throw new DataError('accessor_property')
      out.push(walk(desc.value, depth + 1, state, limits))
    }
  } else {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) throw new DataError('non_plain_object')
    const keys = Reflect.ownKeys(value)
    if (keys.length > limits.maxKeys) throw new DataError('too_many_keys')
    out = {}
    for (const key of keys) {
      if (typeof key !== 'string') throw new DataError('symbol_key')
      if (FORBIDDEN_KEYS.has(key)) throw new DataError('forbidden_key')
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (!desc || !('value' in desc)) throw new DataError('accessor_property')
      if (!desc.enumerable) throw new DataError('hidden_property')
      out[key] = walk(desc.value, depth + 1, state, limits)
    }
  }
  state.seen.delete(value)
  return out
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isNonEmptyString(value, max = 4096) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

export function hasOnlyKeys(obj, allowed) {
  return Object.keys(obj).every((key) => allowed.includes(key))
}

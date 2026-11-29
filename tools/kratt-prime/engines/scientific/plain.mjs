/** Hostile-key and plain-object guards. No prototype mutation. */

export const HOSTILE_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype'])

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isHostileKey(key) {
  return HOSTILE_KEYS.includes(String(key))
}

export function hasCycle(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return false
  if (seen.has(value)) return true
  seen.add(value)
  const children = Array.isArray(value) ? value : Object.keys(value).map((k) => value[k])
  for (const child of children) {
    if (hasCycle(child, seen)) return true
  }
  seen.delete(value)
  return false
}

export function walkHostile(value, depth = 0, maxDepth = 32) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      return 'non_json_value'
    }
    return null
  }
  if (depth > maxDepth) return 'too_deep'
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = walkHostile(item, depth + 1, maxDepth)
      if (hit) return hit
    }
    return null
  }
  if (!isPlainObject(value)) return 'non_plain_object'
  for (const key of Object.keys(value)) {
    if (isHostileKey(key)) return 'hostile_key'
    const hit = walkHostile(value[key], depth + 1, maxDepth)
    if (hit) return hit
  }
  return null
}

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item)
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return Object.freeze(value)
}

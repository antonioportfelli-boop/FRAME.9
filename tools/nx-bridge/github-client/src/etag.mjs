/**
 * Bounded in-memory ETag cache for conditional GET requests.
 *
 * Entries are keyed by method, path, canonical query, Accept, and the token
 * fingerprint, so a response cached for one identity is never replayed for
 * another. Eviction is least-recently-used.
 */

import { canonicalize } from '../_common/integration-api.mjs'
import { DEFAULTS, LIMITS } from './constants.mjs'

export function etagKey({ method, path, query, accept, identity }) {
  return canonicalize({ m: method, p: path, q: query ?? {}, a: accept ?? '', i: identity ?? 'anonymous' })
}

/**
 * @param {object} [options]
 * @param {number} [options.maxEntries]
 */
export function createEtagCache({ maxEntries = DEFAULTS.etagCacheSize } = {}) {
  const limit = Number.isSafeInteger(maxEntries) && maxEntries > 0 ? Math.min(maxEntries, LIMITS.etagCacheSize) : DEFAULTS.etagCacheSize
  const map = new Map()
  let hits = 0
  let misses = 0
  let stores = 0
  let evictions = 0

  function get(key) {
    if (!map.has(key)) {
      misses += 1
      return null
    }
    const entry = map.get(key)
    map.delete(key)
    map.set(key, entry)
    hits += 1
    return entry
  }

  function peek(key) {
    return map.get(key) ?? null
  }

  function set(key, { etag, data, headers }) {
    if (typeof etag !== 'string' || etag.length === 0 || etag.length > 512) return false
    if (map.has(key)) map.delete(key)
    map.set(key, Object.freeze({ etag, data, headers: Object.freeze({ ...(headers ?? {}) }) }))
    stores += 1
    while (map.size > limit) {
      const oldest = map.keys().next().value
      map.delete(oldest)
      evictions += 1
    }
    return true
  }

  function remove(key) {
    return map.delete(key)
  }

  function clear() {
    map.clear()
  }

  function stats() {
    return Object.freeze({ size: map.size, limit, hits, misses, stores, evictions })
  }

  return Object.freeze({ get, peek, set, delete: remove, clear, stats })
}

/** A cache that stores nothing, used when `etag: false` is configured. */
export function createDisabledEtagCache() {
  return Object.freeze({
    get: () => null,
    peek: () => null,
    set: () => false,
    delete: () => false,
    clear: () => {},
    stats: () => Object.freeze({ size: 0, limit: 0, hits: 0, misses: 0, stores: 0, evictions: 0 }),
  })
}

/**
 * In-memory nonce store with per-entry TTL and a hard capacity.
 *
 * Replay protection depends on remembering a nonce for at least as long as a
 * delivery carrying it could still pass the timestamp window. Evicting a live
 * nonce to make room would silently re-open replay, so when the store is full
 * and nothing has expired it refuses (`full`) and the handler fails closed.
 *
 * Keys are namespaced by source so a GitHub delivery id cannot collide with
 * an nx nonce. Only a sha256 of the nonce is retained.
 */
import { sha256Hex } from '../_common/integration-api.mjs'

export const DEFAULT_NONCE_CAPACITY = 100_000
export const MAX_NONCE_LENGTH = 256

export function createNonceStore({ capacity = DEFAULT_NONCE_CAPACITY, sweepEvery = 1024 } = {}) {
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : DEFAULT_NONCE_CAPACITY
  const entries = new Map()
  let inserts = 0
  const counters = { fresh: 0, replay: 0, full: 0, invalid: 0, swept: 0 }

  function keyOf(namespace, nonce) {
    return `${namespace}:${sha256Hex(nonce)}`
  }

  function sweep(nowMs) {
    let removed = 0
    for (const [k, expiresAt] of entries) {
      if (expiresAt <= nowMs) {
        entries.delete(k)
        removed += 1
      }
    }
    counters.swept += removed
    return removed
  }

  /**
   * Atomically check and record. Returns one of:
   *   { result: 'fresh' } | { result: 'replay' } | { result: 'full' } | { result: 'invalid' }
   */
  function checkAndRecord(namespace, nonce, { nowMs, ttlMs }) {
    if (typeof namespace !== 'string' || !namespace) {
      counters.invalid += 1
      return { result: 'invalid' }
    }
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > MAX_NONCE_LENGTH) {
      counters.invalid += 1
      return { result: 'invalid' }
    }
    if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      counters.invalid += 1
      return { result: 'invalid' }
    }
    const key = keyOf(namespace, nonce)
    const existing = entries.get(key)
    if (existing !== undefined) {
      if (existing > nowMs) {
        counters.replay += 1
        return { result: 'replay' }
      }
      entries.delete(key)
    }
    if (entries.size >= cap) {
      sweep(nowMs)
      if (entries.size >= cap) {
        counters.full += 1
        return { result: 'full' }
      }
    }
    entries.set(key, nowMs + ttlMs)
    inserts += 1
    if (inserts % sweepEvery === 0) sweep(nowMs)
    counters.fresh += 1
    return { result: 'fresh' }
  }

  function has(namespace, nonce, nowMs) {
    if (typeof nonce !== 'string') return false
    const exp = entries.get(keyOf(namespace, nonce))
    return exp !== undefined && exp > nowMs
  }

  return Object.freeze({
    checkAndRecord,
    has,
    sweep,
    size: () => entries.size,
    capacity: cap,
    stats: () => ({ ...counters, size: entries.size, capacity: cap }),
  })
}

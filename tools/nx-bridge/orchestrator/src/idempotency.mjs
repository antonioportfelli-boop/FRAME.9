/**
 * Idempotency store. Maps an idempotency key to the first completed outcome.
 *
 * States: absent -> in_flight -> done. A key that is in_flight or done is a
 * duplicate. Entries expire after `ttlMs` of logical time; expiry is lazy and
 * also available via `sweep`. Capacity is bounded; the oldest done entries are
 * evicted first, in-flight entries are never evicted.
 */

export function createIdempotencyStore({ ttlMs = 24 * 60 * 60 * 1000, capacity = 10_000, now = () => 0 } = {}) {
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : 24 * 60 * 60 * 1000
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 10_000
  const clock = typeof now === 'function' ? now : () => 0
  const entries = new Map()
  let hits = 0
  let evictions = 0

  function expired(e) {
    return e.state === 'done' && clock() - e.doneAt > ttl
  }

  function get(key) {
    const e = entries.get(key)
    if (!e) return null
    if (expired(e)) {
      entries.delete(key)
      return null
    }
    return e
  }

  function evictIfNeeded() {
    if (entries.size < cap) return
    const done = [...entries.entries()].filter(([, e]) => e.state === 'done').sort((a, b) => a[1].doneAt - b[1].doneAt)
    while (entries.size >= cap && done.length) {
      const [k] = done.shift()
      entries.delete(k)
      evictions += 1
    }
  }

  /** Try to claim a key. Returns { claimed: true } or { claimed: false, state, outcome }. */
  function claim(key, owner = '') {
    if (typeof key !== 'string' || !key) return { claimed: false, state: 'invalid', outcome: null }
    const e = get(key)
    if (e) {
      hits += 1
      return { claimed: false, state: e.state, outcome: e.outcome, owner: e.owner }
    }
    evictIfNeeded()
    if (entries.size >= cap) return { claimed: false, state: 'full', outcome: null }
    entries.set(key, { state: 'in_flight', owner: String(owner), claimedAt: clock(), doneAt: 0, outcome: null })
    return { claimed: true, state: 'in_flight' }
  }

  function complete(key, outcome) {
    const e = entries.get(key)
    if (!e || e.state !== 'in_flight') return false
    e.state = 'done'
    e.doneAt = clock()
    e.outcome = outcome ?? null
    return true
  }

  /** Release an in-flight claim without recording an outcome (e.g. to allow a retry). */
  function release(key) {
    const e = entries.get(key)
    if (!e || e.state !== 'in_flight') return false
    entries.delete(key)
    return true
  }

  function sweep() {
    let removed = 0
    for (const [k, e] of entries) {
      if (expired(e)) {
        entries.delete(k)
        removed += 1
      }
    }
    return removed
  }

  return Object.freeze({
    claim,
    complete,
    release,
    get: (key) => {
      const e = get(key)
      return e ? { ...e } : null
    },
    has: (key) => get(key) !== null,
    sweep,
    size: () => entries.size,
    stats: () => ({ size: entries.size, hits, evictions, ttlMs: ttl, capacity: cap }),
  })
}

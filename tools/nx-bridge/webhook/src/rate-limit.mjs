/**
 * Per-source token-bucket rate limiter with an injected clock.
 *
 * Applied before signature verification so that a flood of forged deliveries
 * cannot force unbounded HMAC work. Each source has its own bucket so a noisy
 * provider cannot starve another.
 */

export const DEFAULT_RATE_LIMITS = Object.freeze({
  github: Object.freeze({ capacity: 60, refillPerSecond: 1 }),
  netlify: Object.freeze({ capacity: 30, refillPerSecond: 0.5 }),
  openai: Object.freeze({ capacity: 30, refillPerSecond: 0.5 }),
  nx: Object.freeze({ capacity: 120, refillPerSecond: 2 }),
  unknown: Object.freeze({ capacity: 10, refillPerSecond: 0.1 }),
})

function validLimit(limit) {
  return (
    limit &&
    Number.isFinite(limit.capacity) &&
    limit.capacity > 0 &&
    Number.isFinite(limit.refillPerSecond) &&
    limit.refillPerSecond >= 0
  )
}

export function createRateLimiter({ limits = DEFAULT_RATE_LIMITS } = {}) {
  const config = {}
  for (const [src, def] of Object.entries(DEFAULT_RATE_LIMITS)) {
    const override = limits?.[src]
    config[src] = validLimit(override) ? { capacity: override.capacity, refillPerSecond: override.refillPerSecond } : { ...def }
  }
  const buckets = new Map()
  const counters = {}

  function bucketFor(source, nowMs) {
    const key = Object.prototype.hasOwnProperty.call(config, source) ? source : 'unknown'
    let b = buckets.get(key)
    if (!b) {
      b = { tokens: config[key].capacity, updatedAt: nowMs }
      buckets.set(key, b)
    }
    return { key, b }
  }

  function refill(key, b, nowMs) {
    const elapsed = Math.max(0, nowMs - b.updatedAt) / 1000
    const { capacity, refillPerSecond } = config[key]
    b.tokens = Math.min(capacity, b.tokens + elapsed * refillPerSecond)
    b.updatedAt = Math.max(b.updatedAt, nowMs)
  }

  /** Try to take one token. Returns { ok, remaining, retryAfterMs }. */
  function take(source, nowMs) {
    if (!Number.isFinite(nowMs)) return { ok: false, remaining: 0, retryAfterMs: null, key: 'unknown' }
    const { key, b } = bucketFor(source, nowMs)
    refill(key, b, nowMs)
    counters[key] = counters[key] ?? { allowed: 0, limited: 0 }
    if (b.tokens >= 1) {
      b.tokens -= 1
      counters[key].allowed += 1
      return { ok: true, remaining: Math.floor(b.tokens), retryAfterMs: 0, key }
    }
    counters[key].limited += 1
    const rate = config[key].refillPerSecond
    const retryAfterMs = rate > 0 ? Math.ceil(((1 - b.tokens) / rate) * 1000) : null
    return { ok: false, remaining: 0, retryAfterMs, key }
  }

  function peek(source, nowMs) {
    const { key, b } = bucketFor(source, nowMs)
    refill(key, b, nowMs)
    return { key, tokens: b.tokens, capacity: config[key].capacity }
  }

  return Object.freeze({
    take,
    peek,
    config: () => JSON.parse(JSON.stringify(config)),
    stats: () => JSON.parse(JSON.stringify(counters)),
  })
}

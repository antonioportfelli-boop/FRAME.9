/**
 * Retry policy.
 *
 * Exponential backoff with seeded full jitter, bounded attempts, and a hard
 * deny list: http_403, denied_side_effect and the other NEVER_RETRY codes are
 * never retried even when a caller lists them in `retryOn`.
 */
import { NEVER_RETRY, isRetryableReason } from './reasons.mjs'

export const DEFAULT_RETRY = Object.freeze({
  maxAttempts: 3,
  baseDelayMs: 200,
  maxDelayMs: 5_000,
  factor: 2,
  jitter: 'full',
  retryOn: Object.freeze([]),
})

export function normalizeRetry(input = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const num = (v, d, min = 0) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : d)
  const retryOn = Array.isArray(src.retryOn) ? src.retryOn.filter((c) => typeof c === 'string' && !NEVER_RETRY.includes(c)) : []
  return Object.freeze({
    maxAttempts: Math.min(10, Math.floor(num(src.maxAttempts, DEFAULT_RETRY.maxAttempts, 1))),
    baseDelayMs: num(src.baseDelayMs, DEFAULT_RETRY.baseDelayMs),
    maxDelayMs: num(src.maxDelayMs, DEFAULT_RETRY.maxDelayMs),
    factor: num(src.factor, DEFAULT_RETRY.factor, 1),
    jitter: src.jitter === 'none' ? 'none' : 'full',
    retryOn: Object.freeze(retryOn),
  })
}

/**
 * @param {object} config see DEFAULT_RETRY
 * @param {{ float: () => number }} rng seeded rng
 */
export function createRetryPolicy(config = {}, rng = null) {
  const cfg = normalizeRetry(config)
  const rand = rng && typeof rng.float === 'function' ? () => rng.float() : () => 0.5

  function eligible(reason) {
    if (typeof reason !== 'string') return false
    if (NEVER_RETRY.includes(reason)) return false
    return isRetryableReason(reason) || cfg.retryOn.includes(reason)
  }

  /**
   * Decide what to do after a failed attempt.
   * @param {{ reason: string, attempt: number, retryAfterMs?: number }} failure attempt is 1-based
   * @returns {{ retry: boolean, delayMs: number, reason: string }}
   */
  function next({ reason, attempt, retryAfterMs } = {}) {
    const n = Number.isInteger(attempt) && attempt > 0 ? attempt : 1
    if (!eligible(reason)) return { retry: false, delayMs: 0, reason: reason ?? 'internal_error', terminal: 'not_retryable' }
    if (n >= cfg.maxAttempts) return { retry: false, delayMs: 0, reason: 'retries_exhausted', terminal: 'max_attempts', lastReason: reason }
    const exp = Math.min(cfg.maxDelayMs, cfg.baseDelayMs * cfg.factor ** (n - 1))
    let delay = cfg.jitter === 'full' ? Math.floor(rand() * exp) : Math.floor(exp)
    if (Number.isFinite(Number(retryAfterMs)) && Number(retryAfterMs) > delay) delay = Math.min(cfg.maxDelayMs, Math.floor(Number(retryAfterMs)))
    return { retry: true, delayMs: delay, reason }
  }

  return Object.freeze({ config: cfg, eligible, next })
}

/** Parse a Retry-After header value (seconds or HTTP date) into ms relative to nowMs. */
export function parseRetryAfter(value, nowMs = 0) {
  if (value === undefined || value === null || value === '') return null
  const s = String(value).trim()
  if (/^\d+$/.test(s)) return Number(s) * 1000
  const t = Date.parse(s)
  if (Number.isFinite(t)) return Math.max(0, t - nowMs)
  return null
}

/**
 * Retry policy: `Retry-After` parsing, rate-limit reset handling and bounded
 * exponential backoff. The policy is deterministic (no jitter) so that a given
 * seed and fault script always produce the same sleeps.
 */

import { DEFAULTS, LIMITS, RETRYABLE_STATUSES } from './constants.mjs'

/**
 * Parses a `Retry-After` value (delta-seconds or HTTP-date) into milliseconds
 * relative to `nowMs`. Returns `null` when absent or unparsable.
 */
export function parseRetryAfter(value, nowMs) {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  if (!text) return null
  if (/^\d+$/.test(text)) {
    const seconds = Number(text)
    return Number.isSafeInteger(seconds) ? seconds * 1000 : null
  }
  if (/^\d+\.\d+$/.test(text)) return null
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return null
  const base = Number.isFinite(nowMs) ? nowMs : 0
  return Math.max(0, at - base)
}

/**
 * Derives a wait from GitHub's primary rate-limit headers when no
 * `Retry-After` is present and the remaining quota is zero.
 */
export function parseRateLimitReset(headers, nowMs) {
  if (!headers) return null
  if (headers['x-ratelimit-remaining'] !== '0') return null
  const reset = headers['x-ratelimit-reset']
  if (typeof reset !== 'string' || !/^\d+$/.test(reset)) return null
  const resetMs = Number(reset) * 1000
  const base = Number.isFinite(nowMs) ? nowMs : 0
  return Math.max(0, resetMs - base)
}

/**
 * Normalises user retry options against hard limits.
 * @returns {{ maxRetries: number, maxRetryAfterMs: number, backoffBaseMs: number, backoffMaxMs: number }}
 */
export function normaliseRetryOptions(options = {}) {
  const pick = (value, fallback, max, min = 0) => (Number.isSafeInteger(value) && value >= min ? Math.min(value, max) : fallback)
  const opts = options && typeof options === 'object' ? options : {}
  return Object.freeze({
    maxRetries: pick(opts.maxRetries, DEFAULTS.maxRetries, LIMITS.maxRetries),
    maxRetryAfterMs: pick(opts.maxRetryAfterMs, DEFAULTS.maxRetryAfterMs, LIMITS.maxRetryAfterMs),
    backoffBaseMs: pick(opts.backoffBaseMs, DEFAULTS.backoffBaseMs, 60_000),
    backoffMaxMs: pick(opts.backoffMaxMs, DEFAULTS.backoffMaxMs, LIMITS.maxRetryAfterMs),
  })
}

export function backoffDelay(attempt, { backoffBaseMs, backoffMaxMs }) {
  const exp = Math.min(30, Math.max(0, attempt - 1))
  return Math.min(backoffMaxMs, backoffBaseMs * 2 ** exp)
}

/**
 * Decides whether a response should be retried.
 *
 * - 403 is never retried (contract: one attempt, then fail closed).
 * - 429 honours `Retry-After` / rate-limit reset, falling back to backoff.
 * - 502/503/504 use `Retry-After` when present, otherwise backoff.
 * - A wait above `maxRetryAfterMs` gives up immediately instead of sleeping.
 *
 * @param {object} input
 * @param {number} input.status HTTP status
 * @param {Record<string,string>} input.headers normalised response headers
 * @param {number} input.attempt 1-based attempt that just completed
 * @param {number} input.nowMs current clock reading
 * @param {ReturnType<typeof normaliseRetryOptions>} input.options
 * @returns {{ retry: boolean, waitMs: number, giveUp: string|null, source: string|null }}
 */
export function decideRetry({ status, headers, attempt, nowMs, options }) {
  if (status === 403 || !RETRYABLE_STATUSES.includes(status)) {
    return { retry: false, waitMs: 0, giveUp: null, source: null }
  }
  const retryAfter = parseRetryAfter(headers?.['retry-after'], nowMs)
  const reset = status === 429 && retryAfter === null ? parseRateLimitReset(headers, nowMs) : null
  let waitMs
  let source
  if (retryAfter !== null) {
    waitMs = retryAfter
    source = 'retry-after'
  } else if (reset !== null) {
    waitMs = reset
    source = 'x-ratelimit-reset'
  } else {
    waitMs = backoffDelay(attempt, options)
    source = 'backoff'
  }
  if (attempt > options.maxRetries) return { retry: false, waitMs, giveUp: 'retries_exhausted', source }
  if (waitMs > options.maxRetryAfterMs) return { retry: false, waitMs, giveUp: 'retry_after_cap', source }
  return { retry: true, waitMs, giveUp: null, source }
}

/** Default sleeper; tests inject their own to stay deterministic and fast. */
export function defaultSleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms))
    if (typeof timer?.unref === 'function') timer.unref()
  })
}

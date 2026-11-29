/**
 * Session guard: optional per-adapter limits on total tokens and request rate.
 *
 * - `maxSessionTokens`: once the ledger total reaches the cap, further
 *   completions are refused with `over_budget` before any work is done. A
 *   request whose own estimate would cross the cap is refused too.
 * - `maxRequestsPerMinute`: sliding 60 s window over an injected clock. Without
 *   a clock every call happens at t=0, so the window behaves as a plain count.
 *
 * The guard is pure bookkeeping: it never sleeps and never throws.
 */
import { REASONS } from './reason-codes.mjs'

export const WINDOW_MS = 60000

function positiveInt(v) {
  return Number.isInteger(v) && v > 0 ? v : null
}

export function createSessionGuard({ maxSessionTokens, maxRequestsPerMinute, now } = {}) {
  const tokenCap = positiveInt(maxSessionTokens)
  const rateCap = positiveInt(maxRequestsPerMinute)
  const clock = typeof now === 'function' ? now : () => 0
  const stamps = []
  let usedTokens = 0
  let refused = 0

  function prune(t) {
    while (stamps.length && t - stamps[0] >= WINDOW_MS) stamps.shift()
  }

  /**
   * Check whether a request with `estimatedTokens` may proceed. On success the
   * request is counted against the rate window.
   */
  function admit(estimatedTokens = 0) {
    const t = Number(clock()) || 0
    const est = Math.max(0, Math.floor(Number(estimatedTokens) || 0))
    if (tokenCap !== null && usedTokens + est > tokenCap) {
      refused += 1
      return { ok: false, reason: REASONS.OVER_BUDGET, detail: { limit: 'maxSessionTokens', used: usedTokens, cap: tokenCap } }
    }
    if (rateCap !== null) {
      prune(t)
      if (stamps.length >= rateCap) {
        refused += 1
        const retryAfterMs = WINDOW_MS - (t - stamps[0])
        return { ok: false, reason: REASONS.HTTP_429, detail: { limit: 'maxRequestsPerMinute', cap: rateCap, retryAfterMs } }
      }
      stamps.push(t)
    }
    return { ok: true, reason: REASONS.OK, detail: null }
  }

  /** Record actual usage after a successful call. */
  function consume(tokens) {
    usedTokens += Math.max(0, Math.floor(Number(tokens) || 0))
    return usedTokens
  }

  function state() {
    const t = Number(clock()) || 0
    prune(t)
    return {
      usedTokens,
      tokenCap,
      remainingTokens: tokenCap === null ? null : Math.max(0, tokenCap - usedTokens),
      requestsInWindow: stamps.length,
      rateCap,
      refused,
    }
  }

  return Object.freeze({ admit, consume, state, enabled: tokenCap !== null || rateCap !== null })
}

/**
 * Timestamp parsing and window checks.
 *
 * A delivery is accepted when `now - pastWindowMs <= ts <= now + futureSkewMs`.
 * The defaults follow the contract's 5-minute window in both directions; the
 * future side is configurable separately because a sender clock that is ahead
 * extends the replay window by the same amount.
 */

export const DEFAULT_WINDOW_MS = 5 * 60 * 1000
export const DEFAULT_FUTURE_SKEW_MS = 5 * 60 * 1000

/** Parse unix seconds (decimal digits only) to ms. */
export function parseUnixSeconds(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const s = String(value)
  if (!/^[0-9]{1,12}$/.test(s)) return null
  return Number(s) * 1000
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/** Parse a strict ISO-8601 instant (with zone) to ms. */
export function parseIsoInstant(value) {
  if (typeof value !== 'string' || !ISO_RE.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/** Accept either unix seconds or ISO-8601. */
export function parseTimestamp(value) {
  return parseUnixSeconds(value) ?? parseIsoInstant(value)
}

export function checkWindow(tsMs, nowMs, { windowMs = DEFAULT_WINDOW_MS, futureSkewMs = DEFAULT_FUTURE_SKEW_MS } = {}) {
  if (!Number.isFinite(tsMs)) return { ok: false, code: 'timestamp_missing', detail: 'no timestamp' }
  if (!Number.isFinite(nowMs)) return { ok: false, code: 'internal_error', detail: 'clock unavailable' }
  const age = nowMs - tsMs
  if (age > windowMs) return { ok: false, code: 'timestamp_window', detail: `stale by ${age - windowMs}ms` }
  if (-age > futureSkewMs) return { ok: false, code: 'timestamp_window', detail: `future by ${-age - futureSkewMs}ms` }
  return { ok: true, ageMs: age }
}

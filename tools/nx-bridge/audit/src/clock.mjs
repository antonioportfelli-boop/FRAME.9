/**
 * Injectable clocks. The audit service never calls `Date.now()` directly; it asks
 * its clock. Tests inject fixed, stepping or manual clocks so timestamps (and
 * therefore digests) are reproducible byte-for-byte.
 *
 * A clock is any object with `now(): number` returning epoch milliseconds.
 */
import { ENVELOPE_REASONS } from './reason-codes.mjs'

/** Real wall clock. Only used when the caller injects nothing. */
export function createSystemClock() {
  return Object.freeze({ kind: 'system', now: () => Date.now() })
}

function toMs(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value)
  if (value instanceof Date) return value.getTime()
  return NaN
}

/** Always returns the same instant (number ms, ISO string, or Date). */
export function createFixedClock(at) {
  const ms = toMs(at)
  return Object.freeze({ kind: 'fixed', now: () => ms })
}

/**
 * Starts at `start` and advances by `stepMs` on every read. Deterministic and
 * strictly increasing for stepMs > 0, which is what most tests want.
 */
export function createSteppingClock({ start = '2026-11-29T00:00:00.000Z', stepMs = 1000 } = {}) {
  let current = toMs(start)
  const step = Number.isFinite(stepMs) ? stepMs : 1000
  return Object.freeze({
    kind: 'stepping',
    now() {
      const v = current
      current += step
      return v
    },
    peek: () => current,
  })
}

/** Manually driven clock: `set(at)` and `advance(ms)` (negative moves backwards). */
export function createManualClock(start = '2026-11-29T00:00:00.000Z') {
  let current = toMs(start)
  return Object.freeze({
    kind: 'manual',
    now: () => current,
    set(at) {
      current = toMs(at)
      return current
    },
    advance(ms) {
      current += Number(ms)
      return current
    },
  })
}

/** True when `clock` exposes a callable `now`. */
export function isClock(clock) {
  return Boolean(clock) && typeof clock.now === 'function'
}

/**
 * Read a clock safely. Returns a frozen `{ ok, ms, ts, reason }`; `ts` is ISO-8601.
 * Fails closed (`clock_invalid`) on throw, NaN, non-number or out-of-range values.
 */
export function readClock(clock) {
  if (!isClock(clock)) return Object.freeze({ ok: false, ms: NaN, ts: null, reason: ENVELOPE_REASONS.clockInvalid })
  let ms
  try {
    ms = clock.now()
  } catch {
    return Object.freeze({ ok: false, ms: NaN, ts: null, reason: ENVELOPE_REASONS.clockInvalid })
  }
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 8.64e15) {
    return Object.freeze({ ok: false, ms: NaN, ts: null, reason: ENVELOPE_REASONS.clockInvalid })
  }
  return Object.freeze({ ok: true, ms, ts: new Date(ms).toISOString(), reason: 'ok' })
}

export const CLOCK_POLICIES = Object.freeze(['reject', 'clamp'])

/**
 * Apply the monotonic policy against the last logged timestamp.
 *  - `reject` (default): a timestamp earlier than `lastTs` fails with `clock_regression`.
 *  - `clamp`: an earlier timestamp is replaced with `lastTs` (equal is allowed).
 */
export function applyMonotonic(reading, lastTs, policy = 'reject') {
  if (!reading.ok) return reading
  if (typeof lastTs !== 'string') return reading
  const lastMs = Date.parse(lastTs)
  if (!Number.isFinite(lastMs) || reading.ms >= lastMs) return reading
  if (policy === 'clamp') return Object.freeze({ ok: true, ms: lastMs, ts: new Date(lastMs).toISOString(), reason: 'ok', clamped: true })
  return Object.freeze({ ok: false, ms: reading.ms, ts: reading.ts, reason: ENVELOPE_REASONS.clockRegression })
}

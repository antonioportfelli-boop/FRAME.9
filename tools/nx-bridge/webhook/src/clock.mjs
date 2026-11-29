/**
 * Clock injection. Every time-dependent component takes a clock with a single
 * `now()` method returning epoch milliseconds. Tests use fixed or manual
 * clocks so window and rate-limit behaviour is deterministic.
 */

export function systemClock() {
  return Object.freeze({ now: () => Date.now(), kind: 'system' })
}

export function fixedClock(ms) {
  const t = toMs(ms)
  return Object.freeze({ now: () => t, kind: 'fixed' })
}

/** A clock that only moves when `advance()` or `set()` is called. */
export function manualClock(startMs = 0) {
  let t = toMs(startMs)
  return Object.freeze({
    kind: 'manual',
    now: () => t,
    advance(ms) {
      if (!Number.isFinite(ms)) return t
      t += ms
      return t
    },
    set(ms) {
      t = toMs(ms)
      return t
    },
  })
}

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const p = Date.parse(value)
    if (Number.isFinite(p)) return p
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime()
  return 0
}

/** Validate a clock-like object and return a safe `now()` reader. */
export function readClock(clock) {
  try {
    const v = clock && typeof clock.now === 'function' ? clock.now() : Date.now()
    return Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

export function isoAt(ms) {
  return new Date(ms).toISOString()
}

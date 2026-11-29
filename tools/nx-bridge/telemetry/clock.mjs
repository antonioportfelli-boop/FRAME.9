/** Injected clocks. Telemetry never calls the network and does not read wall time unless asked. */
const DEFAULT_ORIGIN = Date.parse('2026-11-29T04:24:00.000Z')

function finiteNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Create a deterministic tick clock.
 * `now()` returns the current tick (ms). `tick(n)` advances it.
 * `iso()` is a stable ISO-8601 string for the current tick, relative to `origin`.
 */
export function createClock({ now = 0, step = 1, origin = DEFAULT_ORIGIN } = {}) {
  let t = finiteNumber(now, 0)
  const stepMs = finiteNumber(step, 1) || 1
  const originMs = finiteNumber(origin, DEFAULT_ORIGIN)

  function current() {
    return t
  }

  function tick(n = stepMs) {
    const delta = finiteNumber(n, stepMs)
    t += delta
    return t
  }

  function iso(at = t) {
    const ms = originMs + finiteNumber(at, t)
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) return '1970-01-01T00:00:00.000Z'
    return d.toISOString()
  }

  function stamp(at = t) {
    return Object.freeze({ at: finiteNumber(at, t), iso: iso(at) })
  }

  return Object.freeze({
    kind: 'tick',
    now: current,
    tick,
    iso,
    stamp,
    origin: originMs,
    step: stepMs,
  })
}

/** Wrap a user-supplied clock. Falls back to a tick clock if `now` is missing or throws. */
export function wrapClock(clock) {
  if (!clock) return createClock()
  if (typeof clock.now === 'function' && typeof clock.iso === 'function' && typeof clock.tick === 'function') {
    return clock
  }
  if (typeof clock.now === 'function') {
    const fallback = createClock()
    return Object.freeze({
      kind: 'wrapped',
      now: () => {
        try {
          const v = Number(clock.now())
          return Number.isFinite(v) ? v : fallback.now()
        } catch {
          return fallback.now()
        }
      },
      tick: (n) => {
        if (typeof clock.tick === 'function') {
          try {
            const v = Number(clock.tick(n))
            return Number.isFinite(v) ? v : fallback.tick(n)
          } catch {
            return fallback.tick(n)
          }
        }
        return fallback.tick(n)
      },
      iso: (at) => {
        if (typeof clock.iso === 'function') {
          try {
            const s = clock.iso(at)
            return typeof s === 'string' && s.length ? s : fallback.iso(at)
          } catch {
            return fallback.iso(at)
          }
        }
        return fallback.iso(at)
      },
      stamp: (at) => Object.freeze({ at: Number.isFinite(at) ? at : 0, iso: fallback.iso(at) }),
      origin: fallback.origin,
      step: fallback.step,
    })
  }
  return createClock()
}

export function durationMs(startedAt, endedAt) {
  const a = Number(startedAt)
  const b = Number(endedAt)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  return b - a
}

export function isUsableTime(value) {
  return Number.isFinite(Number(value))
}

/**
 * Logical clock. The orchestrator measures "wall clock" budgets against this
 * clock, never against Date.now(), so runs are reproducible. Tests can inject
 * a starting epoch and advance it explicitly.
 */

export const DEFAULT_EPOCH_MS = Date.parse('2026-11-29T04:00:00.000Z')

export function createLogicalClock({ startMs = DEFAULT_EPOCH_MS, tickMs = 1 } = {}) {
  let start = Number.isFinite(Number(startMs)) ? Number(startMs) : DEFAULT_EPOCH_MS
  const step = Number.isFinite(Number(tickMs)) && Number(tickMs) > 0 ? Number(tickMs) : 1
  let now = start

  function advance(ms) {
    const delta = Number(ms)
    if (!Number.isFinite(delta) || delta < 0) return now
    now += delta
    return now
  }

  return Object.freeze({
    now: () => now,
    iso: () => new Date(now).toISOString(),
    tick: () => advance(step),
    advance,
    elapsed: () => now - start,
    /** Move the clock forward to `ms` if it is in the future; never backwards. */
    advanceTo(ms) {
      const target = Number(ms)
      if (Number.isFinite(target) && target > now) now = target
      return now
    },
    reset(ms = start) {
      const v = Number(ms)
      start = Number.isFinite(v) ? v : start
      now = start
      return now
    },
  })
}

export function isIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length < 20) return false
  const t = Date.parse(value)
  return Number.isFinite(t) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)
}

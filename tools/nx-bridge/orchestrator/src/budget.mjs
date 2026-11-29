/**
 * Run budgets: compute units, logical wall-clock and max events.
 *
 * A budget is a ledger. `charge` and `admitEvent` either succeed or return a
 * budget_* reason; once exhausted, a dimension stays exhausted for the run.
 */

export const DEFAULT_BUDGET = Object.freeze({
  computeUnits: 10_000,
  wallClockMs: 60_000,
  maxEvents: 1_000,
  maxStepsPerEvent: 32,
})

function positiveInt(v, fallback) {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

export function normalizeBudget(input = {}) {
  const src = input && typeof input === 'object' ? input : {}
  return Object.freeze({
    computeUnits: positiveInt(src.computeUnits, DEFAULT_BUDGET.computeUnits),
    wallClockMs: positiveInt(src.wallClockMs, DEFAULT_BUDGET.wallClockMs),
    maxEvents: positiveInt(src.maxEvents, DEFAULT_BUDGET.maxEvents),
    maxStepsPerEvent: positiveInt(src.maxStepsPerEvent, DEFAULT_BUDGET.maxStepsPerEvent),
  })
}

/**
 * @param {object} limits budget limits (see DEFAULT_BUDGET)
 * @param {{ now: () => number }} clock logical clock
 */
export function createBudget(limits = {}, clock = null) {
  const lim = normalizeBudget(limits)
  const startMs = clock && typeof clock.now === 'function' ? clock.now() : 0
  let usedUnits = 0
  let admitted = 0
  let refusedEvents = 0
  const exhausted = new Set()
  const ledger = []

  function elapsed() {
    return clock && typeof clock.now === 'function' ? clock.now() - startMs : 0
  }

  function clockOk() {
    if (exhausted.has('budget_wall_clock')) return false
    if (elapsed() > lim.wallClockMs) {
      exhausted.add('budget_wall_clock')
      return false
    }
    return true
  }

  function charge(units, label = 'step') {
    const n = Number(units)
    if (!Number.isFinite(n) || n < 0) return { ok: false, reason: 'malformed_input' }
    if (!clockOk()) return { ok: false, reason: 'budget_wall_clock' }
    if (exhausted.has('budget_compute') || usedUnits + n > lim.computeUnits) {
      exhausted.add('budget_compute')
      return { ok: false, reason: 'budget_compute' }
    }
    usedUnits += n
    ledger.push({ label: String(label), units: n, at: elapsed() })
    return { ok: true, remaining: lim.computeUnits - usedUnits }
  }

  function admitEvent() {
    if (!clockOk()) {
      refusedEvents += 1
      return { ok: false, reason: 'budget_wall_clock' }
    }
    if (admitted >= lim.maxEvents) {
      exhausted.add('budget_max_events')
      refusedEvents += 1
      return { ok: false, reason: 'budget_max_events' }
    }
    admitted += 1
    return { ok: true, admitted }
  }

  return Object.freeze({
    limits: lim,
    charge,
    admitEvent,
    checkClock: () => (clockOk() ? { ok: true } : { ok: false, reason: 'budget_wall_clock' }),
    canRunSteps: (n) => Number.isInteger(n) && n <= lim.maxStepsPerEvent,
    isExhausted: () => exhausted.size > 0,
    exhaustedReasons: () => [...exhausted].sort(),
    snapshot: () =>
      Object.freeze({
        limits: lim,
        usedUnits,
        remainingUnits: Math.max(0, lim.computeUnits - usedUnits),
        admitted,
        refusedEvents,
        elapsedMs: elapsed(),
        exhausted: [...exhausted].sort(),
        ledgerSize: ledger.length,
      }),
    ledger: () => ledger.map((e) => ({ ...e })),
  })
}

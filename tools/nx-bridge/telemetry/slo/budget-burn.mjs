/** Error-budget burn rate. Pure function of counts and SLO target. */
import { DEFAULT_SLO } from '../constants.mjs'
import { asFinite, clamp } from '../guards.mjs'
import { classifyBurn, errorBudget, errorRate, ratio } from './helpers.mjs'

/**
 * Compute the burn rate of an error budget over a short window versus a long window.
 *
 * burn = error_rate / error_budget
 * A burn of 1.0 consumes the entire monthly budget if sustained for the long window.
 *
 * Never throws. Non-finite inputs become 0.
 */
export function budgetBurn({
  total = 0,
  errors = 0,
  sloTarget = DEFAULT_SLO.availabilityTarget,
  windowMs = DEFAULT_SLO.windowMs,
  longWindowMs = DEFAULT_SLO.longWindowMs,
  longTotal,
  longErrors,
} = {}) {
  const { target, budget } = errorBudget({ sloTarget })
  const shortTotal = Math.max(0, asFinite(total, 0))
  const shortErrors = clamp(asFinite(errors, 0), 0, shortTotal)
  const longT = Math.max(0, asFinite(longTotal, shortTotal))
  const longE = clamp(asFinite(longErrors, shortErrors), 0, longT)
  const shortRate = errorRate({ total: shortTotal, errors: shortErrors })
  const longRate = errorRate({ total: longT, errors: longE })
  const shortBurn = budget > 0 ? shortRate / budget : shortRate > 0 ? Infinity : 0
  const longBurn = budget > 0 ? longRate / budget : longRate > 0 ? Infinity : 0
  const remaining = budget > 0 ? clamp(1 - longRate / budget, 0, 1) : 0
  const shortMs = Math.max(1, asFinite(windowMs, DEFAULT_SLO.windowMs))
  const longMs = Math.max(shortMs, asFinite(longWindowMs, DEFAULT_SLO.longWindowMs))
  const projectedMs = shortRate > 0 && budget > 0 ? (budget / shortRate) * shortMs : null
  return Object.freeze({
    target,
    budget,
    short: Object.freeze({
      total: shortTotal,
      errors: shortErrors,
      rate: shortRate,
      burn: Number.isFinite(shortBurn) ? shortBurn : null,
      windowMs: shortMs,
    }),
    long: Object.freeze({
      total: longT,
      errors: longE,
      rate: longRate,
      burn: Number.isFinite(longBurn) ? longBurn : null,
      windowMs: longMs,
    }),
    remaining,
    class: classifyBurn(Number.isFinite(shortBurn) ? shortBurn : 99),
    projectedExhaustionMs: projectedMs,
    ok: remaining > 0,
  })
}

export function budgetBurnFromEvents(events, opts = {}) {
  const list = Array.isArray(events) ? events : []
  const errors = list.filter((e) => e && e.status && e.status !== 'ok').length
  return budgetBurn({ total: list.length, errors, ...opts })
}

export function compareBurn(a, b) {
  const aa = asFinite(a?.short?.burn, 0)
  const bb = asFinite(b?.short?.burn, 0)
  return aa - bb
}

export function remainingFraction(result) {
  return ratio(result?.remaining, 1) ?? 0
}

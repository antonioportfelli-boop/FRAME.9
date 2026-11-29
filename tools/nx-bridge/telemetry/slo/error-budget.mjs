/** Error budget remaining given a target and a history of events. */
import { DEFAULT_SLO } from '../constants.mjs'
import { budgetBurn } from './budget-burn.mjs'
import { asFinite } from '../guards.mjs'

export function errorBudgetState({
  total,
  errors,
  sloTarget = DEFAULT_SLO.availabilityTarget,
  windowMs = DEFAULT_SLO.windowMs,
  longWindowMs = DEFAULT_SLO.longWindowMs,
  longTotal,
  longErrors,
} = {}) {
  const burn = budgetBurn({ total, errors, sloTarget, windowMs, longWindowMs, longTotal, longErrors })
  const allowedErrors = Math.floor(asFinite(longTotal ?? total, 0) * burn.budget)
  const used = asFinite(longErrors ?? errors, 0)
  return Object.freeze({
    ...burn,
    allowedErrors,
    usedErrors: used,
    remainingErrors: Math.max(0, allowedErrors - used),
  })
}

export function isBudgetExhausted(state) {
  return Boolean(state) && (state.remaining === 0 || state.remainingErrors === 0) && (state.long?.total ?? 0) > 0
}

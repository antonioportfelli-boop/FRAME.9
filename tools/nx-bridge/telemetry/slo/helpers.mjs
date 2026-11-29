/** Shared SLO arithmetic. All helpers are pure and never throw. */
import { DEFAULT_SLO } from '../constants.mjs'
import { asFinite, clamp } from '../guards.mjs'

export function ratio(numerator, denominator) {
  const n = asFinite(numerator, 0)
  const d = asFinite(denominator, 0)
  if (d <= 0) return null
  if (n < 0) return 0
  return n / d
}

export function percentage(numerator, denominator) {
  const r = ratio(numerator, denominator)
  return r === null ? null : r * 100
}

export function errorRate({ total, errors }) {
  const r = ratio(errors, total)
  return r === null ? 0 : clamp(r, 0, 1)
}

export function successRate({ total, errors, successes }) {
  if (successes !== undefined) {
    const r = ratio(successes, total)
    return r === null ? 0 : clamp(r, 0, 1)
  }
  return clamp(1 - errorRate({ total, errors }), 0, 1)
}

export function errorBudget({ sloTarget } = {}) {
  const target = clamp(asFinite(sloTarget, DEFAULT_SLO.availabilityTarget), 0, 1)
  const budget = clamp(Math.round((1 - target) * 1e12) / 1e12, 0, 1)
  return Object.freeze({ target, budget })
}

export function safeDiv(a, b, fallback = 0) {
  const r = ratio(a, b)
  return r === null ? fallback : r
}

export function finiteOr(value, fallback = 0) {
  return asFinite(value, fallback)
}

export function classifyBurn(burn) {
  const b = asFinite(burn, 0)
  if (b >= 14.4) return 'critical'
  if (b >= 6) return 'high'
  if (b >= 3) return 'elevated'
  if (b + 1e-9 >= 1) return 'budget'
  return 'healthy'
}

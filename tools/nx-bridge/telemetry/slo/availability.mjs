/** Availability from ok vs non-ok call counts. Pure. */
import { DEFAULT_SLO } from '../constants.mjs'
import { asFinite, clamp } from '../guards.mjs'
import { successRate } from './helpers.mjs'

export function availability({ total = 0, successes = 0, errors = 0, sloTarget = DEFAULT_SLO.availabilityTarget } = {}) {
  const t = Math.max(0, asFinite(total, 0))
  const s = successes !== undefined && successes !== null ? asFinite(successes, 0) : Math.max(0, t - asFinite(errors, 0))
  const e = Math.max(0, t - s)
  const rate = successRate({ total: t, successes: s, errors: e })
  const target = clamp(asFinite(sloTarget, DEFAULT_SLO.availabilityTarget), 0, 1)
  return Object.freeze({
    total: t,
    successes: s,
    errors: e,
    rate,
    target,
    meets: t === 0 ? true : rate >= target,
    deficit: t === 0 ? 0 : Math.max(0, target - rate),
  })
}

export function availabilityFromEvents(events, opts = {}) {
  const list = Array.isArray(events) ? events : []
  const successes = list.filter((e) => e?.status === 'ok').length
  return availability({ total: list.length, successes, errors: list.length - successes, ...opts })
}

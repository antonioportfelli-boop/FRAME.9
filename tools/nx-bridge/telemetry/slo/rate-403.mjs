/** HTTP 403 rate helper. Pure. */
import { asFinite, clamp } from '../guards.mjs'
import { percentage, ratio } from './helpers.mjs'

/**
 * Rate of 403 / fail-closed-by-403 events over a window of integration calls.
 */
export function rate403({ total = 0, count403 = 0, windowMs } = {}) {
  const t = Math.max(0, asFinite(total, 0))
  const c = clamp(asFinite(count403, 0), 0, t)
  const r = ratio(c, t)
  return Object.freeze({
    total: t,
    count: c,
    rate: r === null ? 0 : r,
    percent: r === null ? 0 : percentage(c, t),
    windowMs: asFinite(windowMs, null),
    ok: t === 0 ? true : c === 0,
    status: t === 0 ? 'empty' : c === 0 ? 'ok' : r > 0.05 ? 'high' : 'present',
  })
}

export function rate403FromEvents(events, opts = {}) {
  const list = Array.isArray(events) ? events : []
  const count403 = list.filter((e) => e?.reason === 'http_403' || e?.httpStatus === 403).length
  return rate403({ total: list.length, count403, ...opts })
}

export function combine403(windows) {
  const list = Array.isArray(windows) ? windows : []
  let total = 0
  let count = 0
  for (const w of list) {
    total += asFinite(w?.total, 0)
    count += asFinite(w?.count ?? w?.count403, 0)
  }
  return rate403({ total, count403: count })
}

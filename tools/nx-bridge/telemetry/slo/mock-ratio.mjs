/** Mock-mode ratio helper. Pure. */
import { asFinite, clamp } from '../guards.mjs'
import { percentage, ratio } from './helpers.mjs'

/**
 * Fraction of calls served by the deterministic mock versus injected/denied/fail-closed.
 */
export function mockRatio({ total = 0, mock = 0, denied = 0, failClosed = 0, injected = 0 } = {}) {
  const t = Math.max(0, asFinite(total, 0))
  const m = clamp(asFinite(mock, 0), 0, t)
  const d = clamp(asFinite(denied, 0), 0, t)
  const f = clamp(asFinite(failClosed, 0), 0, t)
  const i = clamp(asFinite(injected, 0), 0, t)
  const r = ratio(m, t)
  return Object.freeze({
    total: t,
    mock: m,
    denied: d,
    failClosed: f,
    injected: i,
    ratio: r === null ? 0 : r,
    percent: r === null ? 0 : percentage(m, t),
    other: Math.max(0, t - m - d - f - i),
    status: t === 0 ? 'empty' : r === 1 ? 'all_mock' : r === 0 ? 'none_mock' : 'mixed',
    ok: true,
  })
}

export function mockRatioFromEvents(events) {
  const list = Array.isArray(events) ? events : []
  const mock = list.filter((e) => e?.mode === 'mock' || e?.reason === 'mock').length
  const denied = list.filter((e) => e?.mode === 'denied' || e?.reason === 'denied_side_effect').length
  const failClosed = list.filter((e) => e?.mode === 'fail_closed' || e?.status === 'fail_closed').length
  const injected = list.filter((e) => e?.mode === 'injected').length
  return mockRatio({ total: list.length, mock, denied, failClosed, injected })
}

export function describeMockRatio(result) {
  if (!result || result.status === 'empty') return 'no calls'
  if (result.status === 'all_mock') return 'all calls were mock'
  if (result.status === 'none_mock') return 'no mock calls'
  return `${result.percent.toFixed(1)}% mock`
}

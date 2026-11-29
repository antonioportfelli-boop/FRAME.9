/** Tumbling and sliding windows over recorded call events. Pure, no timers. */
import { asFinite, asInteger } from '../guards.mjs'

export function inWindow(event, start, end) {
  const t = asFinite(event?.at ?? event?.tsMs ?? event?.endedAt, null)
  if (t === null) return false
  return t >= start && t < end
}

export function tumblingWindows(events, { windowMs, endAt } = {}) {
  const width = Math.max(1, asInteger(windowMs, 60_000))
  const list = Array.isArray(events) ? events : []
  const end = asFinite(endAt, list.reduce((m, e) => Math.max(m, asFinite(e?.at, 0)), 0))
  const startMin = list.reduce((m, e) => Math.min(m, asFinite(e?.at, end)), end)
  if (!list.length) return Object.freeze([])
  const first = Math.floor(startMin / width) * width
  const last = Math.floor(end / width) * width
  const out = []
  for (let start = first; start <= last; start += width) {
    const bucket = list.filter((e) => inWindow(e, start, start + width))
    out.push(Object.freeze({ start, end: start + width, events: Object.freeze(bucket.slice()), count: bucket.length }))
  }
  return Object.freeze(out)
}

export function slidingWindow(events, { windowMs, endAt } = {}) {
  const width = Math.max(1, asInteger(windowMs, 60_000))
  const list = Array.isArray(events) ? events : []
  const end = asFinite(endAt, list.reduce((m, e) => Math.max(m, asFinite(e?.at, 0)), 0))
  const start = end - width
  const bucket = list.filter((e) => {
    const t = asFinite(e?.at ?? e?.tsMs ?? e?.endedAt, null)
    return t !== null && t > start && t <= end
  })
  return Object.freeze({ start, end, events: Object.freeze(bucket.slice()), count: bucket.length })
}

export function countBy(events, keyFn) {
  const map = Object.create(null)
  for (const e of events || []) {
    const key = String(keyFn(e) ?? 'other')
    map[key] = (map[key] || 0) + 1
  }
  return Object.freeze({ ...map })
}

export function ratePerSecond(count, windowMs) {
  const c = asFinite(count, 0)
  const w = asFinite(windowMs, 0)
  if (w <= 0) return 0
  return c / (w / 1000)
}

/** Gauge that can be set, incremented, or decremented. Non-finite writes are ignored. */
import { asFinite } from '../guards.mjs'
import { sortLabels } from '../labels.mjs'
import { seriesKey } from '../ids.mjs'
import { sanitizeMetricName } from './names.mjs'

export function createGauge({ name, help, labels } = {}) {
  const metric = sanitizeMetricName(name)
  const baseLabels = sortLabels(labels)
  const values = new Map()

  function keyFor(extra) {
    const l = sortLabels({ ...baseLabels, ...(extra || {}) })
    return { key: seriesKey(metric, l), labels: l }
  }

  function write(next, extraLabels) {
    const { key, labels: l } = keyFor(extraLabels)
    values.set(key, { labels: l, value: next })
    return next
  }

  function set(value, extraLabels) {
    const n = asFinite(value, null)
    if (n === null) return get(extraLabels)
    return write(n, extraLabels)
  }

  function inc(delta = 1, extraLabels) {
    const d = asFinite(delta, 0)
    return write(get(extraLabels) + d, extraLabels)
  }

  function dec(delta = 1, extraLabels) {
    return inc(-(asFinite(delta, 0) || 0), extraLabels)
  }

  function get(extraLabels) {
    const { key } = keyFor(extraLabels)
    return values.get(key)?.value ?? 0
  }

  function points() {
    const out = []
    for (const row of values.values()) {
      out.push(
        Object.freeze({
          name: metric,
          type: 'gauge',
          help,
          labels: Object.freeze({ ...row.labels }),
          value: row.value,
        }),
      )
    }
    out.sort((a, b) => (JSON.stringify(a.labels) < JSON.stringify(b.labels) ? -1 : 1))
    return out
  }

  function snapshot() {
    return Object.freeze({ name: metric, type: 'gauge', help, points: Object.freeze(points()) })
  }

  return Object.freeze({ name: metric, type: 'gauge', help, set, inc, dec, get, points, snapshot })
}

/** Monotonic counter. Increments never go backwards; bad input is ignored. */
import { asFinite, asNonNegative } from '../guards.mjs'
import { sortLabels } from '../labels.mjs'
import { seriesKey } from '../ids.mjs'
import { sanitizeMetricName } from './names.mjs'

export function createCounter({ name, help, labels } = {}) {
  const metric = sanitizeMetricName(name)
  const baseLabels = sortLabels(labels)
  const values = new Map()

  function keyFor(extra) {
    const l = sortLabels({ ...baseLabels, ...(extra || {}) })
    return { key: seriesKey(metric, l), labels: l }
  }

  function inc(delta = 1, extraLabels) {
    const amount = asNonNegative(asFinite(delta, 0), 0)
    if (!amount) return value(extraLabels)
    const { key, labels: l } = keyFor(extraLabels)
    const next = (values.get(key)?.value ?? 0) + amount
    values.set(key, { labels: l, value: next })
    return next
  }

  function value(extraLabels) {
    const { key } = keyFor(extraLabels)
    return values.get(key)?.value ?? 0
  }

  function points() {
    const out = []
    for (const row of values.values()) {
      out.push(
        Object.freeze({
          name: metric,
          type: 'counter',
          help,
          labels: Object.freeze({ ...row.labels }),
          value: row.value,
        }),
      )
    }
    out.sort((a, b) => (a.labels && JSON.stringify(a.labels) < JSON.stringify(b.labels) ? -1 : 1))
    return out
  }

  function snapshot() {
    return Object.freeze({ name: metric, type: 'counter', help, points: Object.freeze(points()) })
  }

  return Object.freeze({ name: metric, type: 'counter', help, inc, value, points, snapshot })
}

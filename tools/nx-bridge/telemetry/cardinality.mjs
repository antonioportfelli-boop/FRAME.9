/** Cardinality guards so repo / site ids cannot explode a metric registry. */
import { DEFAULT_MAX_SERIES_PER_METRIC, METRIC_NAMES, OVERFLOW_LABEL } from './constants.mjs'
import { seriesKey } from './ids.mjs'
import { normalizeLabels, sortLabels } from './labels.mjs'
import { asInteger, asObject } from './guards.mjs'

export function createCardinalityGuard({ maxSeriesPerMetric = DEFAULT_MAX_SERIES_PER_METRIC, onOverflow } = {}) {
  const seen = new Map()
  const overflows = new Map()
  const limit = Math.max(1, asInteger(maxSeriesPerMetric, DEFAULT_MAX_SERIES_PER_METRIC))

  function admit(name, labels) {
    const metric = typeof name === 'string' && name ? name : 'unknown'
    const normalized = sortLabels(labels)
    const key = seriesKey(metric, normalized)
    let set = seen.get(metric)
    if (!set) {
      set = new Set()
      seen.set(metric, set)
    }
    if (set.has(key)) return Object.freeze({ ok: true, overflow: false, labels: normalized, key })
    if (set.size < limit) {
      set.add(key)
      return Object.freeze({ ok: true, overflow: false, labels: normalized, key })
    }
    overflows.set(metric, (overflows.get(metric) || 0) + 1)
    const collapsed = sortLabels({ ...normalized, resource: OVERFLOW_LABEL })
    const overflowKey = seriesKey(metric, collapsed)
    if (typeof onOverflow === 'function') {
      try {
        onOverflow({ metric, labels: normalized, key })
      } catch {
        // never throw to the recorder
      }
    }
    return Object.freeze({
      ok: true,
      overflow: true,
      labels: collapsed,
      key: overflowKey,
      metric: METRIC_NAMES.cardinalityOverflowTotal,
    })
  }

  function snapshot() {
    const series = {}
    for (const [metric, set] of seen.entries()) series[metric] = set.size
    const overflow = {}
    for (const [metric, n] of overflows.entries()) overflow[metric] = n
    return Object.freeze({ maxSeriesPerMetric: limit, series: Object.freeze(series), overflow: Object.freeze(overflow) })
  }

  function size(metric) {
    return seen.get(metric)?.size ?? 0
  }

  return Object.freeze({ admit, snapshot, size, maxSeriesPerMetric: limit })
}

export function overflowPoint(metric) {
  const name = typeof metric === 'string' ? metric : 'unknown'
  return Object.freeze({
    name: METRIC_NAMES.cardinalityOverflowTotal,
    labels: sortLabels({ metric: name, label: 'resource' }),
    value: 1,
  })
}

export function describeGuard(guard) {
  const snap = typeof guard?.snapshot === 'function' ? guard.snapshot() : asObject(guard) || {}
  return Object.freeze({
    maxSeriesPerMetric: snap.maxSeriesPerMetric ?? DEFAULT_MAX_SERIES_PER_METRIC,
    metrics: Object.keys(snap.series || {}).length,
    overflowMetrics: Object.keys(snap.overflow || {}).length,
  })
}

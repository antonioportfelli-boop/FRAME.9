/** Histogram with explicit buckets plus +Inf, sum, and count. Pure observation. */
import { DEFAULT_LATENCY_BUCKETS_MS } from '../constants.mjs'
import { asFinite, asNonNegative } from '../guards.mjs'
import { seriesKey } from '../ids.mjs'
import { sortLabels } from '../labels.mjs'
import { sanitizeMetricName } from './names.mjs'

export function normalizeBuckets(buckets) {
  const src = Array.isArray(buckets) && buckets.length ? buckets : DEFAULT_LATENCY_BUCKETS_MS
  const nums = []
  for (const b of src) {
    const n = asFinite(b, null)
    if (n === null || n < 0) continue
    nums.push(n)
  }
  nums.sort((a, b) => a - b)
  const uniq = []
  for (const n of nums) {
    if (!uniq.length || uniq[uniq.length - 1] !== n) uniq.push(n)
  }
  return Object.freeze(uniq)
}

function emptyCounts(buckets) {
  const c = Object.create(null)
  for (const b of buckets) c[String(b)] = 0
  c['+Inf'] = 0
  return c
}

export function createHistogram({ name, help, labels, buckets } = {}) {
  const metric = sanitizeMetricName(name)
  const baseLabels = sortLabels(labels)
  const edges = normalizeBuckets(buckets)
  const series = new Map()

  function slot(extra) {
    const l = sortLabels({ ...baseLabels, ...(extra || {}) })
    const key = seriesKey(metric, l)
    let row = series.get(key)
    if (!row) {
      row = { labels: l, counts: emptyCounts(edges), sum: 0, count: 0 }
      series.set(key, row)
    }
    return row
  }

  function observe(value, extraLabels) {
    const v = asNonNegative(asFinite(value, null), null)
    if (v === null) return snapshotOne(extraLabels)
    const row = slot(extraLabels)
    row.sum += v
    row.count += 1
    let placed = false
    for (const edge of edges) {
      if (v <= edge) {
        row.counts[String(edge)] += 1
        placed = true
      }
    }
    row.counts['+Inf'] += 1
    return snapshotRow(row, placed)
  }

  function snapshotRow(row) {
    const bucketsOut = []
    let cumulative = 0
    for (const edge of edges) {
      cumulative = row.counts[String(edge)]
      bucketsOut.push(Object.freeze({ le: String(edge), count: cumulative }))
    }
    bucketsOut.push(Object.freeze({ le: '+Inf', count: row.counts['+Inf'] }))
    return Object.freeze({
      name: metric,
      type: 'histogram',
      help,
      labels: Object.freeze({ ...row.labels }),
      buckets: Object.freeze(bucketsOut),
      sum: row.sum,
      count: row.count,
    })
  }

  function snapshotOne(extraLabels) {
    const row = slot(extraLabels)
    return snapshotRow(row)
  }

  function points() {
    const out = []
    const rows = [...series.values()].sort((a, b) => (JSON.stringify(a.labels) < JSON.stringify(b.labels) ? -1 : 1))
    for (const row of rows) out.push(snapshotRow(row))
    return out
  }

  function snapshot() {
    return Object.freeze({
      name: metric,
      type: 'histogram',
      help,
      buckets: edges,
      points: Object.freeze(points()),
    })
  }

  return Object.freeze({
    name: metric,
    type: 'histogram',
    help,
    buckets: edges,
    observe,
    points,
    snapshot,
  })
}

/**
 * Approximate a quantile from cumulative buckets. This is a bucket estimate,
 * not a precise rank statistic, and is documented as such.
 */
export function quantileFromBuckets(point, q) {
  const qq = asFinite(q, null)
  if (qq === null || qq < 0 || qq > 1) return null
  if (!point || !point.count) return null
  const target = qq * point.count
  for (const bucket of point.buckets || []) {
    if (bucket.count >= target) {
      if (bucket.le === '+Inf') return asFinite(point.sum / point.count, null)
      return Number(bucket.le)
    }
  }
  return null
}

export function mergeHistogramPoints(a, b) {
  if (!a) return b
  if (!b) return a
  const map = new Map()
  for (const p of [a, b]) {
    for (const bucket of p.buckets || []) {
      map.set(bucket.le, (map.get(bucket.le) || 0) + bucket.count)
    }
  }
  const les = [...map.keys()].sort((x, y) => {
    if (x === '+Inf') return 1
    if (y === '+Inf') return -1
    return Number(x) - Number(y)
  })
  return Object.freeze({
    name: a.name,
    type: 'histogram',
    help: a.help,
    labels: a.labels,
    buckets: Object.freeze(les.map((le) => Object.freeze({ le, count: map.get(le) }))),
    sum: (a.sum || 0) + (b.sum || 0),
    count: (a.count || 0) + (b.count || 0),
  })
}

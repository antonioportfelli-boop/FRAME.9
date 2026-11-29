/** Bounded, deterministic summary of observed values (oldest-evicted reservoir). */
import { asFinite, asNonNegative, clamp } from '../guards.mjs'
import { seriesKey } from '../ids.mjs'
import { sortLabels } from '../labels.mjs'
import { sanitizeMetricName } from './names.mjs'

const DEFAULT_QUANTILES = Object.freeze([0.5, 0.9, 0.99])
const DEFAULT_CAPACITY = 512

export function createSummary({ name, help, labels, quantiles, capacity } = {}) {
  const metric = sanitizeMetricName(name)
  const baseLabels = sortLabels(labels)
  const qs = normalizeQuantiles(quantiles)
  const cap = Math.max(8, Math.trunc(asFinite(capacity, DEFAULT_CAPACITY)))
  const series = new Map()

  function slot(extra) {
    const l = sortLabels({ ...baseLabels, ...(extra || {}) })
    const key = seriesKey(metric, l)
    let row = series.get(key)
    if (!row) {
      row = { labels: l, values: [], sum: 0, count: 0 }
      series.set(key, row)
    }
    return row
  }

  function observe(value, extraLabels) {
    const v = asNonNegative(asFinite(value, null), null)
    if (v === null) return snapshotOne(extraLabels)
    const row = slot(extraLabels)
    row.values.push(v)
    if (row.values.length > cap) row.values.shift()
    row.sum += v
    row.count += 1
    return snapshotRow(row)
  }

  function snapshotRow(row) {
    const quant = {}
    for (const q of qs) quant[String(q)] = quantile(row.values, q)
    return Object.freeze({
      name: metric,
      type: 'summary',
      help,
      labels: Object.freeze({ ...row.labels }),
      quantiles: Object.freeze(quant),
      sum: row.sum,
      count: row.count,
      reservoir: row.values.length,
    })
  }

  function snapshotOne(extraLabels) {
    return snapshotRow(slot(extraLabels))
  }

  function points() {
    const rows = [...series.values()].sort((a, b) => (JSON.stringify(a.labels) < JSON.stringify(b.labels) ? -1 : 1))
    return rows.map(snapshotRow)
  }

  function snapshot() {
    return Object.freeze({ name: metric, type: 'summary', help, quantiles: qs, capacity: cap, points: Object.freeze(points()) })
  }

  return Object.freeze({ name: metric, type: 'summary', help, quantiles: qs, capacity: cap, observe, points, snapshot })
}

export function normalizeQuantiles(quantiles) {
  const src = Array.isArray(quantiles) && quantiles.length ? quantiles : DEFAULT_QUANTILES
  const out = []
  for (const q of src) {
    const n = asFinite(q, null)
    if (n === null) continue
    const c = clamp(n, 0, 1)
    if (!out.includes(c)) out.push(c)
  }
  out.sort((a, b) => a - b)
  return Object.freeze(out)
}

export function quantile(values, q) {
  if (!Array.isArray(values) || values.length === 0) return null
  const qq = clamp(asFinite(q, 0), 0, 1)
  const sorted = values.slice().sort((a, b) => a - b)
  if (qq === 0) return sorted[0]
  if (qq === 1) return sorted[sorted.length - 1]
  const idx = (sorted.length - 1) * qq
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  const w = idx - lo
  return sorted[lo] * (1 - w) + sorted[hi] * w
}

export { DEFAULT_QUANTILES, DEFAULT_CAPACITY }

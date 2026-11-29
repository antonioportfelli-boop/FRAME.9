/** A single labelled time series: name + normalized labels + a numeric value. */
import { seriesKey } from '../ids.mjs'
import { sortLabels } from '../labels.mjs'
import { asFinite } from '../guards.mjs'
import { sanitizeMetricName } from './names.mjs'

export function createSeries({ name, labels, value = 0, type = 'gauge' } = {}) {
  const n = sanitizeMetricName(name)
  const l = sortLabels(labels)
  const v = asFinite(value, 0)
  return Object.freeze({
    name: n,
    labels: Object.freeze({ ...l }),
    value: v,
    type,
    key: seriesKey(n, l),
  })
}

export function addValue(series, delta) {
  const d = asFinite(delta, 0)
  return createSeries({
    name: series?.name,
    labels: series?.labels,
    value: asFinite(series?.value, 0) + d,
    type: series?.type,
  })
}

export function setValue(series, value) {
  return createSeries({
    name: series?.name,
    labels: series?.labels,
    value: asFinite(value, 0),
    type: series?.type,
  })
}

export function compareSeries(a, b) {
  const an = a?.name ?? ''
  const bn = b?.name ?? ''
  if (an < bn) return -1
  if (an > bn) return 1
  const ak = a?.key ?? ''
  const bk = b?.key ?? ''
  if (ak < bk) return -1
  if (ak > bk) return 1
  return 0
}

export function cloneSeries(series) {
  return createSeries(series || {})
}

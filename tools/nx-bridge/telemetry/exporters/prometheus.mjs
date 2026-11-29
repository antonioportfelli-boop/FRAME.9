/**
 * Prometheus-like text exposition as a pure function.
 * No bind, no listen, no HTTP, no network.
 */
import { metricHelp } from '../constants.mjs'
import { flattenSnapshot } from '../metrics/snapshot.mjs'
import { sanitizeText } from './sanitize.mjs'
import { redactString } from '../redaction.mjs'

const TYPE_LINE = {
  counter: 'counter',
  gauge: 'gauge',
  histogram: 'histogram',
  summary: 'summary',
}

export function escapeLabelValue(value) {
  const s = redactString(String(value ?? ''))
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')
}

export function formatLabels(labels) {
  if (!labels || typeof labels !== 'object') return ''
  const keys = Object.keys(labels).sort()
  if (!keys.length) return ''
  const parts = keys.map((k) => `${k}="${escapeLabelValue(labels[k])}"`)
  return `{${parts.join(',')}}`
}

export function formatSample(name, labels, value) {
  const n = asNumber(value)
  return `${name}${formatLabels(labels)} ${n}`
}

function asNumber(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  if (Object.is(n, -0)) return 0
  return n
}

function withLabels(base, extra) {
  return { ...(base || {}), ...(extra || {}) }
}

export function renderHistogram(point) {
  const lines = []
  const base = point.labels || {}
  for (const bucket of point.buckets || []) {
    lines.push(formatSample(`${point.name}_bucket`, withLabels(base, { le: bucket.le }), bucket.count))
  }
  lines.push(formatSample(`${point.name}_sum`, base, point.sum ?? 0))
  lines.push(formatSample(`${point.name}_count`, base, point.count ?? 0))
  return lines
}

export function renderSummary(point) {
  const lines = []
  const base = point.labels || {}
  for (const [q, v] of Object.entries(point.quantiles || {})) {
    if (v === null || v === undefined) continue
    lines.push(formatSample(point.name, withLabels(base, { quantile: q }), v))
  }
  lines.push(formatSample(`${point.name}_sum`, base, point.sum ?? 0))
  lines.push(formatSample(`${point.name}_count`, base, point.count ?? 0))
  return lines
}

export function renderPoint(point) {
  if (!point || !point.name) return []
  if (point.type === 'histogram' || point.buckets) return renderHistogram(point)
  if (point.type === 'summary' || point.quantiles) return renderSummary(point)
  return [formatSample(point.name, point.labels, point.value)]
}

export function groupByName(points) {
  const map = new Map()
  for (const p of points) {
    if (!p?.name) continue
    const name = p.type === 'histogram' || p.buckets ? p.name : p.type === 'summary' || p.quantiles ? p.name : p.name
    if (!map.has(name)) map.set(name, [])
    map.get(name).push(p)
  }
  return map
}

/**
 * Render a registry snapshot as Prometheus text exposition (0.0.4-like).
 * Pure: same snapshot always yields the same string.
 */
export function renderPrometheus(snapshot, { includeEof = true } = {}) {
  const points = Array.isArray(snapshot?.instruments) ? flattenSnapshot(snapshot) : Array.isArray(snapshot) ? snapshot : flattenSnapshot({ instruments: snapshot?.instruments })
  const grouped = groupByName(points)
  const names = [...grouped.keys()].sort()
  const lines = []
  for (const name of names) {
    const series = grouped.get(name)
    const type = series[0]?.type || 'gauge'
    const help = series[0]?.help || metricHelp(name)
    lines.push(`# HELP ${name} ${help}`)
    lines.push(`# TYPE ${name} ${TYPE_LINE[type] || type}`)
    for (const point of series) {
      for (const sample of renderPoint(point)) lines.push(sample)
    }
  }
  if (includeEof) lines.push('# EOF')
  const raw = lines.join('\n') + (lines.length ? '\n' : '')
  const sanitized = sanitizeText(raw)
  return sanitized.text
}

export function prometheusContentType() {
  return 'text/plain; version=0.0.4; charset=utf-8'
}

export function parseSampleLine(line) {
  if (typeof line !== 'string' || line.startsWith('#')) return null
  const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{.*\})?\s+([^\s]+)\s*$/)
  if (!m) return null
  return Object.freeze({ name: m[1], labels: m[2] || '', value: Number(m[3]) })
}

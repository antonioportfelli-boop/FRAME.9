/** Metric name validation and typing for the Prometheus-like exposition. */
import { METRIC_HELP, METRIC_NAMES, metricHelp } from '../constants.mjs'

const NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/
const TYPES = Object.freeze(['counter', 'gauge', 'histogram', 'summary'])

export const KNOWN_TYPES = Object.freeze({
  [METRIC_NAMES.callsTotal]: 'counter',
  [METRIC_NAMES.mockTotal]: 'counter',
  [METRIC_NAMES.deniedTotal]: 'counter',
  [METRIC_NAMES.failClosedTotal]: 'counter',
  [METRIC_NAMES.http403Total]: 'counter',
  [METRIC_NAMES.cardinalityOverflowTotal]: 'counter',
  [METRIC_NAMES.exportDeniedTotal]: 'counter',
  [METRIC_NAMES.sanitizerHitsTotal]: 'counter',
  [METRIC_NAMES.spansTotal]: 'counter',
  [METRIC_NAMES.errorsTotal]: 'counter',
  [METRIC_NAMES.callDurationMs]: 'histogram',
  [METRIC_NAMES.spanDurationMs]: 'histogram',
  [METRIC_NAMES.ratelimitRemaining]: 'gauge',
  [METRIC_NAMES.ratelimitLimit]: 'gauge',
  [METRIC_NAMES.queueDepth]: 'gauge',
})

export function isValidMetricName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

export function isKnownMetric(name) {
  return Object.values(METRIC_NAMES).includes(name)
}

export function typeFor(name, fallback = 'gauge') {
  return KNOWN_TYPES[name] ?? fallback
}

export function isMetricType(value) {
  return TYPES.includes(value)
}

export function helpFor(name) {
  return metricHelp(name)
}

export function sanitizeMetricName(name, fallback = 'nx_bridge_unknown') {
  if (isValidMetricName(name)) return name
  return fallback
}

export { METRIC_NAMES, METRIC_HELP, TYPES, NAME_RE }

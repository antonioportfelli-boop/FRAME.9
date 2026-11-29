/** Metric registry with cardinality admission and typed instruments. */
import { METRIC_NAMES, METRIC_HELP, DEFAULT_LATENCY_BUCKETS_MS, DEFAULT_MAX_SERIES_PER_METRIC } from '../constants.mjs'
import { createCardinalityGuard } from '../cardinality.mjs'
import { sortLabels } from '../labels.mjs'
import { asObject } from '../guards.mjs'
import { createCounter } from './counter.mjs'
import { createGauge } from './gauge.mjs'
import { createHistogram } from './histogram.mjs'
import { createSummary } from './summary.mjs'
import { helpFor, isMetricType, sanitizeMetricName, typeFor } from './names.mjs'

export function createRegistry({ maxSeriesPerMetric = DEFAULT_MAX_SERIES_PER_METRIC, buckets = DEFAULT_LATENCY_BUCKETS_MS } = {}) {
  const instruments = new Map()
  const overflowCounter = createCounter({
    name: METRIC_NAMES.cardinalityOverflowTotal,
    help: METRIC_HELP[METRIC_NAMES.cardinalityOverflowTotal],
  })
  const guard = createCardinalityGuard({
    maxSeriesPerMetric,
    onOverflow: ({ metric }) => overflowCounter.inc(1, { metric, label: 'resource' }),
  })

  function instrument(type, name, help) {
    const n = sanitizeMetricName(name)
    const existing = instruments.get(n)
    if (existing) {
      if (existing.type === type) return existing
      const alt = `${n}_${type}`
      if (instruments.has(alt) && instruments.get(alt).type === type) return instruments.get(alt)
      return instrument(type, alt, help)
    }
    const h = help || helpFor(n)
    let inst
    if (type === 'counter') inst = createCounter({ name: n, help: h })
    else if (type === 'gauge') inst = createGauge({ name: n, help: h })
    else if (type === 'histogram') inst = createHistogram({ name: n, help: h, buckets })
    else if (type === 'summary') inst = createSummary({ name: n, help: h })
    else inst = createGauge({ name: n, help: h })
    instruments.set(n, inst)
    return inst
  }

  function counter(name, help) {
    return instrument('counter', name, help)
  }

  function gauge(name, help) {
    return instrument('gauge', name, help)
  }

  function histogram(name, help) {
    return instrument('histogram', name, help)
  }

  function summary(name, help) {
    return instrument('summary', name, help)
  }

  function admit(name, labels) {
    return guard.admit(name, labels)
  }

  function inc(name, delta, labels) {
    const inst = counter(name)
    const decision = admit(name, labels)
    if (inst && typeof inst.inc === 'function') inst.inc(delta, decision.labels)
    return decision
  }

  function setGauge(name, value, labels) {
    const inst = gauge(name)
    const decision = admit(name, labels)
    if (inst && typeof inst.set === 'function') inst.set(value, decision.labels)
    return decision
  }

  function observe(name, value, labels) {
    const inst = histogram(name)
    const decision = admit(name, labels)
    if (inst && typeof inst.observe === 'function') inst.observe(value, decision.labels)
    return decision
  }

  function snapshot() {
    const list = []
    const names = [...instruments.keys()].sort()
    for (const n of names) list.push(instruments.get(n).snapshot())
    list.push(overflowCounter.snapshot())
    return Object.freeze({
      instruments: Object.freeze(list),
      cardinality: guard.snapshot(),
    })
  }

  function points() {
    const out = []
    for (const snap of snapshot().instruments) {
      for (const p of snap.points || []) out.push(p)
    }
    return out
  }

  function get(name) {
    return instruments.get(sanitizeMetricName(name)) ?? null
  }

  function ensureDefaults() {
    counter(METRIC_NAMES.callsTotal, METRIC_HELP[METRIC_NAMES.callsTotal])
    counter(METRIC_NAMES.mockTotal, METRIC_HELP[METRIC_NAMES.mockTotal])
    counter(METRIC_NAMES.deniedTotal, METRIC_HELP[METRIC_NAMES.deniedTotal])
    counter(METRIC_NAMES.failClosedTotal, METRIC_HELP[METRIC_NAMES.failClosedTotal])
    counter(METRIC_NAMES.http403Total, METRIC_HELP[METRIC_NAMES.http403Total])
    counter(METRIC_NAMES.exportDeniedTotal, METRIC_HELP[METRIC_NAMES.exportDeniedTotal])
    counter(METRIC_NAMES.sanitizerHitsTotal, METRIC_HELP[METRIC_NAMES.sanitizerHitsTotal])
    counter(METRIC_NAMES.spansTotal, METRIC_HELP[METRIC_NAMES.spansTotal])
    counter(METRIC_NAMES.errorsTotal, METRIC_HELP[METRIC_NAMES.errorsTotal])
    histogram(METRIC_NAMES.callDurationMs, METRIC_HELP[METRIC_NAMES.callDurationMs])
    histogram(METRIC_NAMES.spanDurationMs, METRIC_HELP[METRIC_NAMES.spanDurationMs])
    gauge(METRIC_NAMES.ratelimitRemaining, METRIC_HELP[METRIC_NAMES.ratelimitRemaining])
    gauge(METRIC_NAMES.ratelimitLimit, METRIC_HELP[METRIC_NAMES.ratelimitLimit])
    gauge(METRIC_NAMES.queueDepth, METRIC_HELP[METRIC_NAMES.queueDepth])
  }

  ensureDefaults()

  return Object.freeze({
    counter,
    gauge,
    histogram,
    summary,
    inc,
    setGauge,
    observe,
    admit,
    snapshot,
    points,
    get,
    cardinality: guard,
    register(type, name, help) {
      if (!isMetricType(type)) return instrument(typeFor(name), name, help)
      return instrument(type, name, help)
    },
    describe: () => Object.freeze({ metrics: instruments.size, cardinality: guard.snapshot() }),
    sortLabels,
    asObject,
  })
}

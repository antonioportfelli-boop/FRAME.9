/** Integration telemetry pipeline: metrics, traces, exporters, and SLO views. */
import { OPERATIONAL, TELEMETRY_API_VERSION } from './constants.mjs'
import { wrapClock, createClock } from './clock.mjs'
import { normalizeSeed } from './ids.mjs'
import { failClosed, ok } from './_common/integration-api.mjs'
import { createRegistry } from './metrics/registry.mjs'
import { digestSnapshot } from './metrics/snapshot.mjs'
import { slidingWindow, tumblingWindows } from './metrics/windows.mjs'
import { createTracer } from './traces/tracer.mjs'
import { createMemoryExporter } from './exporters/memory.mjs'
import { createJsonlExporter, createMemorySink } from './exporters/jsonl.mjs'
import { renderPrometheus } from './exporters/prometheus.mjs'
import { createLiveExporter, exportLive } from './exporters/live.mjs'
import { assertNoSecrets } from './exporters/sanitize.mjs'
import { budgetBurnFromEvents } from './slo/budget-burn.mjs'
import { rate403FromEvents } from './slo/rate-403.mjs'
import { mockRatioFromEvents } from './slo/mock-ratio.mjs'
import { availabilityFromEvents } from './slo/availability.mjs'
import { latencyFromEvents } from './slo/latency.mjs'
import { errorBudgetState } from './slo/error-budget.mjs'
import { createQueueTracker } from './queue.mjs'
import { createRateLimitTracker } from './ratelimit.mjs'
import { recordCall } from './record.mjs'
import { observeEnvelope } from './observe.mjs'

export function createTelemetry(options = {}) {
  const seed = normalizeSeed(options.seed)
  const clock = wrapClock(options.clock || createClock({ now: options.now ?? 0 }))
  const registry = options.registry || createRegistry({
    maxSeriesPerMetric: options.maxSeriesPerMetric,
    buckets: options.buckets,
  })
  const tracer = options.tracer || createTracer({ seed, clock, registry })
  const memory = options.memory || createMemoryExporter({ seed })
  const jsonlSink = options.jsonlSink || createMemorySink()
  const jsonl = options.jsonl || createJsonlExporter({ sink: jsonlSink, seed })
  const live = createLiveExporter({ seed, registry })
  const events = []
  const queue = createQueueTracker({ registry, seed })
  const rateLimit = createRateLimitTracker({ registry, seed })

  const pipeline = {
    apiVersion: TELEMETRY_API_VERSION,
    operational: OPERATIONAL,
    seed,
    clock,
    registry,
    tracer,
    memory,
    jsonl,
    live,
    events,
    queue,
    rateLimit,
  }

  function record(input) {
    return recordCall(pipeline, input)
  }

  function observe(envelope, extras) {
    return observeEnvelope(pipeline, envelope, extras)
  }

  function snapshot() {
    const snap = registry.snapshot()
    const spans = tracer.list()
    return Object.freeze({
      operational: OPERATIONAL,
      apiVersion: TELEMETRY_API_VERSION,
      seed,
      at: clock.now(),
      metrics: snap,
      digest: digestSnapshot(snap),
      spans: Object.freeze(spans.slice()),
      events: Object.freeze(events.slice()),
      queue: queue.snapshot(),
      rateLimit: rateLimit.snapshot(),
      cardinality: snap.cardinality,
    })
  }

  function exportMemory(extra = {}) {
    const snap = snapshot()
    return memory.exportAll({ snapshot: snap.metrics, spans: snap.spans }, { at: snap.at, requestId: extra.requestId })
  }

  function exportJsonl(extra = {}) {
    const snap = snapshot()
    return jsonl.exportAll({ snapshot: snap.metrics, spans: snap.spans }, { at: snap.at, requestId: extra.requestId })
  }

  function exportPrometheusText() {
    return renderPrometheus(registry.snapshot())
  }

  function exportLiveDenied(extra = {}) {
    return live.exportLive(snapshot(), { seed, ...extra })
  }

  function slo(opts = {}) {
    const windowed = slidingWindow(events, { windowMs: opts.windowMs, endAt: opts.endAt ?? clock.now() })
    const ev = windowed.events.length ? windowed.events : events
    return Object.freeze({
      window: windowed,
      availability: availabilityFromEvents(ev, opts),
      budgetBurn: budgetBurnFromEvents(ev, opts),
      errorBudget: errorBudgetState({
        total: ev.length,
        errors: ev.filter((e) => e.status !== 'ok').length,
        ...opts,
      }),
      rate403: rate403FromEvents(ev, opts),
      mockRatio: mockRatioFromEvents(ev),
      latency: latencyFromEvents(ev, opts),
    })
  }

  function windows(windowMs) {
    return tumblingWindows(events, { windowMs, endAt: clock.now() })
  }

  function verifyExports() {
    const text = exportPrometheusText()
    const jsonlText = typeof jsonl.text === 'function' ? jsonl.text() : ''
    const mem = memory.list()
    const a = assertNoSecrets(text)
    const b = assertNoSecrets(jsonlText)
    const c = assertNoSecrets(mem)
    const okAll = a.ok && b.ok && c.ok
    if (!okAll) return failClosed('sanitizer_hit', { seed, action: 'deny' })
    return ok('read', { prometheus: a, jsonl: b, memory: c }, { seed })
  }

  return Object.freeze({
    apiVersion: TELEMETRY_API_VERSION,
    operational: OPERATIONAL,
    seed,
    clock,
    registry,
    tracer,
    queue,
    rateLimit,
    record,
    observe,
    snapshot,
    exportMemory,
    exportJsonl,
    exportPrometheus: exportPrometheusText,
    exportLive: exportLiveDenied,
    exportOtlp: exportLiveDenied,
    exportHttp: exportLiveDenied,
    slo,
    windows,
    verifyExports,
    listEvents: () => Object.freeze(events.slice()),
    jsonlSink,
    events,
  })
}

export { exportLive }

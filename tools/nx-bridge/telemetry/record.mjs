/** Record a single integration call into metrics, traces, and the event log. */
import { METRIC_NAMES } from './constants.mjs'
import { wrapClock } from './clock.mjs'
import { failClosed, ok } from './_common/integration-api.mjs'
import { buildAttributes } from './attributes.mjs'
import { classifyCall } from './taxonomy/classify.mjs'
import { normalizeLabels } from './labels.mjs'
import { asString } from './guards.mjs'

export function metricLabelsFor(classification, resourceLabel) {
  return normalizeLabels({
    source: classification.source,
    action: classification.action,
    status: classification.status,
    reason: classification.reason,
    mode: classification.mode,
    result_class: classification.resultClass,
    resource: resourceLabel,
  })
}

export function recordCall(pipeline, input = {}) {
  try {
    return recordCallInner(pipeline, input)
  } catch {
    return failClosed('malformed_input', { seed: pipeline?.seed ?? '', requestId: input?.requestId, action: 'deny' })
  }
}

function recordCallInner(pipeline, input) {
  const seed = pipeline.seed
  const requestId = asString(input.requestId, '')
  const extracted = buildAttributes({ ...input, now: pipeline.clock.now() })
  const cls = extracted.classification
  if (!cls.valid) {
    const reason = !cls.source ? 'unknown_source' : !cls.action ? 'unknown_action' : 'malformed_input'
    return failClosed(reason, { seed, requestId, action: 'deny' })
  }
  const labels = metricLabelsFor(cls, extracted.resource.label)
  pipeline.registry.inc(METRIC_NAMES.callsTotal, 1, labels)
  if (cls.mode === 'mock' || cls.reason === 'mock') {
    pipeline.registry.inc(METRIC_NAMES.mockTotal, 1, { source: cls.source })
  }
  if (cls.mode === 'denied' || cls.reason === 'denied_side_effect' || cls.reason === 'live_export_denied') {
    pipeline.registry.inc(METRIC_NAMES.deniedTotal, 1, { source: cls.source, reason: cls.reason })
  }
  if (cls.status === 'fail_closed') {
    pipeline.registry.inc(METRIC_NAMES.failClosedTotal, 1, { source: cls.source, reason: cls.reason })
  }
  if (cls.reason === 'http_403') {
    pipeline.registry.inc(METRIC_NAMES.http403Total, 1, { source: cls.source })
  }
  if (cls.errorClass) {
    pipeline.registry.inc(METRIC_NAMES.errorsTotal, 1, { source: cls.source, reason: cls.reason })
  }
  if (extracted.durationMs !== null) {
    pipeline.registry.observe(METRIC_NAMES.callDurationMs, extracted.durationMs, {
      source: cls.source,
      action: cls.action,
      status: cls.status,
    })
  }
  if (extracted.rateLimit.remaining !== null || extracted.rateLimit.limit !== null) {
    pipeline.rateLimit.observe({ source: cls.source, rateLimit: extracted.rateLimit }, { requestId })
  }
  if (extracted.queueDepth !== null) {
    pipeline.queue.set(cls.source, extracted.queueDepth, { requestId })
  }

  const startedAt = input.startedAt ?? (extracted.durationMs !== null ? pipeline.clock.now() - extracted.durationMs : pipeline.clock.now())
  const endedAt = input.endedAt ?? pipeline.clock.now()
  const spanRes = pipeline.tracer.start({
    name: input.spanName || `nx.bridge.${cls.source}.${cls.action}`,
    kind: 'client',
    attributes: extracted.attributes,
    parent: input.parent,
    requestId,
  })
  let span = spanRes.output?.span ?? null
  if (span) {
    const ended = pipeline.tracer.end(span.spanId, {
      endedAt,
      status: cls.status,
      reason: cls.reason,
      attributes: extracted.attributes,
      requestId,
    })
    span = ended.output?.span ?? span
  }

  const event = Object.freeze({
    at: endedAt,
    startedAt,
    endedAt,
    durationMs: extracted.durationMs,
    source: cls.source,
    action: cls.action,
    status: cls.status,
    reason: cls.reason,
    mode: cls.mode,
    resultClass: cls.resultClass,
    resource: extracted.resource.label,
    requestId,
    spanId: span?.spanId ?? null,
    traceId: span?.traceId ?? null,
    attributeDigest: span?.attributeDigest ?? null,
  })
  pipeline.events.push(event)

  return ok('read', {
    event,
    span,
    labels,
    classification: cls,
  }, { seed, requestId, reason: 'ok' })
}

export function withClock(clock) {
  return wrapClock(clock)
}

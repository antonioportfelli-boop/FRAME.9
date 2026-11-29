/** Immutable span records with parent links and a digest of redacted attributes. */
import { STATUSES } from '../constants.mjs'
import { durationMs } from '../clock.mjs'
import { asFinite, asString, frozen, pickStatus } from '../guards.mjs'
import { redactAll } from '../redaction.mjs'
import { classifyReason, normalizeReason } from '../reason-codes.mjs'
import { attributeDigest, spanDigest } from './digest.mjs'
import { createEvent, createLink } from './events.mjs'
import { isSpanId, isTraceId } from './ids.mjs'

export const SPAN_KINDS = Object.freeze(['internal', 'client', 'producer', 'consumer'])

export function createSpan({
  traceId,
  spanId,
  parentSpanId = null,
  name,
  kind = 'client',
  startedAt = 0,
  endedAt = null,
  status = 'ok',
  reason = 'ok',
  attributes = {},
  events = [],
  links = [],
} = {}) {
  if (!isTraceId(traceId) || !isSpanId(spanId)) return null
  const attrs = frozen(redactAll(attributes ?? {}))
  const evs = Object.freeze((Array.isArray(events) ? events : []).map((e) => createEvent(e)))
  const lns = Object.freeze((Array.isArray(links) ? links : []).map((l) => createLink(l)).filter(Boolean))
  const st = pickStatus(status, 'ok')
  const rs = normalizeReason(reason)
  const start = asFinite(startedAt, 0)
  const end = endedAt === null || endedAt === undefined ? null : asFinite(endedAt, null)
  const span = {
    traceId,
    spanId,
    parentSpanId: isSpanId(parentSpanId) ? parentSpanId : null,
    name: asString(name, 'nx.bridge.call').slice(0, 128) || 'nx.bridge.call',
    kind: SPAN_KINDS.includes(kind) ? kind : 'internal',
    startedAt: start,
    endedAt: end,
    durationMs: end === null ? null : durationMs(start, end),
    status: st,
    reason: rs,
    resultClass: classifyReason(rs),
    attributes: attrs,
    events: evs,
    links: lns,
    attributeDigest: attributeDigest(attrs),
  }
  span.digest = spanDigest(span)
  return Object.freeze(span)
}

export function endSpan(span, { endedAt, status, reason, attributes, event } = {}) {
  if (!span) return null
  const mergedAttrs = { ...(span.attributes || {}), ...(attributes || {}) }
  const events = event ? [...(span.events || []), event] : span.events
  return createSpan({
    ...span,
    endedAt: asFinite(endedAt, span.endedAt ?? span.startedAt),
    status: status ?? span.status,
    reason: reason ?? span.reason,
    attributes: mergedAttrs,
    events,
    links: span.links,
  })
}

export function isOpen(span) {
  return Boolean(span) && span.endedAt === null
}

export function isChildOf(span, parent) {
  return Boolean(span && parent && span.traceId === parent.traceId && span.parentSpanId === parent.spanId)
}

export function validateSpan(span) {
  if (!span || typeof span !== 'object') return { ok: false, reason: 'malformed_input' }
  if (!isTraceId(span.traceId) || !isSpanId(span.spanId)) return { ok: false, reason: 'malformed_input' }
  if (span.parentSpanId && !isSpanId(span.parentSpanId)) return { ok: false, reason: 'malformed_input' }
  if (!STATUSES.includes(span.status)) return { ok: false, reason: 'unknown_status' }
  if (span.attributeDigest !== attributeDigest(span.attributes)) return { ok: false, reason: 'malformed_input' }
  if (span.digest !== spanDigest(span)) return { ok: false, reason: 'malformed_input' }
  return { ok: true, reason: 'ok' }
}

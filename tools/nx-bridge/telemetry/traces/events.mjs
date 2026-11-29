/** Span events and links. Attributes are redacted at construction time. */
import { redactAll } from '../redaction.mjs'
import { asFinite, asString, frozen } from '../guards.mjs'
import { isSpanId, isTraceId } from './ids.mjs'

export function createEvent({ name, at, attributes } = {}) {
  const n = asString(name, 'event')
  const t = asFinite(at, 0)
  return Object.freeze({
    name: n.slice(0, 128) || 'event',
    at: t,
    attributes: frozen(redactAll(attributes ?? {})),
  })
}

export function createLink({ traceId, spanId, attributes } = {}) {
  if (!isTraceId(traceId) || !isSpanId(spanId)) return null
  return Object.freeze({
    traceId,
    spanId,
    attributes: frozen(redactAll(attributes ?? {})),
  })
}

export function pushEvent(list, event) {
  const ev = event && event.name ? event : createEvent(event || {})
  const out = Array.isArray(list) ? list.slice() : []
  out.push(ev)
  return Object.freeze(out)
}

export function pushLink(list, link) {
  const ln = link && link.traceId ? link : createLink(link || {})
  if (!ln) return Object.freeze(Array.isArray(list) ? list.slice() : [])
  const out = Array.isArray(list) ? list.slice() : []
  out.push(ln)
  return Object.freeze(out)
}

/**
 * In-memory tracer. Spans are recorded against the logical clock and their
 * attributes are redacted on the way in. Nothing leaves process memory.
 */
import { SECRET_KEY_RE, canonicalize, redactValue, sha256Hex } from '../_common/integration-api.mjs'

export const SPAN_STATUSES = Object.freeze(['open', 'ok', 'reject', 'fail_closed', 'skipped'])

export function createTracer({ now = () => 0, capacity = 50_000 } = {}) {
  const clock = typeof now === 'function' ? now : () => 0
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 50_000
  const spans = []
  let spanSeq = 0
  let dropped = 0

  function startSpan(name, { traceId = 'trace_root', parentId = null, attrs = {} } = {}) {
    spanSeq += 1
    const span = {
      spanId: `span_${String(spanSeq).padStart(6, '0')}`,
      traceId: String(traceId),
      parentId,
      name: String(name),
      startMs: clock(),
      endMs: null,
      status: 'open',
      reason: null,
      attrs: redactValue(attrs && typeof attrs === 'object' ? attrs : {}),
      events: [],
    }
    spans.push(span)
    if (spans.length > cap) {
      spans.shift()
      dropped += 1
    }
    const handle = {
      spanId: span.spanId,
      traceId: span.traceId,
      addEvent(eventName, eventAttrs = {}) {
        if (span.status !== 'open') return false
        span.events.push({ name: String(eventName), atMs: clock(), attrs: redactValue(eventAttrs ?? {}) })
        return true
      },
      setAttr(key, value) {
        if (span.status !== 'open' || typeof key !== 'string') return false
        span.attrs[key] = SECRET_KEY_RE.test(key) ? '[REDACTED]' : redactValue(value)
        return true
      },
      end(status = 'ok', { reason = null, attrs: endAttrs = null } = {}) {
        if (span.status !== 'open') return false
        span.status = SPAN_STATUSES.includes(status) && status !== 'open' ? status : 'ok'
        span.reason = reason
        span.endMs = clock()
        if (endAttrs && typeof endAttrs === 'object') Object.assign(span.attrs, redactValue(endAttrs))
        return true
      },
      child(childName, opts = {}) {
        return startSpan(childName, { ...opts, traceId: span.traceId, parentId: span.spanId })
      },
    }
    return handle
  }

  function freezeSpan(s) {
    return Object.freeze({ ...s, attrs: { ...s.attrs }, events: s.events.map((e) => ({ ...e })), durationMs: s.endMs === null ? null : s.endMs - s.startMs })
  }

  function list() {
    return spans.map(freezeSpan)
  }

  function byTrace(traceId) {
    return spans.filter((s) => s.traceId === traceId).map(freezeSpan)
  }

  /** Nested tree for one trace: [{ span, children: [...] }]. */
  function tree(traceId) {
    const own = byTrace(traceId)
    const nodes = new Map(own.map((s) => [s.spanId, { span: s, children: [] }]))
    const roots = []
    for (const node of nodes.values()) {
      const parent = node.span.parentId ? nodes.get(node.span.parentId) : null
      if (parent) parent.children.push(node)
      else roots.push(node)
    }
    return roots
  }

  function openSpans() {
    return spans.filter((s) => s.status === 'open').map(freezeSpan)
  }

  /** Stable digest of all spans; equal for identical deterministic runs. */
  function digest() {
    return sha256Hex(canonicalize(spans.map((s) => ({ ...s }))))
  }

  return Object.freeze({
    startSpan,
    list,
    byTrace,
    tree,
    openSpans,
    digest,
    traceIds: () => [...new Set(spans.map((s) => s.traceId))],
    stats: () => ({ spans: spans.length, open: spans.filter((s) => s.status === 'open').length, dropped }),
  })
}

/** Render one trace tree as indented text, for debugging and the README examples. */
export function renderTraceTree(roots, indent = '') {
  const lines = []
  for (const node of roots ?? []) {
    const s = node.span
    const dur = s.durationMs === null ? 'open' : `${s.durationMs}ms`
    lines.push(`${indent}${s.name} [${s.status}${s.reason && s.reason !== 'ok' ? `:${s.reason}` : ''}] ${dur}`)
    if (node.children.length) lines.push(renderTraceTree(node.children, `${indent}  `))
  }
  return lines.filter(Boolean).join('\n')
}

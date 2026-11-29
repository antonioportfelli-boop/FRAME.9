/** Tracer that records redacted spans against an injected clock and seed. */
import { METRIC_NAMES } from '../constants.mjs'
import { wrapClock } from '../clock.mjs'
import { createSeq, normalizeSeed } from '../ids.mjs'
import { asString, frozen } from '../guards.mjs'
import { failClosed, ok } from '../_common/integration-api.mjs'
import { createContextManager } from './context.mjs'
import { createEvent } from './events.mjs'
import { childTraceContext } from './ids.mjs'
import { createSpan, endSpan, validateSpan } from './span.mjs'

export function createTracer({ seed = '', clock, sink, registry } = {}) {
  const clk = wrapClock(clock)
  const seq = createSeq(1)
  const ctx = createContextManager({ seed: normalizeSeed(seed) })
  const mem = Array.isArray(sink?.spans) ? sink.spans : []
  const store = sink && typeof sink.append === 'function'
    ? sink
    : {
        spans: mem,
        append(span) {
          mem.push(span)
        },
        list() {
          return mem.slice()
        },
      }
  const open = new Map()

  function start({ name, kind, attributes, parent, links, requestId } = {}) {
    const parentCtx = parent || ctx.current()
    const ids = childTraceContext({
      traceId: parentCtx?.traceId,
      spanId: parentCtx?.spanId,
      seed,
      seq: seq.next(),
    })
    const span = createSpan({
      ...ids,
      name: asString(name, 'nx.bridge.call'),
      kind: kind ?? 'client',
      startedAt: clk.now(),
      endedAt: null,
      status: 'ok',
      reason: 'ok',
      attributes: { requestId: requestId ?? '', ...(attributes || {}) },
      links,
    })
    if (!span) return failClosed('malformed_input', { seed, requestId, action: 'deny' })
    open.set(span.spanId, span)
    ctx.push({ ...ids, name: span.name })
    return ok('read', { span }, { seed, requestId })
  }

  function addEvent(spanId, event) {
    const current = open.get(spanId)
    if (!current) return failClosed('malformed_input', { seed, action: 'deny' })
    const ev = createEvent({ ...event, at: event?.at ?? clk.now() })
    const next = createSpan({ ...current, events: [...(current.events || []), ev] })
    open.set(spanId, next)
    return ok('read', { span: next }, { seed })
  }

  function end(spanId, fields = {}) {
    const current = open.get(spanId) || fields.span
    if (!current) return failClosed('malformed_input', { seed, requestId: fields.requestId, action: 'deny' })
    const finished = endSpan(current, { endedAt: fields.endedAt ?? clk.now(), ...fields })
    const check = validateSpan(finished)
    if (!check.ok) return failClosed(check.reason, { seed, requestId: fields.requestId, action: 'deny' })
    open.delete(spanId)
    ctx.pop(spanId)
    store.append(finished)
    if (registry) {
      try {
        registry.inc(METRIC_NAMES.spansTotal, 1, {
          source: finished.attributes?.source,
          status: finished.status,
        })
        if (finished.durationMs !== null) {
          registry.observe(METRIC_NAMES.spanDurationMs, finished.durationMs, {
            source: finished.attributes?.source,
            status: finished.status,
          })
        }
      } catch {
        // registry must never break the tracer
      }
    }
    return ok('read', { span: finished }, { seed, requestId: fields.requestId })
  }

  function list() {
    const fromStore = typeof store.list === 'function' ? store.list() : mem.slice()
    return Object.freeze(fromStore.slice())
  }

  return Object.freeze({
    start,
    end,
    addEvent,
    current: () => ctx.current(),
    openCount: () => open.size,
    list,
    snapshot: () =>
      Object.freeze({
        spans: list(),
        open: frozen([...open.values()]),
      }),
    seed: normalizeSeed(seed),
  })
}

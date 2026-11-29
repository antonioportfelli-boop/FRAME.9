/** In-memory trace context stack. No async resource binding, no network. */
import { asString } from '../guards.mjs'
import { childTraceContext, isSpanId, isTraceId } from './ids.mjs'

export function createContextManager({ seed = '' } = {}) {
  const stack = []
  let seq = 1

  function current() {
    return stack.length ? stack[stack.length - 1] : null
  }

  function push(ctx) {
    const next = normalize(ctx)
    if (!next) return current()
    stack.push(next)
    return next
  }

  function pop(spanId) {
    if (!stack.length) return null
    if (spanId && stack[stack.length - 1].spanId !== spanId) {
      const idx = stack.findIndex((c) => c.spanId === spanId)
      if (idx >= 0) {
        const [removed] = stack.splice(idx, 1)
        return removed
      }
      return null
    }
    return stack.pop() ?? null
  }

  function startChild() {
    const parent = current()
    const ctx = childTraceContext({
      traceId: parent?.traceId,
      spanId: parent?.spanId,
      seed,
      seq: seq++,
    })
    stack.push(ctx)
    return ctx
  }

  function normalize(ctx) {
    if (!ctx || typeof ctx !== 'object') return null
    const traceId = isTraceId(ctx.traceId) ? ctx.traceId : null
    const spanId = isSpanId(ctx.spanId) ? ctx.spanId : null
    if (!traceId || !spanId) return null
    return Object.freeze({
      traceId,
      spanId,
      parentSpanId: isSpanId(ctx.parentSpanId) ? ctx.parentSpanId : null,
      name: asString(ctx.name, ''),
    })
  }

  function reset() {
    stack.length = 0
  }

  return Object.freeze({ current, push, pop, startChild, reset, depth: () => stack.length, seed })
}

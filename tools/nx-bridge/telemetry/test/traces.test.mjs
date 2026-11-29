import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createClock } from '../clock.mjs'
import { createTracer } from '../traces/tracer.mjs'
import { createSpan, endSpan, isChildOf, validateSpan } from '../traces/span.mjs'
import { attributeDigest, spanDigest } from '../traces/digest.mjs'
import { newTraceId, newSpanId, formatTraceparent, parseTraceparent, isTraceId, isSpanId } from '../traces/ids.mjs'
import { createContextManager } from '../traces/context.mjs'
import { FAKE_SECRETS } from '../fixtures/tokens.mjs'

describe('ids', () => {
  it('are deterministic for a seed and 32/16 hex long', () => {
    const a = newTraceId('seed-a', 1)
    const b = newTraceId('seed-a', 1)
    const c = newTraceId('seed-a', 2)
    assert.equal(a, b)
    assert.notEqual(a, c)
    assert.equal(isTraceId(a), true)
    assert.equal(isSpanId(newSpanId('seed-a', 1)), true)
    assert.equal(a.length, 32)
    assert.equal(newSpanId('seed-a', 1).length, 16)
  })

  it('round-trips a W3C traceparent and rejects junk', () => {
    const tid = newTraceId('s', 1)
    const sid = newSpanId('s', 1)
    const header = formatTraceparent({ traceId: tid, spanId: sid })
    const parsed = parseTraceparent(header)
    assert.equal(parsed.traceId, tid)
    assert.equal(parsed.spanId, sid)
    assert.equal(parseTraceparent('not-a-header'), null)
    assert.equal(formatTraceparent({ traceId: 'zz', spanId: sid }), null)
  })
})

describe('span digests and parent links', () => {
  it('stores a digest of redacted attributes and links parent to child', () => {
    const parent = createSpan({
      traceId: newTraceId('t', 1),
      spanId: newSpanId('t', 1),
      name: 'parent',
      startedAt: 0,
      attributes: { source: 'github', token: FAKE_SECRETS.githubPatClassic },
    })
    assert.ok(parent)
    assert.equal(parent.attributes.token, '[REDACTED]')
    assert.equal(parent.attributeDigest, attributeDigest(parent.attributes))
    assert.equal(parent.digest, spanDigest(parent))
    assert.ok(!JSON.stringify(parent).includes(FAKE_SECRETS.githubPatClassic))

    const child = createSpan({
      traceId: parent.traceId,
      spanId: newSpanId('t', 2),
      parentSpanId: parent.spanId,
      name: 'child',
      startedAt: 1,
    })
    assert.equal(isChildOf(child, parent), true)
    const ended = endSpan(child, { endedAt: 10, status: 'ok', reason: 'ok' })
    assert.equal(ended.durationMs, 9)
    assert.equal(validateSpan(ended).ok, true)
    assert.equal(validateSpan({}).ok, false)
  })

  it('createSpan returns null for malformed ids and does not throw', () => {
    assert.equal(createSpan({ traceId: 'nope', spanId: 'nope' }), null)
    assert.equal(endSpan(null, {}), null)
  })
})

describe('tracer', () => {
  it('starts and ends a span against an injected clock', () => {
    const clock = createClock({ now: 100 })
    const tracer = createTracer({ seed: 'trace-seed', clock })
    const started = tracer.start({ name: 'nx.bridge.github.read', attributes: { source: 'github' }, requestId: 'r1' })
    assert.equal(started.status, 'ok')
    assert.equal(started.operational, false)
    clock.tick(25)
    const ended = tracer.end(started.output.span.spanId, { status: 'ok', reason: 'ok', requestId: 'r1' })
    assert.equal(ended.status, 'ok')
    assert.equal(ended.output.span.durationMs, 25)
    assert.equal(ended.output.span.parentSpanId, null)
    assert.equal(tracer.list().length, 1)
  })

  it('links a child to the current parent context', () => {
    const clock = createClock({ now: 0 })
    const tracer = createTracer({ seed: 'parenting', clock })
    const parent = tracer.start({ name: 'parent' })
    const child = tracer.start({ name: 'child' })
    assert.equal(child.output.span.parentSpanId, parent.output.span.spanId)
    assert.equal(child.output.span.traceId, parent.output.span.traceId)
    tracer.end(child.output.span.spanId)
    tracer.end(parent.output.span.spanId)
    assert.equal(tracer.openCount(), 0)
  })

  it('fail_closes end() on an unknown span id', () => {
    const tracer = createTracer({ seed: 'x', clock: createClock() })
    const res = tracer.end('deadbeefdeadbeef')
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'malformed_input')
  })
})

describe('context manager', () => {
  it('pushes, pops, and starts children without throwing', () => {
    const ctx = createContextManager({ seed: 'ctx' })
    assert.equal(ctx.current(), null)
    const child = ctx.startChild()
    assert.equal(isTraceId(child.traceId), true)
    ctx.pop(child.spanId)
    assert.equal(ctx.depth(), 0)
    ctx.reset()
    assert.equal(ctx.current(), null)
  })
})

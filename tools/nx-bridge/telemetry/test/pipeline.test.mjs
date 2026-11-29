import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock, OPERATIONAL, TELEMETRY_API_VERSION, METRIC_NAMES } from '../index.mjs'
import { SAMPLE_CALLS } from '../fixtures/calls.mjs'
import { sumCounter, collectGauges, collectHistograms } from '../metrics/snapshot.mjs'

describe('createTelemetry pipeline', () => {
  it('stays non-operational and records the sample catalog of calls', () => {
    const tel = createTelemetry({ seed: 'pipeline', clock: createClock({ now: 0 }) })
    assert.equal(tel.operational, OPERATIONAL)
    assert.equal(tel.operational, false)
    assert.equal(tel.apiVersion, TELEMETRY_API_VERSION)
    const results = SAMPLE_CALLS.map((c) => tel.record(c))
    for (const res of results) {
      assert.equal(res.status, 'ok')
      assert.equal(res.operational, false)
      assert.ok(res.output.event)
      assert.ok(res.output.span)
      assert.ok(res.output.span.attributeDigest)
      assert.ok(res.output.span.digest)
    }
    const snap = tel.snapshot()
    assert.equal(snap.events.length, SAMPLE_CALLS.length)
    assert.equal(snap.spans.length, SAMPLE_CALLS.length)
    assert.equal(sumCounter(snap.metrics, METRIC_NAMES.callsTotal), SAMPLE_CALLS.length)
    assert.ok(sumCounter(snap.metrics, METRIC_NAMES.mockTotal) >= 1)
    assert.ok(sumCounter(snap.metrics, METRIC_NAMES.deniedTotal) >= 1)
    assert.ok(sumCounter(snap.metrics, METRIC_NAMES.failClosedTotal) >= 1)
    assert.ok(sumCounter(snap.metrics, METRIC_NAMES.http403Total) >= 1)
    const queues = collectGauges(snap.metrics, METRIC_NAMES.queueDepth)
    assert.ok(queues.length >= 1)
    const hist = collectHistograms(snap.metrics, METRIC_NAMES.callDurationMs)
    assert.ok(hist.some((h) => h.count > 0))
    const remaining = collectGauges(snap.metrics, METRIC_NAMES.ratelimitRemaining)
    assert.ok(remaining.some((g) => g.labels.source === 'github' && g.value === 4992))
  })

  it('fail_closes unknown sources and actions without throwing', () => {
    const tel = createTelemetry({ seed: 'bad', clock: createClock() })
    const src = tel.record({ source: 'stripe', action: 'read', status: 'ok', reason: 'ok' })
    assert.equal(src.status, 'fail_closed')
    assert.equal(src.reason, 'unknown_source')
    const act = tel.record({ source: 'github', action: 'deploy', status: 'ok', reason: 'ok' })
    assert.equal(act.status, 'fail_closed')
    assert.equal(act.reason, 'unknown_action')
    const empty = tel.record(null)
    assert.equal(empty.status, 'fail_closed')
    assert.equal(tel.record({}).status, 'fail_closed')
  })

  it('computes SLO views from recorded events', () => {
    const tel = createTelemetry({ seed: 'slo', clock: createClock({ now: 0 }) })
    for (const c of SAMPLE_CALLS) tel.record(c)
    const slo = tel.slo({ windowMs: 10_000, endAt: 1000, sloTarget: 0.5 })
    assert.equal(typeof slo.availability.rate, 'number')
    assert.equal(typeof slo.budgetBurn.short.rate, 'number')
    assert.equal(typeof slo.rate403.rate, 'number')
    assert.equal(typeof slo.mockRatio.ratio, 'number')
    assert.equal(typeof slo.latency.count, 'number')
    assert.ok(Array.isArray(tel.windows(50)))
  })

  it('updates queue depth and rate limit gauges via the trackers', () => {
    const tel = createTelemetry({ seed: 'q', clock: createClock() })
    const q = tel.queue.set('github', 7)
    assert.equal(q.status, 'ok')
    assert.equal(tel.queue.get('github'), 7)
    tel.queue.inc('github', 2)
    assert.equal(tel.queue.get('github'), 9)
    tel.queue.dec('github', 1)
    assert.equal(tel.queue.get('github'), 8)
    const rl = tel.rateLimit.observe({ source: 'github', rateLimit: { remaining: 3, limit: 10 } })
    assert.equal(rl.status, 'ok')
    assert.equal(tel.rateLimit.remaining('github'), 3)
  })
})

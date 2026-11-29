import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createClock } from '../clock.mjs'
import { createRegistry } from '../metrics/registry.mjs'
import { createCounter } from '../metrics/counter.mjs'
import { createGauge } from '../metrics/gauge.mjs'
import { createHistogram, quantileFromBuckets, mergeHistogramPoints, normalizeBuckets } from '../metrics/histogram.mjs'
import { createSummary, quantile } from '../metrics/summary.mjs'
import { METRIC_NAMES } from '../constants.mjs'
import { flattenSnapshot, digestSnapshot, sumCounter } from '../metrics/snapshot.mjs'

describe('counters', () => {
  it('increments monotonically and ignores negative or non-finite deltas', () => {
    const c = createCounter({ name: METRIC_NAMES.callsTotal, help: 'calls' })
    assert.equal(c.inc(1, { source: 'github' }), 1)
    assert.equal(c.inc(4, { source: 'github' }), 5)
    assert.equal(c.inc(-2, { source: 'github' }), 5)
    assert.equal(c.inc(Number.NaN, { source: 'github' }), 5)
    assert.equal(c.inc(Infinity, { source: 'github' }), 5)
    assert.equal(c.value({ source: 'github' }), 5)
    assert.equal(c.value({ source: 'netlify' }), 0)
  })

  it('keeps series with different labels distinct', () => {
    const c = createCounter({ name: METRIC_NAMES.callsTotal })
    c.inc(1, { source: 'github', action: 'read' })
    c.inc(2, { source: 'openai', action: 'complete' })
    const points = c.points()
    assert.equal(points.length, 2)
    assert.equal(points.find((p) => p.labels.source === 'github').value, 1)
    assert.equal(points.find((p) => p.labels.source === 'openai').value, 2)
  })
})

describe('gauges', () => {
  it('sets, increments, and decrements, ignoring non-finite sets', () => {
    const g = createGauge({ name: METRIC_NAMES.queueDepth })
    assert.equal(g.set(3, { source: 'github' }), 3)
    assert.equal(g.inc(2, { source: 'github' }), 5)
    assert.equal(g.dec(1, { source: 'github' }), 4)
    assert.equal(g.set(Number.NaN, { source: 'github' }), 4)
    assert.equal(g.get({ source: 'github' }), 4)
  })
})

describe('histograms', () => {
  it('accumulates cumulative buckets, sum, and count', () => {
    const h = createHistogram({ name: METRIC_NAMES.callDurationMs, buckets: [10, 50, 100] })
    h.observe(5, { source: 'github' })
    h.observe(50, { source: 'github' })
    h.observe(120, { source: 'github' })
    const point = h.points()[0]
    assert.equal(point.count, 3)
    assert.equal(point.sum, 175)
    const byLe = Object.fromEntries(point.buckets.map((b) => [b.le, b.count]))
    assert.equal(byLe['10'], 1)
    assert.equal(byLe['50'], 2)
    assert.equal(byLe['100'], 2)
    assert.equal(byLe['+Inf'], 3)
  })

  it('ignores negative and non-finite observations', () => {
    const h = createHistogram({ name: 'h', buckets: [10] })
    h.observe(-1, { source: 'nx' })
    h.observe(Number.NaN, { source: 'nx' })
    assert.equal(h.points()[0].count, 0)
  })

  it('normalizes unsorted duplicate buckets', () => {
    assert.deepEqual(normalizeBuckets([50, 10, 10, 25]), [10, 25, 50])
  })

  it('estimates a quantile from buckets and merges points', () => {
    const h = createHistogram({ name: 'h', buckets: [10, 100] })
    h.observe(5, { source: 'nx' })
    h.observe(20, { source: 'nx' })
    const p = h.points()[0]
    const q = quantileFromBuckets(p, 0.5)
    assert.ok(q === 10 || q === 100)
    const merged = mergeHistogramPoints(p, p)
    assert.equal(merged.count, 4)
    assert.equal(merged.sum, 50)
  })
})

describe('summaries', () => {
  it('computes deterministic quantiles from a reservoir', () => {
    const s = createSummary({ name: 'lat', quantiles: [0, 0.5, 1], capacity: 32 })
    for (let i = 1; i <= 10; i += 1) s.observe(i, { source: 'nx' })
    const p = s.points()[0]
    assert.equal(p.quantiles['0'], 1)
    assert.equal(p.quantiles['1'], 10)
    assert.equal(p.quantiles['0.5'], 5.5)
    assert.equal(p.count, 10)
  })

  it('evicts oldest values when the reservoir is full', () => {
    const s = createSummary({ name: 'lat', capacity: 8, quantiles: [0] })
    for (let i = 1; i <= 20; i += 1) s.observe(i, { source: 'nx' })
    const p = s.points()[0]
    assert.equal(p.reservoir, 8)
    assert.equal(p.count, 20)
    assert.equal(p.quantiles['0'], 13)
  })

  it('quantile helper handles empty and endpoints', () => {
    assert.equal(quantile([], 0.5), null)
    assert.equal(quantile([3], 0.2), 3)
    assert.equal(quantile([1, 2, 3], 0), 1)
    assert.equal(quantile([1, 2, 3], 1), 3)
  })
})

describe('registry', () => {
  it('ensures default instruments and produces a digestable snapshot', () => {
    const r = createRegistry()
    r.inc(METRIC_NAMES.callsTotal, 2, { source: 'github', action: 'read', status: 'ok', reason: 'ok' })
    r.observe(METRIC_NAMES.callDurationMs, 12, { source: 'github' })
    r.setGauge(METRIC_NAMES.queueDepth, 4, { source: 'github' })
    const snap = r.snapshot()
    assert.ok(snap.instruments.length >= 1)
    assert.equal(typeof digestSnapshot(snap), 'string')
    assert.equal(digestSnapshot(snap).length, 64)
    assert.equal(sumCounter(snap, METRIC_NAMES.callsTotal), 2)
    const flat = flattenSnapshot(snap)
    assert.ok(flat.some((p) => p.name === METRIC_NAMES.callsTotal))
  })

  it('does not throw when names or labels are empty', () => {
    const r = createRegistry()
    r.inc('', 1, { authorization: 'Bearer nope' })
    r.observe('!!!', Number.NaN, null)
    r.setGauge('nx_bridge_queue_depth', 'x', { source: 'github' })
    assert.ok(r.snapshot())
  })
})

describe('clock', () => {
  it('ticks deterministically and formats ISO from the origin', () => {
    const clock = createClock({ now: 0, step: 10, origin: Date.parse('2026-11-29T04:24:00.000Z') })
    assert.equal(clock.now(), 0)
    assert.equal(clock.tick(), 10)
    assert.equal(clock.iso(0), '2026-11-29T04:24:00.000Z')
    assert.equal(clock.iso(1000), '2026-11-29T04:24:01.000Z')
  })
})

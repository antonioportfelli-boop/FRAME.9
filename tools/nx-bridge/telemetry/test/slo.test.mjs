import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { budgetBurn, budgetBurnFromEvents } from '../slo/budget-burn.mjs'
import { rate403, rate403FromEvents, combine403 } from '../slo/rate-403.mjs'
import { mockRatio, mockRatioFromEvents, describeMockRatio } from '../slo/mock-ratio.mjs'
import { availability, availabilityFromEvents } from '../slo/availability.mjs'
import { latencySlo, latencyFromEvents } from '../slo/latency.mjs'
import { errorBudgetState, isBudgetExhausted } from '../slo/error-budget.mjs'
import { errorRate, classifyBurn } from '../slo/helpers.mjs'

describe('budgetBurn', () => {
  it('is 1.0 when the short-window error rate equals the budget', () => {
    const r = budgetBurn({ total: 100, errors: 1, sloTarget: 0.99, windowMs: 3_600_000, longWindowMs: 86_400_000 })
    assert.equal(r.budget, 0.010000000000000009) // 1 - 0.99, floating point
    assert.ok(Math.abs(r.short.burn - 1) < 1e-12)
    assert.equal(r.class, 'budget')
  })

  it('classifies a 14.4x+ burn as critical and never throws on junk', () => {
    const hot = budgetBurn({ total: 100, errors: 20, sloTarget: 0.99 })
    assert.equal(classifyBurn(hot.short.burn), 'critical')
    const empty = budgetBurn({})
    assert.equal(empty.short.rate, 0)
    assert.equal(budgetBurn({ total: 'nope', errors: null }).short.total, 0)
  })

  it('computes from events and compares burns', () => {
    const ev = [
      { status: 'ok' },
      { status: 'fail_closed' },
      { status: 'ok' },
      { status: 'reject' },
    ]
    const r = budgetBurnFromEvents(ev, { sloTarget: 0.99 })
    assert.equal(r.short.total, 4)
    assert.equal(r.short.errors, 2)
  })
})

describe('rate403', () => {
  it('reports 0 on empty and the fraction otherwise', () => {
    assert.equal(rate403({}).status, 'empty')
    const r = rate403({ total: 200, count403: 10, windowMs: 1000 })
    assert.equal(r.rate, 0.05)
    assert.equal(r.status, 'present')
    const high = rate403({ total: 10, count403: 2 })
    assert.equal(high.status, 'high')
  })

  it('reads http_403 events and combines windows', () => {
    const ev = [{ reason: 'http_403' }, { reason: 'ok' }, { httpStatus: 403 }]
    const r = rate403FromEvents(ev)
    assert.equal(r.count, 2)
    const c = combine403([r, { total: 2, count403: 0 }])
    assert.equal(c.total, 5)
    assert.equal(c.count, 2)
  })
})

describe('mockRatio', () => {
  it('splits mock / denied / fail-closed / injected', () => {
    const r = mockRatio({ total: 10, mock: 6, denied: 2, failClosed: 1, injected: 1 })
    assert.equal(r.ratio, 0.6)
    assert.equal(r.status, 'mixed')
    assert.match(describeMockRatio(r), /60\.0% mock/)
    assert.equal(mockRatio({ total: 3, mock: 3 }).status, 'all_mock')
    assert.equal(mockRatio({ total: 3, mock: 0 }).status, 'none_mock')
  })

  it('classifies events by mode and reason', () => {
    const ev = [
      { mode: 'mock' },
      { reason: 'mock' },
      { mode: 'denied' },
      { reason: 'denied_side_effect' },
      { mode: 'fail_closed' },
      { mode: 'injected' },
    ]
    const r = mockRatioFromEvents(ev)
    assert.equal(r.mock, 2)
    assert.equal(r.denied, 2)
    assert.equal(r.injected, 1)
  })
})

describe('availability and latency', () => {
  it('meets a target when all calls succeed', () => {
    const a = availability({ total: 100, successes: 100, sloTarget: 0.99 })
    assert.equal(a.rate, 1)
    assert.equal(a.meets, true)
    const miss = availability({ total: 100, successes: 90, sloTarget: 0.99 })
    assert.ok(miss.deficit > 0)
    assert.equal(availabilityFromEvents([{ status: 'ok' }, { status: 'fail_closed' }]).successes, 1)
  })

  it('evaluates a latency quantile against a threshold', () => {
    const samples = [10, 20, 30, 40, 50]
    const ok = latencySlo({ samples, thresholdMs: 100, quantile: 0.99 })
    assert.equal(ok.meets, true)
    const slow = latencySlo({ samples: [10, 5000], thresholdMs: 100, quantile: 1 })
    assert.equal(slow.meets, false)
    assert.equal(latencyFromEvents([{ durationMs: 5 }, { durationMs: 7 }]).count, 2)
  })
})

describe('error budget state', () => {
  it('tracks remaining allowed errors', () => {
    const s = errorBudgetState({ total: 100, errors: 0, longTotal: 100, longErrors: 0, sloTarget: 0.99 })
    assert.equal(s.allowedErrors, 1)
    assert.equal(s.remainingErrors, 1)
    assert.equal(isBudgetExhausted(s), false)
    const gone = errorBudgetState({ total: 100, errors: 2, longTotal: 100, longErrors: 2, sloTarget: 0.99 })
    assert.equal(isBudgetExhausted(gone), true)
  })

  it('errorRate is clamped and never throws', () => {
    assert.equal(errorRate({ total: 0, errors: 1 }), 0)
    assert.equal(errorRate({ total: 10, errors: 2 }), 0.2)
  })
})

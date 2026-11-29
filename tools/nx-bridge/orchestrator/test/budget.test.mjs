import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_BUDGET, createBudget, normalizeBudget } from '../src/budget.mjs'
import { createLogicalClock } from '../src/clock.mjs'

test('normalizeBudget fills defaults and rejects invalid numbers', () => {
  assert.deepEqual({ ...normalizeBudget() }, { ...DEFAULT_BUDGET })
  const b = normalizeBudget({ computeUnits: 5, wallClockMs: -1, maxEvents: 2.5, maxStepsPerEvent: '4' })
  assert.equal(b.computeUnits, 5)
  assert.equal(b.wallClockMs, DEFAULT_BUDGET.wallClockMs)
  assert.equal(b.maxEvents, DEFAULT_BUDGET.maxEvents)
  assert.equal(b.maxStepsPerEvent, 4)
  assert.ok(Object.isFrozen(b))
  assert.deepEqual({ ...normalizeBudget('nonsense') }, { ...DEFAULT_BUDGET })
})

test('charge consumes units and exhausts permanently', () => {
  const b = createBudget({ computeUnits: 5 }, createLogicalClock())
  assert.equal(b.charge(3).ok, true)
  assert.equal(b.charge(2).remaining, 0)
  assert.deepEqual(b.charge(1), { ok: false, reason: 'budget_compute' })
  assert.deepEqual(b.charge(0), { ok: false, reason: 'budget_compute' })
  assert.equal(b.isExhausted(), true)
  assert.deepEqual(b.exhaustedReasons(), ['budget_compute'])
})

test('charge rejects negative and non-numeric units', () => {
  const b = createBudget({}, createLogicalClock())
  assert.deepEqual(b.charge(-1), { ok: false, reason: 'malformed_input' })
  assert.deepEqual(b.charge('x'), { ok: false, reason: 'malformed_input' })
  assert.equal(b.snapshot().usedUnits, 0)
})

test('admitEvent enforces maxEvents and counts refusals', () => {
  const b = createBudget({ maxEvents: 2 }, createLogicalClock())
  assert.equal(b.admitEvent().ok, true)
  assert.equal(b.admitEvent().admitted, 2)
  assert.deepEqual(b.admitEvent(), { ok: false, reason: 'budget_max_events' })
  const s = b.snapshot()
  assert.equal(s.admitted, 2)
  assert.equal(s.refusedEvents, 1)
  assert.deepEqual(s.exhausted, ['budget_max_events'])
})

test('wall clock is measured on the logical clock', () => {
  const clock = createLogicalClock({ startMs: 0 })
  const b = createBudget({ wallClockMs: 100 }, clock)
  clock.advance(100)
  assert.equal(b.checkClock().ok, true)
  clock.advance(1)
  assert.deepEqual(b.checkClock(), { ok: false, reason: 'budget_wall_clock' })
  assert.deepEqual(b.charge(1), { ok: false, reason: 'budget_wall_clock' })
  assert.deepEqual(b.admitEvent(), { ok: false, reason: 'budget_wall_clock' })
  assert.equal(b.snapshot().elapsedMs, 101)
})

test('canRunSteps respects maxStepsPerEvent', () => {
  const b = createBudget({ maxStepsPerEvent: 3 }, createLogicalClock())
  assert.equal(b.canRunSteps(3), true)
  assert.equal(b.canRunSteps(4), false)
  assert.equal(b.canRunSteps(1.5), false)
})

test('ledger records each charge with label and offset', () => {
  const clock = createLogicalClock({ startMs: 0 })
  const b = createBudget({}, clock)
  b.charge(2, 'wf.a')
  clock.advance(7)
  b.charge(1, 'wf.b')
  assert.deepEqual(b.ledger(), [
    { label: 'wf.a', units: 2, at: 0 },
    { label: 'wf.b', units: 1, at: 7 },
  ])
  assert.equal(b.snapshot().ledgerSize, 2)
})

test('budget works without a clock (elapsed stays 0)', () => {
  const b = createBudget({ wallClockMs: 0 })
  assert.equal(b.charge(1).ok, true)
  assert.equal(b.snapshot().elapsedMs, 0)
})

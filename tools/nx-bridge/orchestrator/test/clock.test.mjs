import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_EPOCH_MS, createLogicalClock, isIsoTimestamp } from '../src/clock.mjs'

test('starts at the default epoch', () => {
  const c = createLogicalClock()
  assert.equal(c.now(), DEFAULT_EPOCH_MS)
  assert.equal(c.iso(), '2026-11-29T04:00:00.000Z')
  assert.equal(c.elapsed(), 0)
})

test('advance and tick move forward only', () => {
  const c = createLogicalClock({ startMs: 1000, tickMs: 5 })
  assert.equal(c.tick(), 1005)
  assert.equal(c.advance(10), 1015)
  assert.equal(c.advance(-50), 1015)
  assert.equal(c.advance(Number.NaN), 1015)
  assert.equal(c.elapsed(), 15)
})

test('advanceTo never goes backwards', () => {
  const c = createLogicalClock({ startMs: 0 })
  c.advanceTo(100)
  assert.equal(c.now(), 100)
  c.advanceTo(50)
  assert.equal(c.now(), 100)
})

test('invalid options fall back to safe defaults', () => {
  const c = createLogicalClock({ startMs: 'x', tickMs: -1 })
  assert.equal(c.now(), DEFAULT_EPOCH_MS)
  assert.equal(c.tick(), DEFAULT_EPOCH_MS + 1)
})

test('reset returns to start or a new start', () => {
  const c = createLogicalClock({ startMs: 10 })
  c.advance(90)
  assert.equal(c.reset(), 10)
  assert.equal(c.reset(500), 500)
  assert.equal(c.elapsed(), 0)
})

test('isIsoTimestamp accepts ISO-8601 with zone and rejects others', () => {
  assert.equal(isIsoTimestamp('2026-11-29T04:00:00.000Z'), true)
  assert.equal(isIsoTimestamp('2026-11-29T06:00:00+02:00'), true)
  assert.equal(isIsoTimestamp('2026-11-29'), false)
  assert.equal(isIsoTimestamp('2026-11-29T04:00:00'), false)
  assert.equal(isIsoTimestamp('not a date at all, really'), false)
  assert.equal(isIsoTimestamp(12345), false)
})

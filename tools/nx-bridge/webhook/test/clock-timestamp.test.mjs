import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixedClock, isoAt, manualClock, readClock, systemClock } from '../src/clock.mjs'
import { checkWindow, DEFAULT_FUTURE_SKEW_MS, DEFAULT_WINDOW_MS, parseIsoInstant, parseTimestamp, parseUnixSeconds } from '../src/timestamp.mjs'

const T = Date.parse('2026-11-29T04:30:00.000Z')

describe('clocks', () => {
  it('fixedClock accepts numbers, ISO strings and Dates', () => {
    assert.equal(fixedClock(T).now(), T)
    assert.equal(fixedClock('2026-11-29T04:30:00.000Z').now(), T)
    assert.equal(fixedClock(new Date(T)).now(), T)
  })

  it('fixedClock falls back to epoch 0 for garbage', () => {
    assert.equal(fixedClock('not a date').now(), 0)
    assert.equal(fixedClock(Number.NaN).now(), 0)
  })

  it('manualClock advances and sets', () => {
    const c = manualClock(T)
    assert.equal(c.advance(1000), T + 1000)
    assert.equal(c.now(), T + 1000)
    assert.equal(c.set(T - 5), T - 5)
    assert.equal(c.advance(Number.NaN), T - 5)
  })

  it('systemClock tracks Date.now', () => {
    const before = Date.now()
    const v = systemClock().now()
    assert.ok(v >= before && v <= Date.now())
  })

  it('readClock returns null for throwing or non-finite clocks', () => {
    const throwing = {
      now() {
        throw new Error('x')
      },
    }
    assert.equal(readClock(throwing), null)
    assert.equal(readClock({ now: () => Number.NaN }), null)
    assert.equal(readClock({ now: () => 'soon' }), null)
    assert.equal(readClock(fixedClock(T)), T)
  })

  it('isoAt formats UTC instants', () => {
    assert.equal(isoAt(T), '2026-11-29T04:30:00.000Z')
  })
})

describe('timestamp parsing', () => {
  it('parses unix seconds strictly', () => {
    assert.equal(parseUnixSeconds('1764390600'), 1764390600000)
    assert.equal(parseUnixSeconds(1764390600), 1764390600000)
    for (const v of ['', '-1', '1.5', '1e9', ' 12', '0x10', '1234567890123', null, {}]) assert.equal(parseUnixSeconds(v), null, String(v))
  })

  it('parses ISO instants that carry a zone', () => {
    assert.equal(parseIsoInstant('2026-11-29T04:30:00Z'), T)
    assert.equal(parseIsoInstant('2026-11-29T06:30:00+02:00'), T)
    assert.equal(parseIsoInstant('2026-11-29T04:30:00.000000001Z'), T)
  })

  it('rejects zone-less or loose dates', () => {
    for (const v of ['2026-11-29T04:30:00', '2026-11-29', 'Sun, 29 Nov 2026 04:30:00 GMT', '2026-13-40T99:99:99Z', 1764390600]) {
      assert.equal(parseIsoInstant(v), null, String(v))
    }
  })

  it('parseTimestamp accepts both forms', () => {
    assert.equal(parseTimestamp('1764390600'), 1764390600000)
    assert.equal(parseTimestamp('2026-11-29T04:30:00Z'), T)
    assert.equal(parseTimestamp('yesterday'), null)
  })
})

describe('checkWindow', () => {
  it('defaults to five minutes either side', () => {
    assert.equal(DEFAULT_WINDOW_MS, 300_000)
    assert.equal(DEFAULT_FUTURE_SKEW_MS, 300_000)
  })

  it('accepts the exact boundaries', () => {
    assert.equal(checkWindow(T - DEFAULT_WINDOW_MS, T).ok, true)
    assert.equal(checkWindow(T + DEFAULT_FUTURE_SKEW_MS, T).ok, true)
  })

  it('rejects one millisecond past each boundary', () => {
    assert.equal(checkWindow(T - DEFAULT_WINDOW_MS - 1, T).code, 'timestamp_window')
    assert.equal(checkWindow(T + DEFAULT_FUTURE_SKEW_MS + 1, T).code, 'timestamp_window')
  })

  it('applies asymmetric limits', () => {
    const opts = { windowMs: 60_000, futureSkewMs: 5_000 }
    assert.equal(checkWindow(T - 59_000, T, opts).ok, true)
    assert.equal(checkWindow(T + 6_000, T, opts).code, 'timestamp_window')
  })

  it('reports age', () => {
    assert.equal(checkWindow(T - 1234, T).ageMs, 1234)
  })

  it('distinguishes missing timestamp from bad clock', () => {
    assert.equal(checkWindow(null, T).code, 'timestamp_missing')
    assert.equal(checkWindow(T, Number.NaN).code, 'internal_error')
  })

  it('property: accepts iff inside [now-window, now+skew]', () => {
    let x = 7
    for (let i = 0; i < 500; i += 1) {
      x = (x * 1103515245 + 12345) % 2147483648
      const offset = (x % 1_400_000) - 700_000
      const inside = offset >= -DEFAULT_WINDOW_MS && offset <= DEFAULT_FUTURE_SKEW_MS
      assert.equal(checkWindow(T + offset, T).ok, inside, `offset ${offset}`)
    }
  })
})

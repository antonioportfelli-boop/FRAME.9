import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NEVER_RETRY } from '../src/reasons.mjs'
import { DEFAULT_RETRY, createRetryPolicy, normalizeRetry, parseRetryAfter } from '../src/retry.mjs'
import { createRng } from '../src/rng.mjs'

test('http_403 is never retried, on any attempt', () => {
  const r = createRetryPolicy({ maxAttempts: 10 })
  for (let a = 1; a < 10; a += 1) {
    const n = r.next({ reason: 'http_403', attempt: a })
    assert.deepEqual([n.retry, n.reason, n.terminal], [false, 'http_403', 'not_retryable'])
  }
})

test('denied_side_effect is never retried', () => {
  const n = createRetryPolicy().next({ reason: 'denied_side_effect', attempt: 1 })
  assert.equal(n.retry, false)
  assert.equal(n.reason, 'denied_side_effect')
})

test('retryOn cannot opt NEVER_RETRY codes back in', () => {
  const r = createRetryPolicy({ retryOn: [...NEVER_RETRY, 'http_409'] })
  assert.deepEqual([...r.config.retryOn], ['http_409'])
  for (const code of NEVER_RETRY) assert.equal(r.eligible(code), false, code)
  assert.equal(r.eligible('http_409'), true)
})

test('transient reasons retry until maxAttempts then report retries_exhausted', () => {
  const r = createRetryPolicy({ maxAttempts: 3, jitter: 'none', baseDelayMs: 100 })
  assert.deepEqual(r.next({ reason: 'http_503', attempt: 1 }), { retry: true, delayMs: 100, reason: 'http_503' })
  assert.deepEqual(r.next({ reason: 'http_503', attempt: 2 }), { retry: true, delayMs: 200, reason: 'http_503' })
  const last = r.next({ reason: 'http_503', attempt: 3 })
  assert.deepEqual([last.retry, last.reason, last.terminal, last.lastReason], [false, 'retries_exhausted', 'max_attempts', 'http_503'])
})

test('exponential delay is capped at maxDelayMs', () => {
  const r = createRetryPolicy({ maxAttempts: 10, jitter: 'none', baseDelayMs: 1000, maxDelayMs: 3000 })
  assert.equal(r.next({ reason: 'transport_error', attempt: 5 }).delayMs, 3000)
})

test('full jitter is seeded and bounded by the exponential ceiling (property)', () => {
  for (let s = 0; s < 20; s += 1) {
    const a = createRetryPolicy({ maxAttempts: 6, baseDelayMs: 100 }, createRng(`j${s}`))
    const b = createRetryPolicy({ maxAttempts: 6, baseDelayMs: 100 }, createRng(`j${s}`))
    for (let attempt = 1; attempt < 6; attempt += 1) {
      const x = a.next({ reason: 'http_429', attempt })
      const y = b.next({ reason: 'http_429', attempt })
      assert.equal(x.delayMs, y.delayMs)
      assert.ok(x.delayMs >= 0 && x.delayMs < 100 * 2 ** (attempt - 1) + 1)
    }
  }
})

test('retryAfter raises the delay but stays under maxDelayMs', () => {
  const r = createRetryPolicy({ jitter: 'none', baseDelayMs: 10, maxDelayMs: 2000 })
  assert.equal(r.next({ reason: 'http_429', attempt: 1, retryAfterMs: 1500 }).delayMs, 1500)
  assert.equal(r.next({ reason: 'http_429', attempt: 1, retryAfterMs: 99_999 }).delayMs, 2000)
})

test('non-string or unknown reasons are not retried', () => {
  const r = createRetryPolicy()
  assert.equal(r.next({ reason: undefined, attempt: 1 }).retry, false)
  assert.equal(r.next({ reason: 'catalog_miss', attempt: 1 }).retry, false)
  assert.equal(r.next().retry, false)
})

test('normalizeRetry clamps and defaults', () => {
  const n = normalizeRetry({ maxAttempts: 99, factor: 0.5, jitter: 'weird' })
  assert.equal(n.maxAttempts, 10)
  assert.equal(n.factor, DEFAULT_RETRY.factor)
  assert.equal(n.jitter, 'full')
  assert.equal(normalizeRetry({ maxAttempts: 0 }).maxAttempts, DEFAULT_RETRY.maxAttempts)
  assert.equal(normalizeRetry({ jitter: 'none' }).jitter, 'none')
})

test('parseRetryAfter handles seconds, dates and junk', () => {
  assert.equal(parseRetryAfter('3'), 3000)
  assert.equal(parseRetryAfter('Sun, 29 Nov 2026 04:00:10 GMT', Date.parse('2026-11-29T04:00:00Z')), 10_000)
  assert.equal(parseRetryAfter('Sun, 29 Nov 2026 03:00:00 GMT', Date.parse('2026-11-29T04:00:00Z')), 0)
  assert.equal(parseRetryAfter(''), null)
  assert.equal(parseRetryAfter(null), null)
  assert.equal(parseRetryAfter('soon'), null)
})

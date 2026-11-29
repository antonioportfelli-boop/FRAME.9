import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NEVER_RETRY, REASONS, REASON_CLASSES, isKnownReason, isRetryableReason, listReasons, reasonInfo } from '../src/reasons.mjs'

test('every registered reason has a known class and a description', () => {
  for (const r of listReasons()) {
    assert.ok(REASON_CLASSES.includes(r.class), r.code)
    assert.equal(typeof r.description, 'string')
    assert.ok(r.description.length > 10, r.code)
  }
})

test('the API envelope reason codes are all registered', () => {
  for (const code of ['missing_token', 'denied_side_effect', 'malformed_input', 'transport_forbidden', 'http_403', 'signature_invalid', 'replay', 'timeout', 'mock']) {
    assert.ok(isKnownReason(code), code)
  }
})

test('http_403 and denied_side_effect are never retryable', () => {
  assert.equal(isRetryableReason('http_403'), false)
  assert.equal(isRetryableReason('denied_side_effect'), false)
  for (const code of NEVER_RETRY) assert.equal(isRetryableReason(code), false, code)
})

test('transient transport reasons are retryable', () => {
  for (const code of ['http_429', 'http_500', 'http_503', 'transport_error', 'timeout']) assert.equal(isRetryableReason(code), true, code)
})

test('unregistered http_5xx codes are derived as retryable, 4xx are not', () => {
  assert.equal(reasonInfo('http_504').retryable, true)
  assert.equal(reasonInfo('http_504').class, 'transport')
  assert.equal(reasonInfo('http_418').retryable, false)
})

test('unknown and non-string codes map to non-retryable internal classes', () => {
  assert.equal(reasonInfo('weird_code').class, 'internal')
  assert.equal(reasonInfo('weird_code').retryable, false)
  assert.equal(reasonInfo(42), REASONS.internal_error)
  assert.equal(isKnownReason('weird_code'), false)
})

test('registry objects are frozen', () => {
  assert.ok(Object.isFrozen(REASONS))
  assert.ok(Object.isFrozen(REASONS.http_403))
  assert.throws(() => {
    REASONS.http_403.retryable = true
  }, TypeError)
})

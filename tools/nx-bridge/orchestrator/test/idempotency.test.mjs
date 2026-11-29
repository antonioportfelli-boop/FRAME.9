import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIdempotencyStore } from '../src/idempotency.mjs'

function clock(start = 0) {
  let t = start
  return { now: () => t, set: (v) => (t = v) }
}

test('first claim wins; duplicates report state and outcome', () => {
  const s = createIdempotencyStore()
  assert.deepEqual(s.claim('k1', 'e1'), { claimed: true, state: 'in_flight' })
  const dup = s.claim('k1', 'e2')
  assert.equal(dup.claimed, false)
  assert.equal(dup.state, 'in_flight')
  assert.equal(dup.owner, 'e1')
  assert.equal(s.complete('k1', { status: 'completed' }), true)
  const dup2 = s.claim('k1')
  assert.deepEqual([dup2.state, dup2.outcome], ['done', { status: 'completed' }])
  assert.equal(s.stats().hits, 2)
})

test('invalid keys never claim', () => {
  const s = createIdempotencyStore()
  assert.equal(s.claim('').claimed, false)
  assert.equal(s.claim(null).state, 'invalid')
})

test('complete only applies to in-flight keys', () => {
  const s = createIdempotencyStore()
  assert.equal(s.complete('missing', {}), false)
  s.claim('k')
  assert.equal(s.complete('k', 1), true)
  assert.equal(s.complete('k', 2), false)
  assert.equal(s.get('k').outcome, 1)
})

test('release frees an in-flight claim for a later retry', () => {
  const s = createIdempotencyStore()
  s.claim('k')
  assert.equal(s.release('k'), true)
  assert.equal(s.has('k'), false)
  assert.equal(s.claim('k').claimed, true)
  s.complete('k', null)
  assert.equal(s.release('k'), false)
})

test('done entries expire after ttl on the injected clock', () => {
  const c = clock(0)
  const s = createIdempotencyStore({ ttlMs: 100, now: c.now })
  s.claim('k')
  s.complete('k', 'x')
  c.set(100)
  assert.equal(s.has('k'), true)
  c.set(101)
  assert.equal(s.has('k'), false)
  assert.equal(s.claim('k').claimed, true)
})

test('in-flight entries never expire', () => {
  const c = clock(0)
  const s = createIdempotencyStore({ ttlMs: 10, now: c.now })
  s.claim('k')
  c.set(10_000)
  assert.equal(s.claim('k').claimed, false)
})

test('sweep removes expired entries only', () => {
  const c = clock(0)
  const s = createIdempotencyStore({ ttlMs: 10, now: c.now })
  s.claim('a')
  s.complete('a')
  s.claim('b')
  c.set(50)
  assert.equal(s.sweep(), 1)
  assert.equal(s.size(), 1)
})

test('capacity evicts oldest done entries and never in-flight ones', () => {
  const c = clock(0)
  const s = createIdempotencyStore({ capacity: 2, now: c.now })
  s.claim('a')
  s.complete('a')
  c.set(1)
  s.claim('b')
  s.complete('b')
  c.set(2)
  assert.equal(s.claim('c').claimed, true)
  assert.equal(s.has('a'), false)
  assert.equal(s.has('b'), true)
  assert.equal(s.stats().evictions, 1)
  // b done, c in flight; claiming d evicts b, then the store holds two in-flight keys
  assert.equal(s.claim('d').claimed, true)
  assert.deepEqual(s.claim('e'), { claimed: false, state: 'full', outcome: null })
})

test('get returns a copy', () => {
  const s = createIdempotencyStore()
  s.claim('k', 'owner')
  const g = s.get('k')
  g.state = 'tampered'
  assert.equal(s.get('k').state, 'in_flight')
  assert.equal(s.get('missing'), null)
})

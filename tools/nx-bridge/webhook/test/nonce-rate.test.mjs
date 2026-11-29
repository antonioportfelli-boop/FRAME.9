import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createNonceStore, MAX_NONCE_LENGTH } from '../src/nonce-store.mjs'
import { createRateLimiter, DEFAULT_RATE_LIMITS } from '../src/rate-limit.mjs'

const T = 1_000_000

describe('nonce store', () => {
  it('first sighting is fresh, second is replay', () => {
    const s = createNonceStore()
    assert.equal(s.checkAndRecord('nx', 'n-1', { nowMs: T, ttlMs: 1000 }).result, 'fresh')
    assert.equal(s.checkAndRecord('nx', 'n-1', { nowMs: T + 1, ttlMs: 1000 }).result, 'replay')
  })

  it('namespaces nonces by source', () => {
    const s = createNonceStore()
    assert.equal(s.checkAndRecord('github', 'same', { nowMs: T, ttlMs: 1000 }).result, 'fresh')
    assert.equal(s.checkAndRecord('nx', 'same', { nowMs: T, ttlMs: 1000 }).result, 'fresh')
  })

  it('expires entries after their TTL', () => {
    const s = createNonceStore()
    s.checkAndRecord('nx', 'n', { nowMs: T, ttlMs: 1000 })
    assert.equal(s.has('nx', 'n', T + 999), true)
    assert.equal(s.has('nx', 'n', T + 1000), false)
    assert.equal(s.checkAndRecord('nx', 'n', { nowMs: T + 1000, ttlMs: 1000 }).result, 'fresh')
  })

  it('refuses rather than evicting live entries when full', () => {
    const s = createNonceStore({ capacity: 3 })
    for (const n of ['a', 'b', 'c']) assert.equal(s.checkAndRecord('nx', n, { nowMs: T, ttlMs: 10_000 }).result, 'fresh')
    assert.equal(s.checkAndRecord('nx', 'd', { nowMs: T, ttlMs: 10_000 }).result, 'full')
    assert.equal(s.checkAndRecord('nx', 'a', { nowMs: T, ttlMs: 10_000 }).result, 'replay')
    assert.equal(s.stats().full, 1)
  })

  it('sweeps expired entries to make room', () => {
    const s = createNonceStore({ capacity: 2 })
    s.checkAndRecord('nx', 'a', { nowMs: T, ttlMs: 100 })
    s.checkAndRecord('nx', 'b', { nowMs: T, ttlMs: 100 })
    assert.equal(s.checkAndRecord('nx', 'c', { nowMs: T + 100, ttlMs: 100 }).result, 'fresh')
    assert.equal(s.size(), 1)
  })

  it('periodic sweep keeps size bounded', () => {
    const s = createNonceStore({ capacity: 10_000, sweepEvery: 10 })
    for (let i = 0; i < 100; i += 1) s.checkAndRecord('nx', `n${i}`, { nowMs: T + i * 10, ttlMs: 5 })
    assert.ok(s.size() <= 10)
  })

  it('rejects invalid input as invalid', () => {
    const s = createNonceStore()
    const cases = [
      ['', 'n', { nowMs: T, ttlMs: 1 }],
      ['nx', '', { nowMs: T, ttlMs: 1 }],
      ['nx', 42, { nowMs: T, ttlMs: 1 }],
      ['nx', 'x'.repeat(MAX_NONCE_LENGTH + 1), { nowMs: T, ttlMs: 1 }],
      ['nx', 'n', { nowMs: Number.NaN, ttlMs: 1 }],
      ['nx', 'n', { nowMs: T, ttlMs: 0 }],
    ]
    for (const [ns, n, o] of cases) assert.equal(s.checkAndRecord(ns, n, o).result, 'invalid')
    assert.equal(s.stats().invalid, cases.length)
  })

  it('falls back to default capacity for bad config', () => {
    assert.equal(createNonceStore({ capacity: -1 }).capacity, 100_000)
    assert.equal(createNonceStore({ capacity: 1.5 }).capacity, 100_000)
  })

  it('does not retain raw nonce strings', () => {
    const s = createNonceStore()
    s.checkAndRecord('nx', 'visible-nonce-value', { nowMs: T, ttlMs: 1000 })
    assert.equal(JSON.stringify(s.stats()).includes('visible-nonce-value'), false)
  })
})

describe('rate limiter', () => {
  it('allows up to capacity then limits', () => {
    const rl = createRateLimiter({ limits: { nx: { capacity: 3, refillPerSecond: 0 } } })
    for (let i = 0; i < 3; i += 1) assert.equal(rl.take('nx', T).ok, true)
    const r = rl.take('nx', T)
    assert.equal(r.ok, false)
    assert.equal(r.retryAfterMs, null)
  })

  it('refills over injected time', () => {
    const rl = createRateLimiter({ limits: { github: { capacity: 2, refillPerSecond: 1 } } })
    rl.take('github', T)
    rl.take('github', T)
    const limited = rl.take('github', T)
    assert.equal(limited.ok, false)
    assert.equal(limited.retryAfterMs, 1000)
    assert.equal(rl.take('github', T + 999).ok, false)
    assert.equal(rl.take('github', T + 2000).ok, true)
  })

  it('never refills beyond capacity', () => {
    const rl = createRateLimiter({ limits: { nx: { capacity: 2, refillPerSecond: 100 } } })
    rl.take('nx', T)
    assert.equal(rl.peek('nx', T + 1_000_000).tokens, 2)
  })

  it('keeps sources isolated', () => {
    const rl = createRateLimiter({ limits: { netlify: { capacity: 1, refillPerSecond: 0 } } })
    rl.take('netlify', T)
    assert.equal(rl.take('netlify', T).ok, false)
    assert.equal(rl.take('github', T).ok, true)
  })

  it('maps unknown sources onto one shared bucket', () => {
    const rl = createRateLimiter({ limits: { unknown: { capacity: 1, refillPerSecond: 0 } } })
    assert.equal(rl.take('gitlab', T).key, 'unknown')
    assert.equal(rl.take('bitbucket', T).ok, false)
  })

  it('ignores time going backwards', () => {
    const rl = createRateLimiter({ limits: { nx: { capacity: 1, refillPerSecond: 1 } } })
    rl.take('nx', T)
    assert.equal(rl.take('nx', T - 10_000).ok, false)
    assert.equal(rl.take('nx', T + 1000).ok, true)
  })

  it('rejects invalid overrides and keeps defaults', () => {
    const rl = createRateLimiter({ limits: { nx: { capacity: -5, refillPerSecond: 1 } } })
    assert.deepEqual(rl.config().nx, { ...DEFAULT_RATE_LIMITS.nx })
  })

  it('fails closed on a non-finite clock', () => {
    assert.equal(createRateLimiter().take('nx', Number.NaN).ok, false)
  })

  it('counts allowed and limited per bucket', () => {
    const rl = createRateLimiter({ limits: { nx: { capacity: 1, refillPerSecond: 0 } } })
    rl.take('nx', T)
    rl.take('nx', T)
    assert.deepEqual(rl.stats().nx, { allowed: 1, limited: 1 })
  })
})

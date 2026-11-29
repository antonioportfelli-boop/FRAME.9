import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLogicalClock } from '../src/clock.mjs'
import { createPriorityQueue } from '../src/priority-queue.mjs'
import { createRng } from '../src/rng.mjs'
import { createScheduler } from '../src/scheduler.mjs'

function setup({ mode, seed = 's', weights, maxSkips } = {}) {
  const clock = createLogicalClock({ startMs: 0 })
  const queue = createPriorityQueue()
  const scheduler = createScheduler({ queue, rng: createRng(seed), clock, mode, weights, maxSkips })
  return { clock, queue, scheduler }
}

function drain(scheduler) {
  const out = []
  for (;;) {
    const p = scheduler.next()
    if (!p) break
    out.push(p)
  }
  return out
}

test('strict mode always takes the highest ready lane', () => {
  const { queue, scheduler } = setup({ mode: 'strict' })
  queue.enqueue({ id: 'l1', notBeforeMs: 0 }, 'low')
  queue.enqueue({ id: 'n1', notBeforeMs: 0 }, 'normal')
  queue.enqueue({ id: 'h1', notBeforeMs: 0 }, 'high')
  queue.enqueue({ id: 'c1', notBeforeMs: 0 }, 'critical')
  queue.enqueue({ id: 'h2', notBeforeMs: 0 }, 'high')
  assert.deepEqual(drain(scheduler).map((p) => p.item.id), ['c1', 'h1', 'h2', 'n1', 'l1'])
  assert.equal(scheduler.mode, 'strict')
})

test('weighted mode takes critical first whenever it is ready', () => {
  const { queue, scheduler } = setup({ seed: 'crit' })
  for (let i = 0; i < 5; i += 1) queue.enqueue({ id: `l${i}`, notBeforeMs: 0 }, 'low')
  for (let i = 0; i < 3; i += 1) queue.enqueue({ id: `c${i}`, notBeforeMs: 0 }, 'critical')
  const order = drain(scheduler).map((p) => p.item.id)
  assert.deepEqual(order.slice(0, 3), ['c0', 'c1', 'c2'])
})

test('weighted mode is deterministic for a seed (property)', () => {
  for (let s = 0; s < 15; s += 1) {
    const runs = [0, 1].map(() => {
      const { queue, scheduler } = setup({ seed: `det-${s}` })
      for (let i = 0; i < 30; i += 1) queue.enqueue({ id: `e${i}`, notBeforeMs: 0 }, ['high', 'normal', 'low'][i % 3])
      return drain(scheduler).map((p) => `${p.lane}:${p.item.id}`)
    })
    assert.deepEqual(runs[0], runs[1])
  }
})

test('different seeds can produce different interleavings', () => {
  const orders = new Set()
  for (let s = 0; s < 10; s += 1) {
    const { queue, scheduler } = setup({ seed: `vary-${s}` })
    for (let i = 0; i < 12; i += 1) queue.enqueue({ id: `e${i}`, notBeforeMs: 0 }, i % 2 ? 'high' : 'low')
    orders.add(drain(scheduler).map((p) => p.item.id).join(','))
  }
  assert.ok(orders.size > 1)
})

test('FIFO holds within each lane regardless of seed (property)', () => {
  for (let s = 0; s < 20; s += 1) {
    const { queue, scheduler } = setup({ seed: `fifo-${s}` })
    for (let i = 0; i < 40; i += 1) queue.enqueue({ id: i, notBeforeMs: 0 }, ['high', 'normal', 'low'][i % 3])
    const picks = drain(scheduler)
    for (const lane of ['high', 'normal', 'low']) {
      const ids = picks.filter((p) => p.lane === lane).map((p) => p.item.id)
      assert.deepEqual(ids, ids.slice().sort((a, b) => a - b))
    }
    assert.equal(picks.length, 40)
  }
})

test('starvation guard forces a lane after maxSkips', () => {
  const { queue, scheduler } = setup({ seed: 'starve', weights: { high: 1000, normal: 0, low: 0.0001 }, maxSkips: 3 })
  for (let i = 0; i < 20; i += 1) queue.enqueue({ id: `h${i}`, notBeforeMs: 0 }, 'high')
  queue.enqueue({ id: 'low-1', notBeforeMs: 0 }, 'low')
  const picks = drain(scheduler)
  const idx = picks.findIndex((p) => p.item.id === 'low-1')
  assert.ok(idx >= 0 && idx <= 3, `low picked at ${idx}`)
  assert.ok(scheduler.stats().forced >= 1 || idx < 3)
})

test('zero-weight lanes are still drained by the starvation guard', () => {
  const { queue, scheduler } = setup({ seed: 'zero', weights: { high: 1, normal: 0, low: 0 }, maxSkips: 2 })
  queue.enqueue({ id: 'n', notBeforeMs: 0 }, 'normal')
  for (let i = 0; i < 5; i += 1) queue.enqueue({ id: `h${i}`, notBeforeMs: 0 }, 'high')
  const ids = drain(scheduler).map((p) => p.item.id)
  assert.equal(ids.length, 6)
  assert.ok(ids.indexOf('n') <= 2)
})

test('idle scheduler advances the logical clock to the next ready item', () => {
  const { clock, queue, scheduler } = setup({ mode: 'strict' })
  queue.enqueue({ id: 'later', notBeforeMs: 500 }, 'normal')
  const p = scheduler.next()
  assert.equal(p.item.id, 'later')
  assert.equal(clock.now(), 500)
  assert.equal(scheduler.stats().idleAdvances, 1)
})

test('delayed high item does not block a ready low item', () => {
  const { queue, scheduler } = setup({ mode: 'strict' })
  queue.enqueue({ id: 'h-later', notBeforeMs: 100 }, 'high')
  queue.enqueue({ id: 'l-now', notBeforeMs: 0 }, 'low')
  assert.deepEqual(drain(scheduler).map((p) => p.item.id), ['l-now', 'h-later'])
})

test('history and stats track every pick', () => {
  const { queue, scheduler } = setup({ mode: 'strict' })
  queue.enqueue({ id: 'a', notBeforeMs: 0 }, 'high')
  queue.enqueue({ id: 'b', notBeforeMs: 0 }, 'low')
  drain(scheduler)
  const st = scheduler.stats()
  assert.equal(st.picks, 2)
  assert.deepEqual(st.byLane, { critical: 0, high: 1, normal: 0, low: 1 })
  assert.deepEqual(scheduler.history().map((h) => h.id), ['a', 'b'])
  assert.equal(scheduler.next(), null)
})

test('missing dependencies yield an inert scheduler', () => {
  const s = createScheduler({})
  assert.equal(s.mode, 'invalid')
  assert.equal(s.next(), null)
  assert.deepEqual(s.history(), [])
})

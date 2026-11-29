import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHeap, createPriorityQueue } from '../src/priority-queue.mjs'
import { createRng } from '../src/rng.mjs'

test('heap pops in ascending order', () => {
  const h = createHeap()
  for (const n of [5, 1, 4, 2, 3, 0]) h.push(n)
  const out = []
  while (h.size()) out.push(h.pop())
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5])
  assert.equal(h.pop(), undefined)
  assert.equal(h.peek(), undefined)
})

test('heap is stable for equal keys (FIFO)', () => {
  const h = createHeap((a, b) => a.k - b.k)
  for (let i = 0; i < 20; i += 1) h.push({ k: i % 2, i })
  const out = []
  while (h.size()) out.push(h.pop())
  assert.deepEqual(out.filter((x) => x.k === 0).map((x) => x.i), [0, 2, 4, 6, 8, 10, 12, 14, 16, 18])
  assert.deepEqual(out.filter((x) => x.k === 1).map((x) => x.i), [1, 3, 5, 7, 9, 11, 13, 15, 17, 19])
})

test('heap property holds for random input (property)', () => {
  for (let s = 0; s < 25; s += 1) {
    const rng = createRng(`heap-${s}`)
    const h = createHeap()
    const values = Array.from({ length: 200 }, () => rng.int(0, 50))
    for (const v of values) h.push(v)
    const out = []
    while (h.size()) out.push(h.pop())
    assert.deepEqual(out, values.slice().sort((a, b) => a - b))
  }
})

test('heap removeWhere keeps order of the remainder', () => {
  const h = createHeap()
  for (const n of [9, 3, 7, 1, 8, 2]) h.push(n)
  const removed = h.removeWhere((v) => v % 2 === 0)
  assert.deepEqual(removed, [2, 8])
  assert.deepEqual(h.toSortedArray(), [1, 3, 7, 9])
  assert.equal(h.size(), 4)
})

test('queue routes items to lanes and reports sizes', () => {
  const q = createPriorityQueue()
  q.enqueue({ id: 'a', notBeforeMs: 0 }, 'high')
  q.enqueue({ id: 'b', notBeforeMs: 0 }, 'low')
  q.enqueue({ id: 'c', notBeforeMs: 0 }, 'high')
  assert.deepEqual(q.sizes(), { critical: 0, high: 2, normal: 0, low: 1 })
  assert.equal(q.total(), 3)
  assert.equal(q.dequeue('high').id, 'a')
  assert.equal(q.dequeue('high').id, 'c')
  assert.equal(q.dequeue('high'), undefined)
})

test('queue rejects unknown lanes and enforces capacity', () => {
  const q = createPriorityQueue({ capacity: { low: 2 } })
  assert.deepEqual(q.enqueue({}, 'urgent'), { ok: false, reason: 'malformed_input' })
  assert.equal(q.enqueue({}, 'low').ok, true)
  assert.equal(q.enqueue({}, 'low').ok, true)
  assert.deepEqual(q.enqueue({}, 'low'), { ok: false, reason: 'queue_full' })
  assert.equal(q.capacity().low, 2)
  assert.equal(q.capacity().high, 1024)
  assert.equal(q.dequeue('nope'), undefined)
})

test('readiness honours notBeforeMs', () => {
  const q = createPriorityQueue()
  q.enqueue({ id: 'later', notBeforeMs: 100 }, 'normal')
  q.enqueue({ id: 'now', notBeforeMs: 0 }, 'low')
  assert.deepEqual(q.readyLanes(10), ['low'])
  assert.deepEqual(q.readyLanes(100), ['normal', 'low'])
  assert.equal(q.nextReadyAt(), 0)
  q.dequeue('low')
  assert.equal(q.nextReadyAt(), 100)
  q.dequeue('normal')
  assert.equal(q.nextReadyAt(), null)
})

test('within a lane, earlier notBefore drains first, then FIFO', () => {
  const q = createPriorityQueue()
  q.enqueue({ id: 'b', notBeforeMs: 5 }, 'normal')
  q.enqueue({ id: 'a', notBeforeMs: 1 }, 'normal')
  q.enqueue({ id: 'c', notBeforeMs: 5 }, 'normal')
  assert.deepEqual([q.dequeue('normal').id, q.dequeue('normal').id, q.dequeue('normal').id], ['a', 'b', 'c'])
})

test('snapshot and removeWhere across lanes', () => {
  const q = createPriorityQueue()
  q.enqueue({ id: 'x1', notBeforeMs: 0 }, 'critical')
  q.enqueue({ id: 'y1', notBeforeMs: 0 }, 'normal')
  q.enqueue({ id: 'x2', notBeforeMs: 0 }, 'normal')
  assert.deepEqual(q.snapshot().normal.map((i) => i.id), ['y1', 'x2'])
  const removed = q.removeWhere((i) => i.id.startsWith('x'))
  assert.deepEqual(removed.map((i) => i.id).sort(), ['x1', 'x2'])
  assert.equal(q.total(), 1)
  assert.equal(q.peek('normal').id, 'y1')
})

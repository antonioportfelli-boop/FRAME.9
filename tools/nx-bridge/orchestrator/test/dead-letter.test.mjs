import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDeadLetterQueue } from '../src/dead-letter.mjs'

const ev = (id) => ({ id, type: 'github.push', idempotencyKey: `idem_${id}` })

test('add records reason, class and frozen attempts', () => {
  const q = createDeadLetterQueue({ now: () => 42 })
  const e = q.add({ event: ev('a'), reason: 'http_503', attempts: [{ attempt: 1, reason: 'http_503' }], workflow: 'w', step: 's' })
  assert.equal(e.dlqSeq, 1)
  assert.equal(e.at, 42)
  assert.equal(e.reasonClass, 'transport')
  assert.equal(e.requeueable, true)
  assert.ok(Object.isFrozen(e))
  assert.ok(Object.isFrozen(e.attempts[0]))
  assert.equal(q.size(), 1)
})

test('non-object events are ignored', () => {
  const q = createDeadLetterQueue()
  assert.equal(q.add({ event: null, reason: 'x' }), null)
  assert.equal(q.add(), null)
  assert.equal(q.size(), 0)
})

test('http_403 and denied_side_effect entries are not requeueable', () => {
  const q = createDeadLetterQueue()
  const a = q.add({ event: ev('a'), reason: 'http_403' })
  const b = q.add({ event: ev('b'), reason: 'denied_side_effect' })
  assert.equal(a.requeueable, false)
  assert.equal(b.requeueable, false)
  assert.deepEqual([q.requeue(a.dlqSeq).ok, q.requeue(a.dlqSeq).reason], [false, 'http_403'])
  assert.equal(q.requeue(b.dlqSeq).reason, 'denied_side_effect')
  assert.equal(q.size(), 2)
})

test('input-class and transport_forbidden failures are not requeueable', () => {
  const q = createDeadLetterQueue()
  assert.equal(q.add({ event: ev('a'), reason: 'catalog_miss' }).requeueable, false)
  assert.equal(q.add({ event: ev('b'), reason: 'transport_forbidden' }).requeueable, false)
  assert.equal(q.requeue(1).reason, 'policy_denied')
})

test('requeue removes a transient entry and returns the event', () => {
  const q = createDeadLetterQueue()
  const e = q.add({ event: ev('a'), reason: 'retries_exhausted' })
  const r = q.requeue(e.dlqSeq)
  assert.equal(r.ok, true)
  assert.equal(r.event.id, 'a')
  assert.equal(q.size(), 0)
  assert.equal(q.requeue(e.dlqSeq).reason, 'malformed_input')
})

test('budget refusals are requeueable', () => {
  const q = createDeadLetterQueue()
  assert.equal(q.add({ event: ev('a'), reason: 'budget_max_events' }).requeueable, true)
})

test('capacity drops the oldest entries', () => {
  const q = createDeadLetterQueue({ capacity: 2 })
  q.add({ event: ev('a'), reason: 'x' })
  q.add({ event: ev('b'), reason: 'x' })
  q.add({ event: ev('c'), reason: 'x' })
  assert.deepEqual(q.list().map((e) => e.eventId), ['b', 'c'])
  assert.equal(q.stats().dropped, 1)
})

test('byReason counts and find filters', () => {
  const q = createDeadLetterQueue()
  q.add({ event: ev('a'), reason: 'http_403' })
  q.add({ event: ev('b'), reason: 'denied_side_effect' })
  q.add({ event: ev('c'), reason: 'http_403' })
  assert.deepEqual(q.byReason(), { denied_side_effect: 1, http_403: 2 })
  assert.equal(q.find((e) => e.reason === 'http_403').length, 2)
  assert.deepEqual(q.find('nope'), [])
})

test('non-string reasons become internal_error', () => {
  const q = createDeadLetterQueue()
  assert.equal(q.add({ event: ev('a'), reason: 7 }).reason, 'internal_error')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuditLog, GENESIS_HASH } from './chain.mjs'
import { createMemorySink } from './sink.mjs'
import { REDACTED } from '../policy/secrets.mjs'

function clock(start = 1000) {
  let t = start
  return () => t++
}

test('append-only chain verifies and reports a deterministic head', () => {
  const log = createAuditLog({ now: clock() })
  const a = log.append({ kind: 'evaluate', action: 'run', agentId: 'kratt-01' })
  const b = log.append({ kind: 'evaluate', action: 'deny', agentId: 'kratt-02' })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.operational, false)
  assert.equal(b.entry.prevHash, a.entry.hash)
  assert.equal(a.entry.prevHash, GENESIS_HASH)
  assert.equal(a.entry.seq, 0)
  assert.equal(b.entry.seq, 1)
  const verified = log.verify()
  assert.equal(verified.ok, true)
  assert.equal(verified.operational, false)
  assert.equal(verified.length, 2)
  assert.equal(verified.head, b.entry.hash)
  assert.equal(log.head(), b.entry.hash)
  assert.equal(Object.isFrozen(a.entry), true)
})

test('verify fails on bitflip, splice, reorder, deletion, and wrong head', () => {
  const log = createAuditLog({ now: clock() })
  log.append({ kind: 'one', n: 1 })
  log.append({ kind: 'two', n: 2 })
  log.append({ kind: 'three', n: 3 })
  const rows = log.entries()
  assert.equal(log.verify(rows).ok, true)

  const bitflip = structuredClone(rows)
  bitflip[1] = { ...bitflip[1], payload: { ...bitflip[1].payload, n: 99 } }
  const bit = log.verify(bitflip)
  assert.equal(bit.ok, false)
  assert.equal(bit.reason, 'bitflip')
  assert.equal(bit.brokenAt, 1)

  const spliced = structuredClone(rows)
  spliced.splice(1, 0, structuredClone(rows[2]))
  const splice = log.verify(spliced)
  assert.equal(splice.ok, false)
  assert.ok(['seq_gap', 'broken_chain', 'bitflip'].includes(splice.reason))

  const reordered = [rows[0], rows[2], rows[1]].map((row) => structuredClone(row))
  const reorder = log.verify(reordered)
  assert.equal(reorder.ok, false)

  const deleted = [structuredClone(rows[0]), structuredClone(rows[2])]
  const deletion = log.verify(deleted)
  assert.equal(deletion.ok, false)

  const wrongHead = log.verify(rows, { expectedHead: 'ab'.repeat(32) })
  assert.equal(wrongHead.ok, false)
  assert.equal(wrongHead.reason, 'wrong_head')

  const emptyWrong = log.verify([], { expectedHead: rows[2].hash })
  assert.equal(emptyWrong.ok, false)
  assert.equal(emptyWrong.reason, 'wrong_head')
})

test('payloads are redacted before hashing so secrets never enter the chain', () => {
  const log = createAuditLog({ now: clock() })
  const receipt = log.append({ kind: 'request', action: 'run', apiKey: 'sk-not-a-real-key', note: 'ghp_notareal' })
  assert.equal(receipt.ok, true)
  const body = JSON.stringify(receipt.entry)
  assert.equal(body.includes('sk-'), false)
  assert.equal(body.includes('ghp_'), false)
  assert.equal(receipt.entry.payload.apiKey, REDACTED)
  assert.equal(receipt.entry.payload.note, REDACTED)
  assert.equal(log.verify().ok, true)
})

test('injected sink is used and the default memory sink cannot be spliced via entries()', () => {
  const sink = createMemorySink()
  const log = createAuditLog({ sink, now: clock() })
  log.append({ kind: 'a' })
  log.append({ kind: 'b' })
  const copy = log.entries()
  copy.pop()
  assert.equal(log.entries().length, 2)
  assert.equal(log.verify().ok, true)
})

test('append and verify never throw on hostile input', () => {
  const log = createAuditLog({ now: clock() })
  const cyclic = { kind: 'x' }
  cyclic.self = cyclic
  const throwing = {}
  Object.defineProperty(throwing, 'kind', {
    enumerable: true,
    get() {
      throw new Error('boom')
    },
  })
  for (const event of [undefined, null, [], new Proxy({ kind: 'x' }, {}), cyclic, throwing, new Date()]) {
    let receipt
    assert.doesNotThrow(() => {
      receipt = log.append(event)
    })
    assert.equal(receipt.ok, false)
    assert.equal(receipt.operational, false)
  }
  let verified
  assert.doesNotThrow(() => {
    verified = log.verify(new Proxy([], {}))
  })
  assert.equal(verified.ok, false)
  assert.equal(verified.operational, false)
})

test('same payload and clock produce a byte-identical hash', () => {
  const a = createAuditLog({ now: () => 42 })
  const b = createAuditLog({ now: () => 42 })
  const ra = a.append({ kind: 'evaluate', action: 'run' })
  const rb = b.append({ kind: 'evaluate', action: 'run' })
  assert.equal(ra.entry.hash, rb.entry.hash)
  assert.equal(JSON.stringify(ra.entry), JSON.stringify(rb.entry))
})

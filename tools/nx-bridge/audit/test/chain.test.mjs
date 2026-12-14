import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { createAuditLog } from '../_common/audit-log.mjs'
import {
  ZERO_DIGEST,
  GENESIS_ANCHOR,
  buildEntry,
  computeEntryDigest,
  verifyChain,
  chainHead,
  entryShapeError,
  isValidAnchor,
  checkEntry,
} from '../src/chain.mjs'
import { CHAIN_REASONS as C } from '../src/reason-codes.mjs'
import { makeService, seedEntries, mutableCopy, flipHexBit, flipCharBit } from './fixtures/builders.mjs'

function manualChain(n, { anchor = GENESIS_ANCHOR } = {}) {
  const out = []
  let prev = anchor.digest
  for (let i = 0; i < n; i++) {
    const e = buildEntry({
      seq: anchor.seq + i + 1,
      prevDigest: prev,
      ts: new Date(Date.UTC(2026, 10, 29, 4, 0, i)).toISOString(),
      actor: 'steel-kernel',
      kind: i % 2 ? 'mock' : 'client_call',
      ctx: { requestId: `req-${i}`, repo: 'antonioportfelli-boop/FRAME.9' },
      data: { i },
    })
    out.push(e)
    prev = e.digest
  }
  return out
}

test('digest formula is exactly the frozen contract', () => {
  const [e] = manualChain(1)
  const expected = sha256Hex(
    canonicalize({ seq: e.seq, prevDigest: e.prevDigest, ts: e.ts, actor: e.actor, kind: e.kind, payloadRedacted: e.payloadRedacted }),
  )
  assert.equal(e.digest, expected)
  assert.equal(computeEntryDigest(e), expected)
  assert.equal(e.prevDigest, ZERO_DIGEST)
  assert.equal(e.seq, 1)
})

test('entries are deep-frozen and mirror their hashed ctx', () => {
  const [e] = manualChain(1)
  assert.ok(Object.isFrozen(e))
  assert.ok(Object.isFrozen(e.payloadRedacted))
  assert.ok(Object.isFrozen(e.payloadRedacted.ctx))
  assert.equal(e.requestId, e.payloadRedacted.ctx.requestId)
  assert.equal(e.repo, e.payloadRedacted.ctx.repo)
  assert.equal(e.siteId, null)
  assert.equal(e.receiptDigest, null)
})

test('an intact chain verifies, with head and length', () => {
  const chain = manualChain(25)
  const v = verifyChain(chain)
  assert.deepEqual({ ok: v.ok, breakAt: v.breakAt, index: v.index, reason: v.reason, length: v.length }, { ok: true, breakAt: 0, index: -1, reason: C.ok, length: 25 })
  assert.deepEqual(v.head, { seq: 25, digest: chain[24].digest })
  assert.deepEqual(verifyChain([]), { ok: true, breakAt: 0, index: -1, reason: C.ok, length: 0, head: GENESIS_ANCHOR })
})

test('bit flip in a mid-chain payload => breakAt is that seq (digest_mismatch)', () => {
  const chain = mutableCopy(manualChain(20))
  chain[9].payloadRedacted.data.i = chain[9].payloadRedacted.data.i ^ 1
  const v = verifyChain(chain)
  assert.equal(v.ok, false)
  assert.equal(v.breakAt, 10)
  assert.equal(v.index, 9)
  assert.equal(v.reason, C.digestMismatch)
  assert.equal(v.head.seq, 9)
})

test('bit flip in the stored digest mid-chain => breakAt at the flipped entry', () => {
  for (const pos of [0, 17, 63]) {
    const chain = mutableCopy(manualChain(12))
    chain[5].digest = flipHexBit(chain[5].digest, pos)
    const v = verifyChain(chain)
    assert.equal(v.breakAt, 6, `pos ${pos}`)
    assert.equal(v.reason, C.digestMismatch)
  }
})

test('bit flip in prevDigest, ts, actor and kind are all caught at the right seq', () => {
  const cases = [
    ['prevDigest', (e) => (e.prevDigest = flipHexBit(e.prevDigest, 3)), C.prevLinkMismatch],
    ['ts', (e) => (e.ts = e.ts.replace(':0', ':1')), C.digestMismatch],
    ['actor', (e) => (e.actor = flipCharBit(e.actor, 2)), C.digestMismatch],
    ['kind', (e) => (e.kind = e.kind === 'mock' ? 'error' : 'mock'), C.digestMismatch],
    ['kind-invalid', (e) => (e.kind = 'teleport'), C.kindInvalid],
  ]
  for (const [name, mutate, reason] of cases) {
    const chain = mutableCopy(manualChain(10))
    mutate(chain[6])
    const v = verifyChain(chain)
    assert.equal(v.breakAt, 7, name)
    assert.equal(v.reason, reason, name)
  }
})

test('editing an unhashed mirror is caught as mirror_mismatch', () => {
  const chain = mutableCopy(manualChain(8))
  chain[3].repo = 'someone-else/repo'
  const v = verifyChain(chain)
  assert.equal(v.breakAt, 4)
  assert.equal(v.reason, C.mirrorMismatch)
  const chain2 = mutableCopy(manualChain(8))
  chain2[2].requestId = 'req-forged'
  assert.equal(verifyChain(chain2).reason, C.mirrorMismatch)
})

test('removed, duplicated and reordered entries are detected', () => {
  const removed = mutableCopy(manualChain(10))
  removed.splice(4, 1)
  assert.deepEqual([verifyChain(removed).breakAt, verifyChain(removed).reason], [6, C.seqGap])
  const dup = mutableCopy(manualChain(10))
  dup.splice(5, 0, dup[4])
  assert.deepEqual([verifyChain(dup).breakAt, verifyChain(dup).reason], [5, C.seqDuplicate])
  const swapped = mutableCopy(manualChain(10))
  ;[swapped[2], swapped[3]] = [swapped[3], swapped[2]]
  assert.equal(verifyChain(swapped).breakAt, 4)
  assert.equal(verifyChain(swapped).reason, C.seqGap)
})

test('a re-hashed forged entry still breaks the link to its successor', () => {
  const chain = mutableCopy(manualChain(10))
  const forged = buildEntry({
    seq: 5,
    prevDigest: chain[3].digest,
    ts: chain[4].ts,
    actor: 'attacker',
    kind: 'client_call',
    ctx: { requestId: 'req-4' },
    data: { i: 999 },
  })
  chain[4] = mutableCopy([forged])[0]
  const v = verifyChain(chain)
  assert.equal(v.breakAt, 6)
  assert.equal(v.reason, C.prevLinkMismatch)
})

test('truncating the tail is invisible to verifyChain alone (needs a trusted head)', () => {
  const chain = manualChain(10)
  const truncated = chain.slice(0, 7)
  assert.equal(verifyChain(truncated).ok, true)
  assert.notEqual(chainHead(truncated).digest, chainHead(chain).digest)
})

test('malformed entries never throw and report malformed_entry', () => {
  const chain = mutableCopy(manualChain(4))
  for (const bad of [null, 7, 'x', [], { seq: 3 }, { ...chain[2], ts: 'not a date' }, { ...chain[2], digest: 'xyz' }, { ...chain[2], actor: '' }, { ...chain[2], payloadRedacted: [] }]) {
    const list = [...chain.slice(0, 2), bad, chain[3]]
    const v = verifyChain(list)
    assert.equal(v.ok, false)
    assert.equal(v.index, 2)
    assert.equal(v.reason, C.malformedEntry, JSON.stringify(bad))
    assert.equal(v.breakAt, 3)
  }
  const throwing = Object.defineProperty({}, 'seq', {
    get() {
      throw new Error('boom')
    },
  })
  assert.equal(verifyChain([throwing]).reason, C.malformedEntry)
})

test('non-array input and invalid anchors are reported, not thrown', () => {
  assert.equal(verifyChain(null).reason, C.notArray)
  assert.equal(verifyChain({ length: 1 }).reason, C.notArray)
  assert.equal(verifyChain([], { anchor: { seq: -1, digest: ZERO_DIGEST } }).reason, C.anchorInvalid)
  assert.equal(verifyChain([], { anchor: { seq: 0, digest: 'nothex' } }).reason, C.anchorInvalid)
  assert.equal(isValidAnchor(GENESIS_ANCHOR), true)
  assert.equal(isValidAnchor(null), false)
})

test('a slice verifies from its anchor and not from genesis', () => {
  const chain = manualChain(10)
  const slice = chain.slice(4)
  assert.equal(verifyChain(slice).ok, false)
  assert.equal(verifyChain(slice).reason, C.seqGap)
  const anchor = { seq: chain[3].seq, digest: chain[3].digest }
  assert.equal(verifyChain(slice, { anchor }).ok, true)
  const anchored = manualChain(3, { anchor: { seq: 100, digest: 'a'.repeat(64) } })
  assert.equal(anchored[0].seq, 101)
  assert.equal(verifyChain(anchored, { anchor: { seq: 100, digest: 'a'.repeat(64) } }).ok, true)
})

test('checkEntry and entryShapeError are usable standalone', () => {
  const [e] = manualChain(1)
  assert.equal(entryShapeError(e), null)
  assert.equal(checkEntry(e, 1, ZERO_DIGEST), null)
  assert.equal(checkEntry(e, 2, ZERO_DIGEST), C.seqDuplicate)
  assert.equal(checkEntry(e, 0, ZERO_DIGEST), C.seqGap)
  assert.equal(checkEntry(e, 1, 'f'.repeat(64)), C.prevLinkMismatch)
})

test('chains written by the frozen kernel verify with this verifier (contract compatibility)', () => {
  const kernel = createAuditLog()
  kernel.append({ ts: '2026-11-29T04:00:00.000Z', actor: 'nx', kind: 'client_call', payload: { a: 1 } })
  kernel.append({ ts: '2026-11-29T04:00:01.000Z', actor: 'nx', kind: 'mock', payload: { b: 2 } })
  assert.equal(kernel.verifyChain().ok, true)
  const v = verifyChain(kernel.list())
  assert.equal(v.ok, true, v.reason)
})

test('service-written chains verify with the frozen kernel verifier too', async () => {
  const service = makeService()
  await seedEntries(service, 6)
  const head = await service.head()
  const entries = []
  for (let s = 1; s <= head.output.seq; s++) entries.push((await service.get(s)).output.entry)
  const kernel = createAuditLog({ sink: { append() {}, list: () => entries } })
  assert.deepEqual(kernel.verifyChain(), { ok: true, breakAt: 0, length: 6 })
})

test('service tamper: mutate a stored entry through a custom sink => verify reports breakAt', async () => {
  const backing = []
  const sink = { append: (e) => backing.push(JSON.parse(JSON.stringify(e))), list: () => backing.slice() }
  const service = makeService({ sink })
  await seedEntries(service, 15)
  assert.equal((await service.verify()).status, 'ok')
  backing[7].payloadRedacted.data.index ^= 1
  const v = await service.verify()
  assert.equal(v.status, 'reject')
  assert.equal(v.reason, 'chain_broken')
  assert.equal(v.output.breakAt, 8)
  assert.equal(v.output.reason, C.digestMismatch)
})

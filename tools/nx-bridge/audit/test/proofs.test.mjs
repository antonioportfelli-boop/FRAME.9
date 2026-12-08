import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { MERKLE_EMPTY_ROOT, leafHash, nodeHash, merkleRoot, inclusionProof, verifyInclusion, splitPoint } from '../src/merkle.mjs'
import { buildReceiptProof, verifyReceiptProof, buildEntryProof, verifyEntryProof, entriesRoot, RECEIPT_PROOF_FORMAT } from '../src/receipt-proof.mjs'
import { receiptDigest, isReceiptShape, isHexDigest } from '../_common/receipt-digest.mjs'
import { verifyWebhook } from '../_common/webhook-receipt.mjs'
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { PROOF_REASONS as P } from '../src/reason-codes.mjs'
import { makeService, makeReceipt, seedEntries, TEST_HMAC_KEY, flipHexBit } from './fixtures/builders.mjs'

const h = (i) => createHash('sha256').update(`leaf-${i}`).digest('hex')

test('RFC 6962 vectors: empty tree and empty-leaf hash', () => {
  assert.equal(MERKLE_EMPTY_ROOT, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(merkleRoot([]), MERKLE_EMPTY_ROOT)
  // sha256(0x00): the RFC 6962 hash of an empty leaf.
  assert.equal(leafHash(''), '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d')
})

test('tree shape: one leaf is its leaf hash; two leaves are one node; splitPoint', () => {
  assert.equal(merkleRoot([h(0)]), leafHash(h(0)))
  assert.equal(merkleRoot([h(0), h(1)]), nodeHash(leafHash(h(0)), leafHash(h(1))))
  const three = nodeHash(nodeHash(leafHash(h(0)), leafHash(h(1))), leafHash(h(2)))
  assert.equal(merkleRoot([h(0), h(1), h(2)]), three)
  assert.deepEqual([2, 3, 4, 5, 8, 9].map(splitPoint), [1, 2, 2, 4, 4, 8])
})

test('every leaf of every tree size 1..40 proves and wrong leaves/indices fail', () => {
  for (let n = 1; n <= 40; n++) {
    const leaves = Array.from({ length: n }, (_, i) => h(i))
    const root = merkleRoot(leaves)
    for (let i = 0; i < n; i++) {
      const p = inclusionProof(leaves, i)
      assert.equal(p.root, root)
      assert.equal(verifyInclusion({ leaf: leaves[i], leafIndex: i, treeSize: n, path: p.path, root }), true, `n=${n} i=${i}`)
      if (n > 1) {
        assert.equal(verifyInclusion({ leaf: leaves[(i + 1) % n], leafIndex: i, treeSize: n, path: p.path, root }), false)
        assert.equal(verifyInclusion({ leaf: leaves[i], leafIndex: (i + 1) % n, treeSize: n, path: p.path, root }), false)
      }
    }
  }
})

test('verifyInclusion rejects tampered paths, sizes and malformed input without throwing', () => {
  const leaves = Array.from({ length: 13 }, (_, i) => h(i))
  const root = merkleRoot(leaves)
  const p = inclusionProof(leaves, 6)
  const path = [...p.path]
  path[1] = flipHexBit(path[1], 5)
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 6, treeSize: 13, path, root }), false)
  // Tree size is bound by the signed/trusted head, not by the path alone: sizes with
  // the same subtree structure (13 vs 14 here) verify identically, per RFC 9162.
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 6, treeSize: 14, path: p.path, root }), true)
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 6, treeSize: 7, path: p.path, root }), false)
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 6, treeSize: 13, path: p.path.slice(1), root }), false)
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 6, treeSize: 13, path: [...p.path, h(99)], root }), false)
  assert.equal(verifyInclusion({ leaf: leaves[6], leafIndex: 13, treeSize: 13, path: p.path, root }), false)
  assert.equal(verifyInclusion({ leaf: 'zz', leafIndex: 0, treeSize: 1, path: [], root }), false)
  assert.equal(verifyInclusion({}), false)
  assert.equal(inclusionProof(leaves, 13).ok, false)
  assert.equal(inclusionProof(['nothex'], 0).ok, false)
  assert.equal(merkleRoot(['nothex']), null)
  assert.equal(merkleRoot('x'), null)
})

test('a leaf digest can never be passed off as an interior node (domain separation)', () => {
  const leaves = [h(0), h(1), h(2), h(3)]
  const root = merkleRoot(leaves)
  const interior = nodeHash(leafHash(h(0)), leafHash(h(1)))
  const p = inclusionProof(leaves, 2)
  assert.equal(verifyInclusion({ leaf: interior, leafIndex: 0, treeSize: 2, path: [p.path[1]], root }), false)
})

test('shared receipt digest: canonical, signature-sensitive, null for non-receipts', () => {
  const r = makeReceipt(1)
  assert.equal(isReceiptShape(r), true)
  assert.equal(receiptDigest(r), sha256Hex(canonicalize(r)))
  assert.ok(isHexDigest(receiptDigest(r)))
  const resigned = makeReceipt(1, { secret: 'another-unit-test-key' })
  assert.notEqual(receiptDigest(resigned), receiptDigest(r))
  assert.equal(receiptDigest({ ...r, id: 'bad id' }), null)
  assert.equal(receiptDigest({ ...r, type: 'netlify.unknown' }), null)
  assert.equal(receiptDigest(null), null)
  assert.equal(isReceiptShape({ ...r, nonce: '' }), false)
})

test('appendReceipt binds the receipt digest; the proof verifies standalone against the head root', async () => {
  const service = makeService()
  await seedEntries(service, 5)
  const receipts = [makeReceipt(1), makeReceipt(2), makeReceipt(3)]
  for (const rc of receipts) {
    const res = await service.appendReceipt(rc, { actor: 'webhook-ingress' })
    assert.equal(res.status, 'ok', JSON.stringify(res.output))
    assert.equal(res.output.entry.kind, 'webhook')
    assert.equal(res.output.entry.receiptDigest, receiptDigest(rc))
    assert.equal(res.output.entry.siteId, rc.siteId)
  }
  await seedEntries(service, 4)
  const head = (await service.head()).output
  const proofRes = await service.proveReceipt(receipts[1])
  assert.equal(proofRes.status, 'ok')
  const proof = proofRes.output.proof
  assert.equal(proof.format, RECEIPT_PROOF_FORMAT)
  assert.equal(proof.treeSize, 12)
  assert.equal(proof.leafIndex, 6)
  assert.equal(proof.merkleRoot, head.merkleRoot)
  assert.deepEqual({ ...verifyReceiptProof(receipts[1], proof, { trustedRoot: head.merkleRoot }) }, { ok: true, reason: 'ok' })
  const byDigest = await service.proveReceipt(receiptDigest(receipts[1]))
  assert.equal(byDigest.output.proof.proofDigest, proof.proofDigest)
})

test('receipt proof fails for the wrong receipt, a forged entry, a bad path or an untrusted root', async () => {
  const service = makeService()
  const rc = makeReceipt(7)
  await seedEntries(service, 3)
  await service.appendReceipt(rc)
  await seedEntries(service, 3)
  const { proof } = (await service.proveReceipt(rc)).output
  assert.equal(verifyReceiptProof(makeReceipt(8), proof).reason, P.entryMismatch)
  assert.equal(verifyReceiptProof({ not: 'a receipt' }, proof).reason, P.receiptInvalid)
  const forged = JSON.parse(JSON.stringify(proof))
  forged.entry.payloadRedacted.data.status = 'reject'
  assert.equal(verifyReceiptProof(rc, forged).reason, P.entryMismatch)
  const badPath = JSON.parse(JSON.stringify(proof))
  badPath.auditPath[0] = flipHexBit(badPath.auditPath[0], 0)
  assert.equal(verifyReceiptProof(rc, badPath).reason, P.pathInvalid)
  assert.equal(verifyReceiptProof(rc, proof, { trustedRoot: 'f'.repeat(64) }).reason, P.rootMismatch)
  const unbound = JSON.parse(JSON.stringify(proof))
  unbound.entry.receiptDigest = 'a'.repeat(64)
  assert.equal(verifyReceiptProof(rc, unbound).reason, P.entryMismatch)
  assert.equal(verifyReceiptProof(rc, null).reason, P.entryMismatch)
})

test('proveReceipt for an unlogged receipt or junk input is rejected with a reason', async () => {
  const service = makeService()
  await seedEntries(service, 2)
  const missing = await service.proveReceipt(makeReceipt(42))
  assert.equal(missing.status, 'reject')
  assert.deepEqual(missing.output.reasons, [P.receiptNotLogged])
  const junk = await service.proveReceipt({ id: 'x' })
  assert.deepEqual(junk.output.reasons, [P.receiptInvalid])
  const notReceipt = await service.appendReceipt({ id: 'x' })
  assert.equal(notReceipt.status, 'reject')
  assert.deepEqual(notReceipt.output.reasons, ['receipt_invalid'])
})

test('a receipt accepted by verifyWebhook can be logged and proven', async () => {
  const rc = makeReceipt(5, { ts: '2026-11-29T04:10:00.000Z' })
  const raw = JSON.stringify(rc)
  const verified = verifyWebhook(raw, { 'x-nx-signature': rc.signature.hex }, { secret: TEST_HMAC_KEY, now: Date.parse('2026-11-29T04:11:00.000Z'), seenNonces: new Set() })
  assert.equal(verified.status, 'ok')
  const accepted = verified.output.receipt
  const service = makeService()
  const logged = await service.appendReceipt(accepted, { actor: 'webhook-ingress' })
  assert.equal(logged.status, 'ok')
  const { proof } = (await service.proveReceipt(accepted)).output
  assert.equal(verifyReceiptProof(accepted, proof).ok, true)
})

test('entry proofs for every seq verify; tampered entry or missing seq fail', async () => {
  const service = makeService()
  await seedEntries(service, 11)
  const head = (await service.head()).output
  for (let seq = 1; seq <= 11; seq++) {
    const r = await service.proveEntry(seq)
    assert.equal(r.status, 'ok')
    assert.equal(verifyEntryProof(r.output.proof, { trustedRoot: head.merkleRoot }).ok, true, `seq ${seq}`)
  }
  const { proof } = (await service.proveEntry(4)).output
  const bad = JSON.parse(JSON.stringify(proof))
  bad.entry.actor = 'mallory'
  assert.equal(verifyEntryProof(bad).reason, P.entryMismatch)
  assert.deepEqual((await service.proveEntry(99)).output.reasons, [P.indexOutOfRange])
  assert.equal(verifyEntryProof({ format: 'other' }).reason, P.pathInvalid)
  assert.equal(buildEntryProof([{ seq: 1, digest: 'nothex' }], 1).reason, P.pathInvalid)
  assert.equal(entriesRoot('nope'), merkleRoot([]))
  assert.equal(buildReceiptProof([], 'zz').reason, P.receiptInvalid)
})

test('proofs are deterministic for the same chain', async () => {
  const run = async () => {
    const service = makeService()
    await seedEntries(service, 4)
    await service.appendReceipt(makeReceipt(9))
    return (await service.proveReceipt(makeReceipt(9))).output.proof.proofDigest
  }
  assert.equal(await run(), await run())
})

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createAuditLog } from '../_common/audit-log.mjs'
import { failClosed, ok } from '../_common/integration-api.mjs'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { chain } from '../fixtures/audit.mjs'
import { FIXTURE_SECRET } from '../fixtures/constants.mjs'
import { REQUEST_IDS, deny, mock, okRead } from '../fixtures/envelope.mjs'
import { signedNetlify } from '../fixtures/receipt.mjs'
import { auditDigest, envelopeDigest, unsignedReceiptFields, verifyApiVersion, verifyAuditChain, verifyEnvelopeDigest, verifyReceiptSignature } from '../src/semantic.mjs'

const codes = (r) => r.errors.map((e) => e.code)

describe('envelope digest', () => {
  test('golden envelopes verify with the requestId they were produced with', () => {
    assert.equal(verifyEnvelopeDigest(okRead, { requestId: REQUEST_IDS.okRead }).ok, true)
    assert.equal(verifyEnvelopeDigest(deny, { requestId: REQUEST_IDS.deny }).ok, true)
    assert.equal(verifyEnvelopeDigest(mock, { requestId: REQUEST_IDS.mock }).ok, true)
  })
  test('a different requestId is a digest mismatch', () => {
    assert.deepEqual(codes(verifyEnvelopeDigest(okRead, { requestId: 'other' })), ['digest_mismatch'])
  })
  test('tampering with output, reason, action or seed breaks the digest', () => {
    const rid = REQUEST_IDS.okRead
    for (const patch of [{ output: { repo: 'x' } }, { reason: 'mock' }, { action: 'complete' }, { repro: { seed: 'other', apiVersion: 'nx-integration/v1' } }]) {
      assert.deepEqual(codes(verifyEnvelopeDigest({ ...okRead, ...patch }, { requestId: rid })), ['digest_mismatch'], JSON.stringify(patch))
    }
  })
  test('fields outside the digest (receipt, status) do not affect it', () => {
    assert.equal(verifyEnvelopeDigest({ ...okRead, receipt: signedNetlify }, { requestId: REQUEST_IDS.okRead }).ok, true)
  })
  test('matches the kernel for freshly built envelopes', () => {
    for (const env of [ok('read', { a: [1, 2] }, { seed: 'z', requestId: 'q' }), failClosed('timeout', { seed: 'z', requestId: 'q' })]) {
      assert.equal(envelopeDigest(env, 'q'), env.digest)
      assert.equal(verifyEnvelopeDigest(env, { requestId: 'q' }).ok, true)
    }
  })
  test('malformed envelopes do not throw', () => {
    assert.deepEqual(codes(verifyEnvelopeDigest(null)), ['type_mismatch'])
    assert.deepEqual(codes(verifyEnvelopeDigest({})), ['required_missing'])
    assert.deepEqual(codes(verifyEnvelopeDigest({ digest: 'short' })), ['digest_mismatch'])
  })
})

describe('audit chain', () => {
  test('golden chain verifies', () => {
    assert.equal(verifyAuditChain(chain).ok, true)
    assert.equal(auditDigest(chain[0]), chain[0].digest)
  })
  test('empty chain is valid', () => assert.equal(verifyAuditChain([]).ok, true))
  test('tampered payload is a digest mismatch at that index', () => {
    const t = [chain[0], { ...chain[1], payloadRedacted: { op: 'createRelease' } }]
    const r = verifyAuditChain(t)
    assert.deepEqual(codes(r), ['digest_mismatch'])
    assert.equal(r.errors[0].instancePath, '/1/digest')
  })
  test('reordered entries report seq gaps and link breaks', () => {
    const r = verifyAuditChain([chain[1], chain[0]])
    assert.ok(codes(r).includes('chain_seq_gap'))
    assert.ok(codes(r).includes('chain_prev_mismatch'))
  })
  test('dropped genesis is detected', () => {
    const r = verifyAuditChain([chain[1]])
    assert.deepEqual(codes(r), ['chain_seq_gap', 'chain_prev_mismatch'])
  })
  test('reports every break, unlike verifyChain()', () => {
    const log = createAuditLog()
    for (let i = 0; i < 5; i++) log.append({ ts: `2026-11-29T04:00:0${i}.000Z`, kind: 'mock', payload: { i } })
    const entries = log.list().map((e) => ({ ...e }))
    entries[1].payloadRedacted = { i: 99 }
    entries[3].payloadRedacted = { i: 98 }
    const r = verifyAuditChain(entries)
    assert.deepEqual(r.errors.map((e) => e.instancePath), ['/1/digest', '/3/digest'])
  })
  test('non-array and junk entries do not throw', () => {
    assert.deepEqual(codes(verifyAuditChain('x')), ['type_mismatch'])
    assert.ok(codes(verifyAuditChain([null, 5])).includes('type_mismatch'))
  })
})

describe('receipt signature', () => {
  test('golden receipt verifies with the fixture secret', () => {
    assert.equal(verifyReceiptSignature(signedNetlify, FIXTURE_SECRET).ok, true)
  })
  test('wrong secret, tampered payload or tampered nonce fail', () => {
    assert.deepEqual(codes(verifyReceiptSignature(signedNetlify, 'other-secret')), ['signature_mismatch'])
    assert.deepEqual(codes(verifyReceiptSignature({ ...signedNetlify, payloadRedacted: { state: 'error' } }, FIXTURE_SECRET)), ['signature_mismatch'])
    assert.deepEqual(codes(verifyReceiptSignature({ ...signedNetlify, nonce: 'nxn_00000000' }, FIXTURE_SECRET)), ['signature_mismatch'])
  })
  test('fields outside the HMAC (status, previewUrl) do not change the signature', () => {
    assert.equal(verifyReceiptSignature({ ...signedNetlify, status: 'reject' }, FIXTURE_SECRET).ok, true)
    assert.deepEqual(Object.keys(unsignedReceiptFields(signedNetlify)).sort(), ['id', 'nonce', 'payloadRedacted', 'source', 'ts', 'type'])
  })
  test('unsigned receipt and missing secret', () => {
    const unsigned = buildReceipt({ source: 'nx', type: 'nx.heartbeat', payload: {} })
    assert.deepEqual(codes(verifyReceiptSignature(unsigned, FIXTURE_SECRET)), ['signature_missing'])
    assert.deepEqual(codes(verifyReceiptSignature(signedNetlify, '')), ['signature_mismatch'])
    assert.deepEqual(codes(verifyReceiptSignature(signedNetlify)), ['signature_mismatch'])
  })
  test('results never contain the secret', () => {
    const r = verifyReceiptSignature(signedNetlify, 'other-secret')
    assert.ok(!JSON.stringify(r).includes('other-secret'))
  })
  test('fresh kernel receipts verify', () => {
    const rc = buildReceipt({ source: 'openai', type: 'openai.completion', action: 'complete', payload: { model: 'gpt-4o' }, secret: FIXTURE_SECRET })
    assert.equal(verifyReceiptSignature(rc, FIXTURE_SECRET).ok, true)
  })
})

describe('api version', () => {
  test('envelope repro and catalog apiVersion', () => {
    assert.equal(verifyApiVersion(okRead).ok, true)
    assert.equal(verifyApiVersion({ apiVersion: 'nx-integration/v1' }).ok, true)
    const r = verifyApiVersion({ repro: { apiVersion: 'kratt-engine/v1' } })
    assert.deepEqual(codes(r), ['version_mismatch'])
    assert.equal(r.errors[0].instancePath, '/repro/apiVersion')
    assert.equal(verifyApiVersion({ apiVersion: 'v2' }).errors[0].instancePath, '/apiVersion')
    assert.deepEqual(codes(verifyApiVersion({})), ['required_missing'])
    assert.deepEqual(codes(verifyApiVersion(null)), ['required_missing'])
  })
})

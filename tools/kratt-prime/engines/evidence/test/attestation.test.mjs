import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { SIGNED_EPHEMERAL, UNSIGNED, createAttestation, isEphemeralTestKey, verifyAttestation } from '../attestation.mjs'

const subject = { bundleDigest: 'a'.repeat(64), rootDigest: 'b'.repeat(64), seed: 'seed-a' }
// Ephemeral key generated in-process for this test run only. Never persisted, never committed.
const ephemeral = () => ({ ephemeral: true, ...generateKeyPairSync('ed25519') })

test('no key => explicit UNSIGNED record that never verifies', () => {
  for (const key of [undefined, null]) {
    const a = createAttestation(subject, key)
    assert.equal(a.ok, true)
    assert.equal(a.record.status, UNSIGNED)
    assert.equal(a.record.signature, null)
    assert.equal(a.record.algorithm, null)
    const v = verifyAttestation(a.record, subject, ephemeral().publicKey)
    assert.deepEqual(v, { ok: false, status: UNSIGNED, reason: 'unsigned_record' })
  }
})

test('injected ephemeral key signs deterministically and verifies', () => {
  const key = ephemeral()
  const a = createAttestation(subject, key)
  assert.equal(a.ok, true)
  assert.equal(a.record.status, SIGNED_EPHEMERAL)
  assert.equal(a.record.algorithm, 'ed25519')
  assert.deepEqual(createAttestation(subject, key), a)
  assert.deepEqual(verifyAttestation(a.record, subject, key.publicKey), { ok: true, status: SIGNED_EPHEMERAL, reason: 'verified' })
})

test('signed record fails on tampered subject, signature, wrong key or forged status', () => {
  const key = ephemeral()
  const { record } = createAttestation(subject, key)
  assert.equal(verifyAttestation(record, { ...subject, rootDigest: 'c'.repeat(64) }, key.publicKey).reason, 'payload_mismatch')
  assert.equal(verifyAttestation(record, { ...subject, seed: 'seed-b' }, key.publicKey).ok, false)
  assert.equal(verifyAttestation(record, subject, ephemeral().publicKey).reason, 'key_mismatch')
  const sig = Buffer.from(record.signature, 'base64')
  sig[0] ^= 1
  assert.equal(verifyAttestation({ ...record, signature: sig.toString('base64') }, subject, key.publicKey).reason, 'bad_signature')
  assert.equal(verifyAttestation({ ...record, status: 'SIGNED_PRODUCTION' }, subject, key.publicKey).reason, 'unknown_status')
  assert.equal(verifyAttestation(record, subject, undefined).reason, 'no_public_key')
})

test('non-ephemeral, mismatched or wrong-type keys are refused, never silently unsigned', () => {
  const a = generateKeyPairSync('ed25519')
  const b = generateKeyPairSync('ed25519')
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const bad = [
    { ...a },
    { ephemeral: 'yes', ...a },
    { ephemeral: true, privateKey: a.privateKey, publicKey: b.publicKey },
    { ephemeral: true, ...ec },
    { ephemeral: true, privateKey: 'pem', publicKey: 'pem' },
    'key',
    {},
  ]
  for (const key of bad) {
    assert.equal(isEphemeralTestKey(key), false)
    assert.deepEqual(createAttestation(subject, key), { ok: false, reason: 'attestation_key_invalid' })
  }
})

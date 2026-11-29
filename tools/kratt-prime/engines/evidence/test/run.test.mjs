import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { run } from '../index.mjs'
import { provenanceDigest } from '../api.mjs'
import { verifyAttestation } from '../attestation.mjs'
import { ACTOR, clone, rawEvidence, request } from './fixtures.mjs'

const seal = () => ({ mode: 'seal', ...rawEvidence() })
const ephemeral = () => ({ ephemeral: true, ...generateKeyPairSync('ed25519') })

const assertShape = (r) => {
  assert.equal(r.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
  assert.equal(Object.isFrozen(r), true)
  assert.equal(Object.isFrozen(r.evidence), true)
  for (const key of ['evidence', 'uncertainty', 'citations', 'provenanceDigest', 'computeUnitsUsed', 'repro', 'independentCriticism']) {
    assert.ok(key in r, key)
  }
  assert.equal(r.repro.apiVersion, 'kratt-engine/v1')
  assert.match(r.provenanceDigest, /^[0-9a-f]{64}$/)
}

test('seal: complete evidence => ok with evidence, uncertainty, citations, provenance, repro', () => {
  const req = request(seal())
  const r = run(req)
  assertShape(r)
  assert.equal(r.status, 'ok', r.reason)
  assert.equal(r.output.judgement, 'EVIDENCE_ACCEPTED')
  assert.equal(r.output.canActivate, false)
  assert.equal(r.output.attestation.status, 'UNSIGNED')
  assert.deepEqual(r.evidence.digests, [r.output.bundleDigest, r.output.rootDigest])
  assert.deepEqual(r.evidence.artifacts, [{ name: 'evidence-bundle', sha256: r.output.bundleDigest }])
  assert.equal(r.uncertainty.kind, 'interval')
  assert.deepEqual(r.uncertainty.bounds, { lo: 99.92, hi: 100.02, unit: 'C' })
  assert.deepEqual(r.citations.map((c) => c.id), ['c1', 'c2'])
  assert.equal(r.citations[0].quoted, 'near 99.974 C')
  assert.equal(r.repro.seed, 'seed-a')
  assert.deepEqual(r.independentCriticism, ['kratt-11: pressure reading not independently logged'])
  assert.ok(r.computeUnitsUsed > 0 && r.computeUnitsUsed <= req.budget.computeUnits)
  const expected = provenanceDigest({ requestId: req.requestId, engine: 'evidence', seed: 'seed-a', input: req.input, output: clone(r.output) })
  assert.equal(r.provenanceDigest, expected)
})

test('same seed + input => byte-identical; different seed => different digest', () => {
  const a = JSON.stringify(run(request(seal())))
  const b = JSON.stringify(run(request(seal())))
  assert.equal(a, b)
  const c = run(request(seal(), { budget: { computeUnits: 1000, deadlineMs: 1000, seed: 'seed-b' } }))
  assert.notEqual(JSON.parse(a).provenanceDigest, c.provenanceDigest)
})

test('verify mode accepts a sealed bundle and fails closed on tamper', () => {
  const sealed = clone(run(request(seal())).output.bundle)
  const ok = run(request({ mode: 'verify', bundle: sealed }))
  assert.equal(ok.status, 'ok', ok.reason)
  assert.equal(ok.output.bundle, undefined)

  const tampered = [
    (b) => { b.items[0].content.value = 100.5 },
    (b) => { b.citations.reverse() },
    (b) => { b.receipts.splice(1, 1) },
    (b) => { b.items[0].kind = 'hearsay' },
    (b) => { delete b.items[1].provenance },
  ]
  for (const mutate of tampered) {
    const b = clone(sealed)
    mutate(b)
    const r = run(request({ mode: 'verify', bundle: b }))
    assertShape(r)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.output, null)
    assert.deepEqual(r.citations, [])
    assert.equal(r.reason, 'bundle_verification_failed')
  }
})

test('incomplete scientific matrix => reject, never ok', () => {
  const input = seal()
  input.scientific.independentCriticism = [{ by: ACTOR, finding: 'self review' }]
  const r = run(request(input))
  assertShape(r)
  assert.equal(r.status, 'reject')
  assert.equal(r.reason, 'scientific_matrix_incomplete')
  assert.equal(r.output.judgement, 'EVIDENCE_INCOMPLETE')
  assert.ok(r.uncertainty.notes.includes('independent_criticism:self_criticism_only'))
  const noCites = seal()
  noCites.citations = []
  assert.equal(run(request(noCites)).status, 'reject')
})

test('budget overflow => reject with partial units, never silent exceed', () => {
  for (const budget of [{ computeUnits: 4, deadlineMs: 1000 }, { computeUnits: 1000, deadlineMs: 4 }, { computeUnits: 0.5, deadlineMs: 1000 }]) {
    const r = run(request(seal(), { budget: { ...budget, seed: 'seed-a' } }))
    assertShape(r)
    assert.equal(r.status, 'reject')
    assert.equal(r.reason, 'budget_exceeded')
    assert.ok(r.computeUnitsUsed <= budget.computeUnits)
    assert.deepEqual(r.citations, [])
    assert.equal(r.output, null)
  }
})

test('malformed, hostile and wrong-engine requests => fail_closed without throwing', () => {
  const cyclic = request(seal())
  cyclic.input.items[0].content.loop = cyclic
  const accessor = request(seal())
  Object.defineProperty(accessor, 'engine', { get() { throw new Error('boom') }, enumerable: true })
  const proxy = new Proxy({}, { getPrototypeOf() { throw new Error('trap') } })
  const bad = [
    undefined, null, 42, 'run', [], {}, cyclic, accessor, proxy,
    request(seal(), { engine: 'scientific' }),
    request(seal(), { requestId: '' }),
    request(seal(), { budget: { computeUnits: 10, deadlineMs: 10 } }),
    request(seal(), { budget: { computeUnits: -1, deadlineMs: 10, seed: 's' } }),
    request(seal(), { activate: true }),
    request({ mode: 'deploy' }),
    request({ ...seal(), enabled: true }),
    request(seal(), { humanApproved: 'yes' }),
    request({ mode: 'verify', bundle: { schema: 'kratt-evidence-bundle/v1' } }, { humanApproved: true }),
  ]
  for (const value of bad) {
    let r
    assert.doesNotThrow(() => { r = run(value) })
    assertShape(r)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.output, null)
  }
})

test('humanApproved cannot bypass the matrix or turn the engine operational', () => {
  const input = seal()
  delete input.scientific.reproducibility
  const r = run(request(input, { humanApproved: true }))
  assert.equal(r.status, 'reject')
  assert.equal(r.operational, false)
})

test('attestation: unsigned by default, signed only with injected ephemeral key', () => {
  const unsigned = run(request(seal()))
  assert.equal(unsigned.output.attestation.status, 'UNSIGNED')
  assert.equal(run(request(seal()), {}).output.attestation.status, 'UNSIGNED')

  const key = ephemeral()
  const signed = run(request(seal()), { attestationKey: key })
  assert.equal(signed.status, 'ok')
  assert.equal(signed.output.attestation.status, 'SIGNED_EPHEMERAL_TEST')
  assert.equal(JSON.stringify(run(request(seal()), { attestationKey: key })), JSON.stringify(signed))
  const subject = { bundleDigest: signed.output.bundleDigest, rootDigest: signed.output.rootDigest, seed: 'seed-a' }
  assert.equal(verifyAttestation(signed.output.attestation, subject, key.publicKey).ok, true)
  assert.equal(verifyAttestation(unsigned.output.attestation, subject, key.publicKey).ok, false)

  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  for (const context of [{ attestationKey: { privateKey, publicKey } }, { attestationKey: 'secret' }, { other: 1 }, 'ctx']) {
    const r = run(request(seal()), context)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.output, null)
  }
})

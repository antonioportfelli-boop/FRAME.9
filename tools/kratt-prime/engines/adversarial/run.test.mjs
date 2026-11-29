import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, ENGINE_API_VERSION, run } from './index.mjs'
import { cleanClaimsOnlyInput, cleanEngineOnlyInput, cleanInput, makeRequest } from './fixtures.mjs'

function requiredFields(result) {
  assert.equal(result.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(result.status))
  assert.ok(result.evidence && Array.isArray(result.evidence.statements))
  assert.ok(result.evidence && Array.isArray(result.evidence.digests))
  assert.ok(result.evidence && Array.isArray(result.evidence.artifacts))
  assert.ok(result.uncertainty && typeof result.uncertainty.kind === 'string')
  assert.ok(Array.isArray(result.uncertainty.notes))
  assert.ok(Array.isArray(result.citations))
  assert.equal(typeof result.provenanceDigest, 'string')
  assert.equal(typeof result.computeUnitsUsed, 'number')
  assert.ok(result.repro)
  assert.equal(result.repro.apiVersion, ENGINE_API_VERSION)
  assert.equal(typeof result.repro.seed, 'string')
  assert.ok(Array.isArray(result.independentCriticism))
  if (result.status === 'ok') {
    assert.ok(result.citations.length > 0)
    assert.ok(result.computeUnitsUsed <= 1000)
    assert.equal(result.repro.seed, 'seed-1')
  } else {
    assert.equal(result.citations.length, 0)
  }
}

test('run never throws on missing, malformed, hostile, or wrong-engine input', () => {
  const hostiles = [
    undefined,
    null,
    false,
    '',
    1,
    [],
    {},
    { requestId: 'r' },
    { requestId: 'r', engine: 'reasoning', input: { claims: [] }, budget: { computeUnits: 1, deadlineMs: 1, seed: 's' } },
    { requestId: 'r', engine: 'adversarial', input: { claims: [] }, budget: { computeUnits: 0, deadlineMs: 1, seed: 's' } },
    { requestId: '', engine: 'adversarial', input: cleanClaimsOnlyInput(), budget: { computeUnits: 1, deadlineMs: 1, seed: 's' } },
    { requestId: 'r', engine: 'nope', input: cleanClaimsOnlyInput(), budget: { computeUnits: 1, deadlineMs: 1, seed: 's' } },
    { requestId: 'r', engine: 'adversarial', input: cleanClaimsOnlyInput(), budget: { computeUnits: Infinity, deadlineMs: 1, seed: 's' } },
    { requestId: 'r', engine: 'adversarial', input: cleanClaimsOnlyInput(), budget: { computeUnits: 1, deadlineMs: 1, seed: 12 } },
    { requestId: 'r', engine: 'adversarial', input: { claims: 'nope' }, budget: { computeUnits: 1, deadlineMs: 1, seed: 's' } },
  ]
  const circular = { requestId: 'r', engine: 'adversarial', budget: { computeUnits: 1, deadlineMs: 1, seed: 's' } }
  circular.input = { claims: [circular] }
  hostiles.push(circular)

  const proto = JSON.parse('{"requestId":"r","engine":"adversarial","budget":{"computeUnits":1,"deadlineMs":1,"seed":"s"},"input":{"__proto__":{"polluted":true},"claims":[{"id":"x","statement":"s"}]}}')
  hostiles.push(proto)

  for (const value of hostiles) {
    let result
    assert.doesNotThrow(() => {
      result = run(value)
    })
    assert.equal(result.operational, false)
    assert.equal(result.status, 'fail_closed')
    assert.equal(result.output, null)
    assert.deepEqual(result.citations, [])
    assert.deepEqual(result.independentCriticism, ['not_run'])
    requiredFields(result)
  }
})

test('wrong engine names fail closed, including other KRATT engines', () => {
  for (const engine of ['reasoning', 'scientific', 'mathematical', 'simulation', 'optimization', 'evidence', 'unknown']) {
    const result = run(makeRequest({ engine }))
    assert.equal(result.status, 'fail_closed')
    assert.equal(result.reason, 'wrong_engine')
    assert.equal(result.operational, false)
  }
})

test('same seed and input yield byte-identical JSON', () => {
  const request = makeRequest()
  const a = run(request)
  const b = run(request)
  assert.equal(a.status, 'ok')
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.equal(canonicalize(a), canonicalize(b))
  requiredFields(a)
})

test('changing the seed changes provenance and repro but not findings', () => {
  const input = cleanInput()
  const a = run(makeRequest({ input, budget: { computeUnits: 1000, deadlineMs: 1000, seed: 'alpha' } }))
  const b = run(makeRequest({ input, budget: { computeUnits: 1000, deadlineMs: 1000, seed: 'beta' } }))
  assert.equal(a.status, 'ok')
  assert.equal(b.status, 'ok')
  assert.notEqual(a.provenanceDigest, b.provenanceDigest)
  assert.equal(a.repro.seed, 'alpha')
  assert.equal(b.repro.seed, 'beta')
  assert.deepEqual(a.output.summary.codes, b.output.summary.codes)
  assert.notEqual(JSON.stringify(a), JSON.stringify(b))
})

test('clean claims and engine output pass with a red-team report and no findings', () => {
  const result = run(makeRequest())
  assert.equal(result.status, 'ok')
  assert.equal(result.operational, false)
  assert.equal(result.output.summary.clean, true)
  assert.equal(result.output.findings.length, 0)
  assert.deepEqual(result.independentCriticism, [])
  assert.equal(result.output.redTeamReport.title, 'KRATT_PRIME adversarial red-team report')
  assert.ok(result.output.redTeamReport.scope.includes('in-memory'))
  assert.ok(result.evidence.artifacts.some((item) => item.name === 'red-team-report' && /^[0-9a-f]{64}$/.test(item.sha256)))
  assert.equal(result.uncertainty.kind, 'qualitative')
  assert.ok(result.uncertainty.notes.length > 0)
  assert.ok(result.citations.length > 0)
  assert.match(result.provenanceDigest, /^[0-9a-f]{64}$/)
  requiredFields(result)
})

test('claims-only and engine-only clean controls also stay clean', () => {
  for (const input of [cleanClaimsOnlyInput(), cleanEngineOnlyInput()]) {
    const result = run(makeRequest({ input }))
    assert.equal(result.status, 'ok')
    assert.equal(result.output.summary.clean, true)
    assert.deepEqual(result.independentCriticism, [])
  }
})

test('humanApproved does not activate or bypass and leaves a clean subject clean', () => {
  const result = run(makeRequest({ humanApproved: true, actorId: 'reviewer-z' }))
  assert.equal(result.status, 'ok')
  assert.equal(result.operational, false)
  assert.equal(result.output.summary.clean, true)
})

test('budget overflow rejects without silent exceed', () => {
  const input = cleanInput()
  const tight = run(makeRequest({ input, budget: { computeUnits: 2, deadlineMs: 1000, seed: 'seed-1' } }))
  assert.ok(tight.status === 'reject' || tight.status === 'fail_closed')
  assert.equal(tight.operational, false)
  assert.ok(tight.computeUnitsUsed <= 2)
  assert.deepEqual(tight.citations, [])
  requiredFields(tight)

  const tightTime = run(makeRequest({ input, budget: { computeUnits: 1000, deadlineMs: 2, seed: 'seed-1' } }))
  assert.ok(tightTime.status === 'reject' || tightTime.status === 'fail_closed')
  assert.ok(tightTime.computeUnitsUsed <= 1000)
  assert.deepEqual(tightTime.citations, [])

  const ample = run(makeRequest({ input, budget: { computeUnits: 1000, deadlineMs: 1000, seed: 'seed-1' } }))
  assert.equal(ample.status, 'ok')
  assert.ok(ample.computeUnitsUsed <= 1000)
})

test('result objects are frozen', () => {
  const result = run(makeRequest())
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.output), true)
  assert.throws(() => {
    result.status = 'ok-hacked'
  })
})

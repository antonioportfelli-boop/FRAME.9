import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, createPack, run, verifyPack } from './index.mjs'
import { validRequest, FIXTURE_CITATIONS } from './fixtures.mjs'

const AMPLE = { computeUnits: 10_000, deadlineMs: 10_000, seed: 'seed-scientific-001' }

test('same seed and canonical input yield byte-identical results', () => {
  const a = run(validRequest())
  const b = run(validRequest())
  assert.equal(a.status, 'ok')
  assert.equal(canonicalize(a), canonicalize(b))
  const reshuffled = validRequest()
  const third = run(JSON.parse(JSON.stringify(reshuffled)))
  assert.equal(canonicalize(a), canonicalize(third))
})

test('actorId and humanApproved do not change the result or bypass policy', () => {
  const base = run(validRequest())
  const withActor = run(validRequest({ actorId: 'kratt-01', humanApproved: true }))
  assert.equal(canonicalize(base), canonicalize(withActor))
  assert.equal(base.operational, false)
  assert.equal(withActor.operational, false)
})

test('different seeds produce different provenance digests and repro.seed', () => {
  const a = run(validRequest({ budget: { ...AMPLE, seed: 'alpha' } }))
  const b = run(validRequest({ budget: { ...AMPLE, seed: 'beta' } }))
  assert.equal(a.status, 'ok')
  assert.equal(b.status, 'ok')
  assert.notEqual(a.provenanceDigest, b.provenanceDigest)
  assert.equal(a.repro.seed, 'alpha')
  assert.equal(b.repro.seed, 'beta')
  assert.notEqual(a.output.pack.outputDigest, b.output.pack.outputDigest)
})

test('malformed requests fail_closed and never throw', () => {
  const malformed = [
    undefined,
    null,
    false,
    '',
    1,
    [],
    {},
    { requestId: '', engine: 'scientific', input: {}, budget: AMPLE },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: 0, deadlineMs: 10, seed: 's' } },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: -1, deadlineMs: 10, seed: 's' } },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: NaN, deadlineMs: 10, seed: 's' } },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: 10, deadlineMs: 0, seed: 's' } },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: 10, deadlineMs: 10 } },
    { requestId: 'r1', engine: 'scientific', input: 'nope', budget: AMPLE },
    { requestId: 'r1', engine: 'scientific', input: null, budget: AMPLE },
    { requestId: 'r1', engine: 'scientific', budget: AMPLE },
    { requestId: 'r1', engine: 'scientific', input: {}, budget: { computeUnits: '10', deadlineMs: 10, seed: 's' } },
  ]
  for (const request of malformed) {
    let result
    assert.doesNotThrow(() => {
      result = run(request)
    })
    assert.equal(result.status, 'fail_closed')
    assert.equal(result.operational, false)
    assert.equal(result.output, null)
    assert.equal(Array.isArray(result.citations) && result.citations.length === 0, true)
    assert.equal(result.repro.apiVersion, 'kratt-engine/v1')
  }
})

test('hostile requests fail_closed and never throw', () => {
  const cycle = { requestId: 'r1', engine: 'scientific', budget: AMPLE, input: {} }
  cycle.input.self = cycle.input

  const proto = JSON.parse('{"requestId":"r1","engine":"scientific","budget":{"computeUnits":10,"deadlineMs":10,"seed":"s"},"input":{"__proto__":{"polluted":true}}}')
  const ctor = {
    requestId: 'r1',
    engine: 'scientific',
    budget: AMPLE,
    input: { constructor: { name: 'x' } },
  }
  const fnField = {
    requestId: 'r1',
    engine: 'scientific',
    budget: AMPLE,
    input: { claims: () => {} },
  }
  const deep = { requestId: 'r1', engine: 'scientific', budget: AMPLE, input: {} }
  let cursor = deep.input
  for (let i = 0; i < 40; i += 1) {
    cursor.child = {}
    cursor = cursor.child
  }

  for (const request of [cycle, proto, ctor, fnField, deep]) {
    let result
    assert.doesNotThrow(() => {
      result = run(request)
    })
    assert.equal(result.status, 'fail_closed')
    assert.equal(result.operational, false)
    assert.equal(result.output, null)
  }
})

test('wrong-engine requests fail_closed and never throw', () => {
  for (const engine of ['reasoning', 'mathematical', 'SCIENCE', 'scientific ', '', null, 'evidence']) {
    let result
    assert.doesNotThrow(() => {
      result = run(validRequest({ engine }))
    })
    assert.equal(result.status, 'fail_closed', `engine=${String(engine)} reason=${result && result.reason}`)
    assert.equal(result.reason, 'wrong_engine')
    assert.equal(result.operational, false)
  }
})

test('budget overflow rejects or fail_closes and never silently exceeds the cap', () => {
  const tight = run(validRequest({ budget: { computeUnits: 1, deadlineMs: 10_000, seed: 'tight' } }))
  assert.ok(tight.status === 'reject' || tight.status === 'fail_closed')
  assert.notEqual(tight.status, 'ok')
  assert.ok(tight.computeUnitsUsed <= 1)
  const deadline = run(validRequest({ budget: { computeUnits: 10_000, deadlineMs: 1, seed: 'deadline' } }))
  assert.ok(deadline.status === 'reject' || deadline.status === 'fail_closed')
  assert.notEqual(deadline.status, 'ok')
  const ok = run(validRequest())
  assert.equal(ok.status, 'ok')
  assert.ok(ok.computeUnitsUsed > 0)
  assert.ok(ok.computeUnitsUsed <= 10_000)
})

test('ok result includes evidence, uncertainty, citations, provenanceDigest, and repro.seed', () => {
  const result = run(validRequest())
  assert.equal(result.status, 'ok')
  assert.equal(result.operational, false)
  assert.equal(result.evidence.kind, 'scientific')
  assert.ok(result.evidence.statements.length >= 1)
  assert.ok(result.evidence.digests.length >= 1)
  assert.ok(Array.isArray(result.evidence.artifacts))
  assert.equal(result.uncertainty.kind, 'interval')
  assert.ok(Array.isArray(result.citations) && result.citations.length === FIXTURE_CITATIONS.length)
  assert.equal(typeof result.provenanceDigest, 'string')
  assert.match(result.provenanceDigest, /^[0-9a-f]{64}$/)
  assert.equal(result.repro.seed, 'seed-scientific-001')
  assert.equal(result.repro.apiVersion, 'kratt-engine/v1')
  assert.deepEqual(result.independentCriticism, ['not_run'])
  assert.equal(result.output.provenance.dag, 'source->transform->claim')
})

test('a claim without citations cannot reach ok', () => {
  const noIds = validRequest({
    input: {
      claims: [
        {
          id: 'claim-water-bp',
          statement: 'Water boils at approximately 100 °C at 1 atm.',
          citationIds: [],
          provenanceId: 'cl-water',
        },
      ],
    },
  })
  const missing = validRequest({
    input: {
      claims: [
        {
          id: 'claim-water-bp',
          statement: 'Water boils at approximately 100 °C at 1 atm.',
          provenanceId: 'cl-water',
        },
      ],
    },
  })
  const unknown = validRequest({
    input: {
      claims: [
        {
          id: 'claim-water-bp',
          statement: 'Water boils at approximately 100 °C at 1 atm.',
          citationIds: ['cite-missing'],
          provenanceId: 'cl-water',
        },
      ],
    },
  })
  for (const request of [noIds, missing, unknown]) {
    const result = run(request)
    assert.notEqual(result.status, 'ok')
    assert.equal(result.status, 'reject')
    assert.equal(result.output, null)
  }
})

test('incomplete citations are rejected', () => {
  const incomplete = [
    { id: '', source: 's', locator: 'l' },
    { id: 'c', source: '', locator: 'l' },
    { id: 'c', source: 's', locator: '' },
    { id: 'c', source: 's' },
    { source: 's', locator: 'l' },
    { id: 'c', source: 's', locator: 'l', quoted: 12 },
  ]
  for (const cite of incomplete) {
    const result = run(validRequest({ input: { citations: [cite] } }))
    assert.equal(result.status, 'reject')
    assert.notEqual(result.status, 'ok')
  }
})

test('broken provenance is rejected and cannot reach ok', () => {
  const cycleNodes = [
    { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
    { id: 'tx-extract-water', kind: 'transform', methodId: 'extract-statement', parents: ['src-water', 'cl-water'] },
    { id: 'cl-water', kind: 'claim', claimId: 'claim-water-bp', parents: ['tx-extract-water'] },
  ]
  const directFromSource = [
    { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
    { id: 'cl-water', kind: 'claim', claimId: 'claim-water-bp', parents: ['src-water'] },
  ]
  const dangling = [
    { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
    { id: 'tx-extract-water', kind: 'transform', methodId: 'extract-statement', parents: ['missing'] },
    { id: 'cl-water', kind: 'claim', claimId: 'claim-water-bp', parents: ['tx-extract-water'] },
  ]
  const mismatch = [
    { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
    { id: 'tx-extract-water', kind: 'transform', methodId: 'extract-statement', parents: ['src-water'] },
    { id: 'cl-water', kind: 'claim', claimId: 'other-claim', parents: ['tx-extract-water'] },
  ]
  const cases = [cycleNodes, directFromSource, dangling, mismatch, undefined, []]
  const singleClaim = {
    claims: [
      {
        id: 'claim-water-bp',
        statement: 'Water boils at approximately 100 °C at 1 atm.',
        citationIds: ['cite-nist-water'],
        provenanceId: 'cl-water',
      },
    ],
  }
  for (const nodes of cases) {
    const result = run(validRequest({ input: { ...singleClaim, provenance: nodes ? { nodes } : {} } }))
    assert.equal(result.status, 'reject', `expected reject for ${JSON.stringify(nodes)?.slice(0, 80)}`)
    assert.equal(result.output, null)
  }
})

test('uncertainty bounds are carried into the result for interval, categorical, and qualitative', () => {
  const interval = run(validRequest())
  assert.equal(interval.status, 'ok')
  assert.deepEqual(interval.uncertainty.bounds, { lo: 99.9, hi: 100.1, unit: 'C' })
  assert.deepEqual(interval.output.uncertainty.bounds, interval.uncertainty.bounds)

  const categorical = run(
    validRequest({
      input: {
        uncertainty: {
          kind: 'categorical',
          notes: ['class'],
          categories: ['exact', 'recommended'],
          bounds: { lo: 0.2, hi: 0.8, unit: 'confidence' },
        },
      },
    }),
  )
  assert.equal(categorical.status, 'ok')
  assert.equal(categorical.uncertainty.kind, 'categorical')
  assert.deepEqual(categorical.uncertainty.bounds, { lo: 0.2, hi: 0.8, unit: 'confidence' })
  assert.deepEqual(categorical.uncertainty.categories, ['exact', 'recommended'])

  const qualitative = run(
    validRequest({
      input: {
        uncertainty: { kind: 'qualitative', notes: ['handbook-grade fixture'] },
      },
    }),
  )
  assert.equal(qualitative.status, 'ok')
  assert.equal(qualitative.uncertainty.kind, 'qualitative')
  assert.deepEqual(qualitative.uncertainty.notes, ['handbook-grade fixture'])
  assert.equal(qualitative.uncertainty.bounds, undefined)
})

test('untampered reproducibility pack verifies by replaying a registered pure method', () => {
  const result = run(validRequest())
  assert.equal(result.status, 'ok')
  const verified = verifyPack(result.output.pack, validRequest().input)
  assert.equal(verified.ok, true)
  const created = createPack({
    seed: 'seed-scientific-001',
    input: validRequest().input,
    methodId: 'scientific-output-digest',
  })
  assert.equal(created.ok, true)
  assert.equal(created.pack.outputDigest, result.output.pack.outputDigest)
})

test('tampered reproducibility pack fails verify', () => {
  const result = run(validRequest())
  const pack = { ...result.output.pack }
  const input = validRequest().input
  assert.equal(verifyPack(pack, input).ok, true)

  const flip = (hex) => `${hex.slice(0, 63)}${hex[63] === 'a' ? 'b' : 'a'}`
  const tampers = [
    { ...pack, outputDigest: flip(pack.outputDigest) },
    { ...pack, inputDigest: flip(pack.inputDigest) },
    { ...pack, seed: 'tampered-seed' },
    { ...pack, methodId: 'interval-width' },
    { ...pack, methodId: 'not-a-method' },
    { ...pack, outputDigest: 'nope' },
    null,
    'pack',
  ]
  for (const bad of tampers) {
    const verified = verifyPack(bad, input)
    assert.equal(verified.ok, false)
  }
})

test('reject results document empty-or-partial citations and still carry repro.seed', () => {
  const result = run(
    validRequest({
      input: {
        claims: [
          {
            id: 'claim-water-bp',
            statement: 'unsourced',
            citationIds: [],
            provenanceId: 'cl-water',
          },
        ],
      },
    }),
  )
  assert.equal(result.status, 'reject')
  assert.ok(Array.isArray(result.citations))
  assert.equal(result.repro.seed, 'seed-scientific-001')
  assert.equal(typeof result.provenanceDigest, 'string')
  assert.ok(result.evidence)
  assert.ok(result.uncertainty)
})

test('unknown methodId is rejected; interval-width pack still verifies', () => {
  const unknown = run(validRequest({ input: { methodId: 'does-not-exist' } }))
  assert.equal(unknown.status, 'reject')
  const result = run(validRequest({ input: { methodId: 'interval-width' } }))
  assert.equal(result.status, 'ok')
  assert.equal(result.output.methodOutput.unit, 'C')
  assert.ok(Math.abs(result.output.methodOutput.width - 0.2) < 1e-10)
  assert.equal(verifyPack(result.output.pack, validRequest({ input: { methodId: 'interval-width' } }).input).ok, true)
})

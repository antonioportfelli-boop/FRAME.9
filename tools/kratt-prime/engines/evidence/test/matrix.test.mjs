import test from 'node:test'
import assert from 'node:assert/strict'
import { SCIENTIFIC_FIELDS, assessScientific } from '../matrix.mjs'
import { buildBundle } from '../bundle.mjs'
import { ACTOR, clone, rawEvidence } from './fixtures.mjs'

const bundle = (mutate = () => {}) => {
  const raw = rawEvidence()
  mutate(raw)
  return clone(buildBundle(raw).bundle)
}

test('matrix fields mirror contract scientific_output', () => {
  assert.deepEqual(SCIENTIFIC_FIELDS, ['citations', 'provenance', 'uncertainty', 'reproducibility', 'independent_criticism'])
})

test('complete fixture passes every field', () => {
  const m = assessScientific(bundle(), { actorId: ACTOR })
  assert.equal(m.complete, true, m.missing.join())
  assert.deepEqual(m.missing, [])
})

test('each missing field makes the matrix incomplete', () => {
  const cases = {
    citations: (r) => { r.citations = [] },
    uncertainty: (r) => { delete r.scientific.uncertainty },
    reproducibility: (r) => { r.scientific.reproducibility = { method: 'x', seed: 's', steps: [] } },
    independent_criticism: (r) => { delete r.scientific.independentCriticism },
  }
  for (const [field, mutate] of Object.entries(cases)) {
    const m = assessScientific(bundle(mutate), { actorId: ACTOR })
    assert.equal(m.complete, false, field)
    assert.ok(m.missing.some((x) => x.startsWith(`${field}:`)), `${field}: ${m.missing}`)
  }
  const noProv = bundle()
  delete noProv.items[0].provenance
  assert.ok(assessScientific(noProv).missing.includes('provenance:item_without_provenance'))
})

test('uncertainty must be quantified; none or bad intervals are rejected', () => {
  const none = bundle((r) => { r.scientific.uncertainty = { kind: 'none', notes: ['n/a'] } })
  assert.ok(assessScientific(none).missing.includes('uncertainty:uncertainty_not_quantified'))
  const inverted = bundle((r) => { r.scientific.uncertainty.bounds = { lo: 2, hi: 1, unit: 'C' } })
  assert.ok(assessScientific(inverted).missing.includes('uncertainty:bad_interval_bounds'))
})

test('criticism by the actor or an evidence collector is not independent', () => {
  const self = bundle((r) => { r.scientific.independentCriticism = [{ by: ACTOR, finding: 'looks fine' }] })
  assert.ok(assessScientific(self, { actorId: ACTOR }).missing.includes('independent_criticism:self_criticism_only'))
  const collector = bundle((r) => { r.scientific.independentCriticism = [{ by: 'kratt-03', finding: 'mine is right' }] })
  assert.ok(assessScientific(collector).missing.includes('independent_criticism:self_criticism_only'))
})

test('garbage never throws and reports all fields missing', () => {
  for (const value of [undefined, null, 'x', [], {}, { scientific: 5 }]) {
    const m = assessScientific(value)
    assert.equal(m.complete, false)
    assert.equal(m.missing.length, SCIENTIFIC_FIELDS.length)
  }
})

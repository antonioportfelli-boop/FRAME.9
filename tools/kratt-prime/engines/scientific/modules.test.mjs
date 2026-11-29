import test from 'node:test'
import assert from 'node:assert/strict'
import { createBudget } from './budget.mjs'
import { checkCitation, checkCitationList } from './citations.mjs'
import { normalizeUncertainty } from './uncertainty.mjs'
import { validateProvenance } from './provenance.mjs'
import { createPack, listMethods, verifyPack } from './repro.mjs'
import { baseClaims, baseProvenance, FIXTURE_CITATIONS, validRequest } from './fixtures.mjs'
import { checkCitationList as citeList } from './citations.mjs'

test('budget charge never exceeds the tighter of computeUnits and deadlineMs', () => {
  const budget = createBudget({ computeUnits: 5, deadlineMs: 8, seed: 's' })
  assert.equal(budget.charge(4), true)
  assert.equal(budget.used(), 4)
  assert.equal(budget.charge(2), false)
  assert.equal(budget.overflow, true)
  assert.equal(budget.used(), 5)
  assert.equal(budget.charge(1), false)
  assert.equal(budget.used(), 5)
})

test('citation completeness accepts a fixture and rejects a partial record', () => {
  const ok = checkCitation(FIXTURE_CITATIONS[0])
  assert.equal(ok.ok, true)
  assert.equal(ok.citation.id, 'cite-nist-water')
  assert.equal(checkCitation({ id: 'a', source: 's' }).ok, false)
  assert.equal(checkCitationList(FIXTURE_CITATIONS).ok, true)
  assert.equal(checkCitationList([{ ...FIXTURE_CITATIONS[0] }, { ...FIXTURE_CITATIONS[0] }]).ok, false)
})

test('interval uncertainty requires finite lo<=hi bounds with a unit', () => {
  assert.equal(normalizeUncertainty({ kind: 'interval', notes: [], bounds: { lo: 1, hi: 2, unit: 'K' } }).ok, true)
  assert.equal(normalizeUncertainty({ kind: 'interval', notes: [] }).ok, false)
  assert.equal(normalizeUncertainty({ kind: 'interval', notes: [], bounds: { lo: 3, hi: 2, unit: 'K' } }).ok, false)
  assert.equal(normalizeUncertainty({ kind: 'interval', notes: [], bounds: { lo: 1, hi: Infinity, unit: 'K' } }).ok, false)
  const qualitative = normalizeUncertainty({ kind: 'qualitative', notes: ['low'] })
  assert.equal(qualitative.ok, true)
  assert.equal(qualitative.uncertainty.bounds, undefined)
})

test('provenance DAG accepts source→transform→claim and rejects a cycle', () => {
  const citations = citeList(FIXTURE_CITATIONS.map((c) => ({ ...c })))
  const good = validateProvenance({
    nodes: baseProvenance().nodes,
    claims: baseClaims(),
    citationById: citations.byId,
  })
  assert.equal(good.ok, true)
  assert.match(good.digest, /^[0-9a-f]{64}$/)
  const cyclic = validateProvenance({
    nodes: [
      { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
      { id: 'tx-extract-water', kind: 'transform', methodId: 'x', parents: ['src-water', 'tx-loop'] },
      { id: 'tx-loop', kind: 'transform', methodId: 'x', parents: ['tx-extract-water'] },
      { id: 'cl-water', kind: 'claim', claimId: 'claim-water-bp', parents: ['tx-extract-water'] },
      { id: 'src-g', kind: 'source', citationId: 'cite-codata-g' },
      { id: 'tx-extract-g', kind: 'transform', methodId: 'x', parents: ['src-g'] },
      { id: 'cl-g', kind: 'claim', claimId: 'claim-std-g', parents: ['tx-extract-g'] },
    ],
    claims: baseClaims(),
    citationById: citations.byId,
  })
  assert.equal(cyclic.ok, false)
  assert.equal(cyclic.reason, 'provenance_cycle')
})

test('registered methods are listed and packs are deterministic', () => {
  assert.deepEqual(listMethods(), ['citation-count', 'interval-width', 'scientific-output-digest'])
  const input = validRequest().input
  const a = createPack({ seed: 's', input, methodId: 'citation-count' })
  const b = createPack({ seed: 's', input, methodId: 'citation-count' })
  assert.equal(a.ok && b.ok, true)
  assert.equal(a.pack.outputDigest, b.pack.outputDigest)
  assert.equal(a.output.count, 2)
  assert.equal(verifyPack(a.pack, input).ok, true)
  const flipped = a.pack.outputDigest.slice(0, 63) + (a.pack.outputDigest[63] === 'a' ? 'b' : 'a')
  assert.equal(verifyPack({ ...a.pack, outputDigest: flipped }, input).ok, false)
})

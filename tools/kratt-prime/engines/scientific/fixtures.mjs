/** Offline fixture citations and a valid scientific request builder. No network. */

export const FIXTURE_CITATIONS = Object.freeze([
  Object.freeze({
    id: 'cite-nist-water',
    source: 'Fixture: NIST Chemistry WebBook excerpt (offline test fixture)',
    locator: 'water-boiling-1atm',
    quoted: 'The normal boiling point of water is 99.97 °C at 101.325 kPa.',
  }),
  Object.freeze({
    id: 'cite-codata-g',
    source: 'Fixture: CODATA recommended values booklet (offline test fixture)',
    locator: 'table-standard-gravity',
    quoted: 'Standard acceleration of gravity g = 9.80665 m s^-2 (exact).',
  }),
])

export function baseProvenance() {
  return {
    nodes: [
      { id: 'src-water', kind: 'source', citationId: 'cite-nist-water' },
      { id: 'src-g', kind: 'source', citationId: 'cite-codata-g' },
      { id: 'tx-extract-water', kind: 'transform', methodId: 'extract-statement', parents: ['src-water'] },
      { id: 'tx-extract-g', kind: 'transform', methodId: 'extract-statement', parents: ['src-g'] },
      { id: 'cl-water', kind: 'claim', claimId: 'claim-water-bp', parents: ['tx-extract-water'] },
      { id: 'cl-g', kind: 'claim', claimId: 'claim-std-g', parents: ['tx-extract-g'] },
    ],
  }
}

export function baseClaims() {
  return [
    {
      id: 'claim-water-bp',
      statement: 'Water boils at approximately 100 °C at 1 atm.',
      citationIds: ['cite-nist-water'],
      provenanceId: 'cl-water',
    },
    {
      id: 'claim-std-g',
      statement: 'Standard gravity is 9.80665 m/s^2.',
      citationIds: ['cite-codata-g'],
      provenanceId: 'cl-g',
    },
  ]
}

export function baseUncertainty(kind = 'interval') {
  if (kind === 'interval') {
    return {
      kind: 'interval',
      notes: ['boiling-point fixture interval'],
      bounds: { lo: 99.9, hi: 100.1, unit: 'C' },
    }
  }
  if (kind === 'categorical') {
    return {
      kind: 'categorical',
      notes: ['discrete recommended-value class'],
      categories: ['exact', 'recommended', 'estimated'],
      bounds: { lo: 0, hi: 1, unit: 'confidence' },
    }
  }
  return {
    kind: 'qualitative',
    notes: ['handbook-grade fixture, not a live measurement'],
  }
}

export function validRequest(overrides = {}) {
  const inputOverrides = overrides.input ?? {}
  const budgetOverrides = overrides.budget ?? {}
  return {
    requestId: overrides.requestId ?? 'req-scientific-001',
    engine: Object.prototype.hasOwnProperty.call(overrides, 'engine') ? overrides.engine : 'scientific',
    input: {
      claims: baseClaims(),
      citations: FIXTURE_CITATIONS.map((c) => ({ ...c })),
      provenance: baseProvenance(),
      uncertainty: baseUncertainty('interval'),
      methodId: 'scientific-output-digest',
      ...inputOverrides,
    },
    budget: {
      computeUnits: 10_000,
      deadlineMs: 10_000,
      seed: 'seed-scientific-001',
      ...budgetOverrides,
    },
    ...(overrides.actorId !== undefined ? { actorId: overrides.actorId } : {}),
    ...(overrides.humanApproved !== undefined ? { humanApproved: overrides.humanApproved } : {}),
  }
}

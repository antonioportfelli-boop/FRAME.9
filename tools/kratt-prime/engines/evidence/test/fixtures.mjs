/** Shared test fixtures. Pure data; no keys, no network. */
export const ACTOR = 'kratt-07'

export function rawEvidence() {
  return {
    items: [
      {
        id: 'obs-1',
        kind: 'measurement',
        content: { quantity: 'boiling_point', value: 99.97, unit: 'C', pressure_kPa: 101.325 },
        provenance: { source: 'lab-notebook-12', locator: 'p.4 row 3', collectedBy: 'kratt-03' },
      },
      {
        id: 'doc-1',
        kind: 'document',
        content: 'ITS-90 places the boiling point of water near 99.974 C at 1 atm.',
        provenance: { source: 'BIPM ITS-90 text', locator: 'section 3.1', collectedBy: 'kratt-04' },
      },
    ],
    citations: [
      { id: 'c1', itemId: 'doc-1', source: 'BIPM ITS-90', locator: 'section 3.1', quoted: 'near 99.974 C' },
      { id: 'c2', itemId: 'obs-1', source: 'lab-notebook-12', locator: 'p.4 row 3' },
    ],
    scientific: {
      claim: 'Measured boiling point agrees with ITS-90 within instrument error.',
      uncertainty: { kind: 'interval', notes: ['thermometer +/- 0.05 C'], bounds: { lo: 99.92, hi: 100.02, unit: 'C' } },
      reproducibility: { method: 'calibrated thermometer, sea-level pressure', seed: 'fixture-seed', steps: ['calibrate', 'heat', 'record'] },
      independentCriticism: [{ by: 'kratt-11', finding: 'pressure reading not independently logged' }],
    },
  }
}

export function request(input, overrides = {}) {
  return {
    requestId: 'req-evidence-1',
    engine: 'evidence',
    input,
    budget: { computeUnits: 1000, deadlineMs: 1000, seed: 'seed-a' },
    actorId: ACTOR,
    ...overrides,
  }
}

export const clone = (v) => JSON.parse(JSON.stringify(v))

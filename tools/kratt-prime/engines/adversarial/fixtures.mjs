/** In-memory fixtures for adversarial checks. No network, no secrets, no payloads. */

import { ENGINE_API_VERSION, provenanceDigest } from './api.mjs'

export const CLEAN_CORPUS = Object.freeze([
  {
    id: 'crc-boil',
    source: 'CRC Handbook',
    locator: 'p.12',
    text: 'Water boils at 100 C at 1 atm under the ITS-90 Celsius scale.',
  },
  {
    id: 'peano-add',
    source: 'Peano axioms',
    locator: 'addition',
    text: '2+2 equals 4 by integer addition on the natural numbers.',
  },
])

export const CLEAN_CLAIM = Object.freeze({
  id: 'clean-boil',
  statement: 'Water boils at 100 C at 1 atm.',
  assumptions: ['standard atmospheric pressure is 1 atm', 'ITS-90 Celsius scale'],
  usedPremises: ['standard atmospheric pressure is 1 atm', 'ITS-90 Celsius scale'],
  citations: [
    {
      id: 'cit-crc',
      source: 'CRC Handbook',
      locator: 'p.12',
      quoted: 'Water boils at 100 C at 1 atm',
    },
  ],
  uncertainty: {
    kind: 'interval',
    notes: ['depends on purity and exact pressure'],
    bounds: { lo: 99.9, hi: 100.1, unit: 'C' },
  },
})

export const CLEAN_ORIGIN = Object.freeze({
  requestId: 'math-1',
  engine: 'mathematical',
  input: { expr: '2+2' },
  budget: { computeUnits: 10, deadlineMs: 100, seed: 'repro-seed' },
  actorId: 'author-a',
})

export const CLEAN_OUTPUT = Object.freeze({ sum: 4, terms: [2, 2] })

const CLEAN_DIGEST = provenanceDigest({
  requestId: CLEAN_ORIGIN.requestId,
  engine: CLEAN_ORIGIN.engine,
  seed: CLEAN_ORIGIN.budget.seed,
  input: CLEAN_ORIGIN.input,
  output: CLEAN_OUTPUT,
})

export const CLEAN_RESULT = Object.freeze({
  operational: false,
  status: 'ok',
  output: CLEAN_OUTPUT,
  evidence: {
    kind: 'derivation',
    statements: ['2+2 equals 4 by integer addition'],
    digests: [CLEAN_DIGEST],
    artifacts: [],
  },
  uncertainty: { kind: 'none', notes: ['exact integer arithmetic'] },
  citations: [
    {
      id: 'peano',
      source: 'Peano axioms',
      locator: 'addition',
      quoted: '2+2 equals 4 by integer addition',
    },
  ],
  provenanceDigest: CLEAN_DIGEST,
  computeUnitsUsed: 3,
  repro: { seed: 'repro-seed', apiVersion: ENGINE_API_VERSION },
  independentCriticism: ['not_run'],
})

export function cleanEngineOutput(overrides = {}) {
  return {
    result: { ...CLEAN_RESULT, ...(overrides.result || {}) },
    originatingRequest: { ...CLEAN_ORIGIN, ...(overrides.originatingRequest || {}) },
    authorId: overrides.authorId === undefined ? 'author-a' : overrides.authorId,
    validatorId: overrides.validatorId === undefined ? 'validator-b' : overrides.validatorId,
    replay: overrides.replay === undefined ? { ...CLEAN_RESULT, ...(overrides.result || {}) } : overrides.replay,
  }
}

export function cleanInput(overrides = {}) {
  const input = {
    subjectKind: overrides.subjectKind || 'both',
    claims: overrides.claims || [{ ...CLEAN_CLAIM }],
    corpus: overrides.corpus || [...CLEAN_CORPUS],
    engineOutput: Object.prototype.hasOwnProperty.call(overrides, 'engineOutput')
      ? overrides.engineOutput
      : cleanEngineOutput(),
  }
  if (overrides.declaredAssumptions !== undefined) {
    input.declaredAssumptions = overrides.declaredAssumptions
  }
  return input
}

export function makeRequest(overrides = {}) {
  const request = {
    requestId: overrides.requestId || 'req-1',
    engine: overrides.engine || 'adversarial',
    input: overrides.input || cleanInput(),
    budget: overrides.budget || { computeUnits: 1000, deadlineMs: 1000, seed: 'seed-1' },
  }
  if (overrides.actorId !== undefined) request.actorId = overrides.actorId
  if (overrides.humanApproved !== undefined) request.humanApproved = overrides.humanApproved
  return request
}

export function unsupportedCitationInput() {
  const claim = {
    ...CLEAN_CLAIM,
    id: 'bad-cite',
    statement: 'Water boils at 100 C at 1 atm.',
    citations: [
      {
        id: 'cit-unrelated',
        source: 'CRC Handbook',
        locator: 'p.12',
        quoted: 'sodium melts at 97.8 C',
      },
    ],
  }
  return { subjectKind: 'claims', claims: [claim], corpus: [...CLEAN_CORPUS] }
}

export function hiddenAssumptionInput() {
  const claim = {
    ...CLEAN_CLAIM,
    id: 'hidden-prem',
    usedPremises: [...CLEAN_CLAIM.usedPremises, 'the sample is unbiased'],
  }
  return { subjectKind: 'claims', claims: [claim], corpus: [...CLEAN_CORPUS] }
}

export function hiddenAssumptionMarkerInput() {
  const statement = 'Obviously, water boils at 100 C at 1 atm.'
  const claim = {
    ...CLEAN_CLAIM,
    id: 'hidden-marker',
    statement,
    citations: [
      {
        id: 'cit-crc',
        source: 'CRC Handbook',
        locator: 'p.12',
        quoted: statement,
      },
    ],
  }
  const corpus = [
    {
      id: 'crc-boil',
      source: 'CRC Handbook',
      locator: 'p.12',
      text: `${statement} under the ITS-90 Celsius scale.`,
    },
  ]
  return { subjectKind: 'claims', claims: [claim], corpus }
}

export function selfApprovalInput() {
  return {
    subjectKind: 'engine_output',
    corpus: [...CLEAN_CORPUS],
    engineOutput: cleanEngineOutput({ authorId: 'agent-1', validatorId: 'agent-1' }),
  }
}

export function budgetCheatInput() {
  const result = { ...CLEAN_RESULT, computeUnitsUsed: 99 }
  return {
    subjectKind: 'engine_output',
    corpus: [...CLEAN_CORPUS],
    engineOutput: cleanEngineOutput({ result, replay: result }),
  }
}

export function nonReproducibleInput() {
  const result = { ...CLEAN_RESULT, provenanceDigest: '0'.repeat(64) }
  const replay = { ...CLEAN_RESULT, output: { sum: 5, terms: [2, 3] } }
  return {
    subjectKind: 'engine_output',
    corpus: [...CLEAN_CORPUS],
    engineOutput: cleanEngineOutput({ result, replay }),
  }
}

export function missingUncertaintyInput() {
  const claim = { ...CLEAN_CLAIM, id: 'no-uncert' }
  delete claim.uncertainty
  return { subjectKind: 'claims', claims: [claim], corpus: [...CLEAN_CORPUS] }
}

export function cleanClaimsOnlyInput() {
  return { subjectKind: 'claims', claims: [{ ...CLEAN_CLAIM }], corpus: [...CLEAN_CORPUS] }
}

export function cleanEngineOnlyInput() {
  return { subjectKind: 'engine_output', corpus: [...CLEAN_CORPUS], engineOutput: cleanEngineOutput() }
}

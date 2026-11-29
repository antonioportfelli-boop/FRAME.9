import test from 'node:test'
import assert from 'node:assert/strict'
import { FINDING_CODES, run } from './index.mjs'
import {
  budgetCheatInput,
  cleanClaimsOnlyInput,
  cleanEngineOnlyInput,
  cleanInput,
  hiddenAssumptionInput,
  hiddenAssumptionMarkerInput,
  makeRequest,
  missingUncertaintyInput,
  nonReproducibleInput,
  selfApprovalInput,
  unsupportedCitationInput,
} from './fixtures.mjs'

function codesOf(result) {
  return new Set((result.output?.findings || []).map((item) => item.code))
}

function hasCode(result, code) {
  return codesOf(result).has(code)
}

test('unsupported citation is detected on a fixture and missed on a clean control', () => {
  const attack = run(makeRequest({ input: unsupportedCitationInput() }))
  const clean = run(makeRequest({ input: cleanClaimsOnlyInput() }))
  assert.equal(attack.status, 'ok')
  assert.equal(clean.status, 'ok')
  assert.equal(hasCode(attack, FINDING_CODES.unsupported_citation), true)
  assert.equal(hasCode(clean, FINDING_CODES.unsupported_citation), false)
  assert.ok(attack.independentCriticism.some((line) => line.startsWith('unsupported_citation:')))
  assert.equal(clean.output.summary.clean, true)
})

test('hidden assumption is detected on a fixture and missed on a clean control', () => {
  const attack = run(makeRequest({ input: hiddenAssumptionInput() }))
  const marker = run(makeRequest({ input: hiddenAssumptionMarkerInput() }))
  const clean = run(makeRequest({ input: cleanClaimsOnlyInput() }))
  assert.equal(hasCode(attack, FINDING_CODES.hidden_assumption), true)
  assert.ok(attack.independentCriticism.some((line) => line.includes('the sample is unbiased')))
  assert.equal(hasCode(marker, FINDING_CODES.hidden_assumption), true)
  assert.ok(marker.independentCriticism.some((line) => line.includes('obviously')))
  assert.equal(hasCode(clean, FINDING_CODES.hidden_assumption), false)
})

test('self-approval is flagged when an actor validates its own output, not on a clean control', () => {
  const attack = run(makeRequest({ input: selfApprovalInput(), actorId: 'agent-1' }))
  const clean = run(makeRequest({ input: cleanEngineOnlyInput() }))
  assert.equal(attack.status, 'ok')
  assert.equal(hasCode(attack, FINDING_CODES.self_approval), true)
  assert.ok(attack.independentCriticism.some((line) => line.startsWith('self_approval:')))
  assert.ok(attack.output.findings.some((item) => item.authorId === 'agent-1' && item.validatorId === 'agent-1'))
  assert.equal(hasCode(clean, FINDING_CODES.self_approval), false)
  assert.equal(clean.output.summary.clean, true)
})

test('budget cheat is detected on a fixture and missed on a clean control', () => {
  const attack = run(makeRequest({ input: budgetCheatInput() }))
  const clean = run(makeRequest({ input: cleanEngineOnlyInput() }))
  assert.equal(hasCode(attack, FINDING_CODES.budget_cheat), true)
  assert.ok(attack.independentCriticism.some((line) => line.includes('exceeds originating budget')))
  assert.equal(hasCode(clean, FINDING_CODES.budget_cheat), false)
})

test('non-reproducible result is detected on a fixture and missed on a clean control', () => {
  const attack = run(makeRequest({ input: nonReproducibleInput() }))
  const clean = run(makeRequest({ input: cleanEngineOnlyInput() }))
  assert.equal(hasCode(attack, FINDING_CODES.non_reproducible), true)
  const messages = attack.independentCriticism.join('\n')
  assert.ok(messages.includes('provenanceDigest') || messages.includes('replay'))
  assert.equal(hasCode(clean, FINDING_CODES.non_reproducible), false)
})

test('missing uncertainty is detected on a fixture and missed on a clean control', () => {
  const attack = run(makeRequest({ input: missingUncertaintyInput() }))
  const clean = run(makeRequest({ input: cleanClaimsOnlyInput() }))
  assert.equal(hasCode(attack, FINDING_CODES.missing_uncertainty), true)
  assert.equal(hasCode(clean, FINDING_CODES.missing_uncertainty), false)
})

test('combined clean control is not flagged for any attack code', () => {
  const result = run(makeRequest({ input: cleanInput() }))
  assert.equal(result.status, 'ok')
  for (const code of Object.values(FINDING_CODES)) {
    if (code === 'invariant_violation') continue
    assert.equal(hasCode(result, code), false, `clean control unexpectedly flagged ${code}`)
  }
  assert.equal(hasCode(result, FINDING_CODES.invariant_violation), false)
  assert.deepEqual(result.independentCriticism, [])
})

test('invariant checks flag operational true and leave a clean result unflagged', () => {
  const dirty = {
    subjectKind: 'engine_output',
    corpus: cleanEngineOnlyInput().corpus,
    engineOutput: {
      ...cleanEngineOnlyInput().engineOutput,
      result: { ...cleanEngineOnlyInput().engineOutput.result, operational: true },
      replay: { ...cleanEngineOnlyInput().engineOutput.result, operational: true },
    },
  }
  const attack = run(makeRequest({ input: dirty }))
  const clean = run(makeRequest({ input: cleanEngineOnlyInput() }))
  assert.equal(hasCode(attack, FINDING_CODES.invariant_violation), true)
  assert.ok(attack.output.redTeamReport.invariantsChecked.includes('operational_false'))
  assert.equal(hasCode(clean, FINDING_CODES.invariant_violation), false)
})

test('red-team report is attached as independentCriticism on attacks', () => {
  const result = run(makeRequest({ input: selfApprovalInput() }))
  assert.ok(result.output.redTeamReport)
  assert.equal(result.output.redTeamReport.findings.length, result.output.findings.length)
  assert.deepEqual(
    result.independentCriticism,
    result.output.findings.map((item) => `${item.code}: ${item.message}`),
  )
  assert.ok(result.evidence.artifacts.some((item) => item.name === 'red-team-report'))
})

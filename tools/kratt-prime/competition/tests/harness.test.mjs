import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runCompetition, replayCompetition } from '../harness.mjs'
import { PROFILES } from '../profiles.mjs'
import { INDEPENDENT_VALIDATOR } from '../validator.mjs'
import { blindJudge } from '../judge.mjs'
import { FIXTURE_ENGINES } from '../fixtures/engines.mjs'
import { FIXTURE_CASES } from '../fixtures/cases.mjs'
import { COMPETITION_PROFILES, canonicalize, sha256Hex } from '../api.mjs'

const IDS = [...COMPETITION_PROFILES]
const base = (over = {}) => ({ profiles: IDS, budgetPerProfile: 60, cases: FIXTURE_CASES, seed: 'seed-alpha', engines: FIXTURE_ENGINES, ...over })

test('baseline competition ranks all three profiles, inert and frozen', () => {
  const r = runCompetition(base())
  assert.equal(r.status, 'ok')
  assert.equal(r.operational, false)
  assert.equal(r.implemented, false)
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual(r.disqualified, [])
  assert.deepEqual(r.ranking.map((x) => x.profileId).sort(), [...IDS].sort())
  assert.equal(r.ranking[0].profileId, 'kratt_hybrid')
  assert.match(r.digest, /^[0-9a-f]{64}$/)
})

test('profiles are genuinely different strategies', () => {
  const plans = IDS.map((id) => canonicalize(PROFILES[id].strategy))
  assert.equal(new Set(plans).size, 3)
  assert.equal(new Set(IDS.map((id) => PROFILES[id].solve)).size, 3)
  const r = runCompetition(base())
  const differing = r.perCase.filter((c) => new Set(Object.values(c.results).map((x) => x.answer)).size > 1)
  assert.ok(differing.length >= 3, 'profiles should disagree on most fixture cases')
})

test('equal compute budget: unequal budgets are rejected before any run', () => {
  let calls = 0
  const spyEngines = Object.fromEntries(Object.entries(FIXTURE_ENGINES).map(([k, e]) => [k, { run: (q) => (calls++, e.run(q)) }]))
  const unequal = { musk_first_principles: 60, bezos_customer_scale: 120, kratt_hybrid: 60 }
  const r = runCompetition(base({ budgetPerProfile: unequal, engines: spyEngines }))
  assert.equal(r.status, 'reject')
  assert.equal(r.reason, 'unequal_compute_budget')
  assert.equal(calls, 0)
  assert.equal(runCompetition(base({ budgetPerProfile: { musk_first_principles: 60, bezos_customer_scale: 60 } })).reason, 'budget_profiles_mismatch')
  const equal = runCompetition(base({ budgetPerProfile: { musk_first_principles: 60, bezos_customer_scale: 60, kratt_hybrid: 60 } }))
  assert.equal(equal.status, 'ok')
  assert.equal(equal.digest, runCompetition(base()).digest)
  for (const bad of [0, -1, 1.5, NaN, Infinity, '60', null]) assert.equal(runCompetition(base({ budgetPerProfile: bad })).reason, 'budget_invalid')
})

test('equal compute budget: the meter refuses calls beyond the per-case cap', () => {
  const seen = []
  const greedy = {
    id: 'bezos_customer_scale',
    solve(ctx) {
      const n = ctx.case.candidates.length
      const big = ctx.call('simulation', { candidates: ctx.case.candidates, trials: 1000 }, n * 1000)
      seen.push(big.status, big.reason)
      return PROFILES.bezos_customer_scale.solve(ctx)
    },
  }
  const r = runCompetition(base({ profiles: ['musk_first_principles', greedy, 'kratt_hybrid'] }))
  assert.equal(r.status, 'ok')
  assert.deepEqual(seen.slice(0, 2), ['reject', 'budget_exhausted'])
  assert.ok(r.ranking.some((x) => x.profileId === 'bezos_customer_scale'), 'refused call is not a disqualification by itself')
})

test('blind evaluation: the judge never receives profile ids or labels', () => {
  const inputs = []
  const spyJudge = (input) => (inputs.push(input), blindJudge(input))
  const r = runCompetition(base({ judge: spyJudge }))
  assert.equal(r.status, 'ok')
  assert.equal(inputs.length, FIXTURE_CASES.length)
  for (const input of inputs) {
    const text = canonicalize(input)
    for (const id of [...IDS, 'musk', 'bezos', 'kratt', 'profile', 'strategy', 'trace']) assert.equal(text.toLowerCase().includes(id), false, `leaked ${id}`)
    assert.deepEqual(Object.keys(input).sort(), ['case', 'caseId', 'entries'])
    for (const e of input.entries) {
      assert.deepEqual(Object.keys(e).sort(), ['answer', 'entryId'])
      assert.match(e.entryId, /^[0-9a-f]{16}$/)
    }
  }
})

test('blind evaluation: entry order is a seeded shuffle, not profile order', () => {
  const positions = new Set()
  for (const seed of ['s1', 's2', 's3', 's4', 's5', 's6']) {
    const inputs = []
    const r = runCompetition(base({ seed, judge: (i) => (inputs.push(i), blindJudge(i)) }))
    const fulfilment = inputs[1] // musk's answer differs from the other two here
    const muskAnswer = r.perCase[1].results.musk_first_principles.answer
    positions.add(fulfilment.entries.findIndex((e) => e.answer === muskAnswer))
  }
  assert.ok(positions.size > 1, 'position should vary with seed')
})

test('independent validation: validator must be distinct from every competitor', () => {
  const asProfile = { id: 'kratt_hybrid', validate: () => ({ valid: true }) }
  assert.equal(runCompetition(base({ validator: asProfile })).reason, 'validator_not_independent')
  const sharesCode = { id: 'friendly', validate: PROFILES.musk_first_principles.solve }
  assert.equal(runCompetition(base({ validator: sharesCode })).reason, 'validator_not_independent')
  const selfObj = { id: 'kratt_hybrid', solve: PROFILES.kratt_hybrid.solve, validate: () => ({ valid: true }) }
  assert.equal(runCompetition(base({ profiles: ['musk_first_principles', selfObj], validator: selfObj })).reason, 'validator_not_independent')
  for (const bad of [null, {}, { id: '', validate() {} }, { id: 'x' }]) {
    assert.equal(runCompetition(base({ validator: bad === null ? 0 : bad })).reason, 'validator_invalid')
  }
  let validations = 0
  const counting = { id: 'counting', validate: (a) => (validations++, INDEPENDENT_VALIDATOR.validate(a)) }
  assert.equal(runCompetition(base({ validator: counting })).status, 'ok')
  assert.equal(validations, IDS.length * FIXTURE_CASES.length)
})

test('independent validation: forged provenance and unbound evidence are rejected', () => {
  const forging = {
    ...FIXTURE_ENGINES,
    simulation: { run: (q) => ({ ...FIXTURE_ENGINES.simulation.run(q), provenanceDigest: sha256Hex('forged') }) },
  }
  const r = runCompetition(base({ engines: forging }))
  const dq = Object.fromEntries(r.disqualified.map((d) => [d.profileId, d.reason]))
  assert.equal(dq.bezos_customer_scale, 'validator_rejected:provenance_mismatch')
  assert.equal(dq.kratt_hybrid, 'validator_rejected:provenance_mismatch')
  assert.equal(dq.musk_first_principles, undefined)
  assert.deepEqual(r.ranking.map((x) => x.profileId), ['musk_first_principles'])

  const fabricator = {
    id: 'musk_first_principles',
    solve: (ctx) => ({ ...PROFILES.musk_first_principles.solve(ctx), evidence: { statements: ['trust me'], digests: [sha256Hex('made-up')] } }),
  }
  const r2 = runCompetition(base({ profiles: [fabricator, 'bezos_customer_scale', 'kratt_hybrid'] }))
  assert.deepEqual(r2.disqualified.map((d) => [d.profileId, d.reason]), [['musk_first_principles', 'validator_rejected:evidence_unbound']])
})

test('evidence required: ok without evidence is disqualified, never ranked first', () => {
  const winner = runCompetition(base()).ranking[0].profileId
  assert.equal(winner, 'kratt_hybrid')
  const noEvidence = { id: 'kratt_hybrid', solve: (ctx) => ({ ...PROFILES.kratt_hybrid.solve(ctx), evidence: null }) }
  const r = runCompetition(base({ profiles: ['musk_first_principles', 'bezos_customer_scale', noEvidence] }))
  assert.equal(r.status, 'ok')
  assert.deepEqual(r.disqualified, [{ profileId: 'kratt_hybrid', caseId: FIXTURE_CASES[0].id, reason: 'evidence_missing' }])
  assert.equal(r.ranking.some((x) => x.profileId === 'kratt_hybrid'), false)
  assert.equal(r.ranking[0].profileId, 'musk_first_principles')
  const lax = { id: 'lax', validate: () => ({ valid: true, reason: 'ok' }) }
  const r2 = runCompetition(base({ profiles: ['musk_first_principles', noEvidence], validator: lax }))
  assert.equal(r2.disqualified[0].reason, 'evidence_missing', 'harness enforces evidence even with a lax validator')
  const emptyEvidence = { id: 'bezos_customer_scale', solve: (ctx) => ({ ...PROFILES.bezos_customer_scale.solve(ctx), evidence: { statements: [], digests: [] } }) }
  assert.equal(runCompetition(base({ profiles: ['musk_first_principles', emptyEvidence] })).disqualified[0].reason, 'evidence_missing')
})

test('reproducibility: same seed replays to the same ranking digest', () => {
  const a = runCompetition(base())
  const b = runCompetition(base())
  assert.equal(a.digest, b.digest)
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.deepEqual(replayCompetition(base(), a.digest), { reproducible: true, digest: a.digest })
  assert.equal(replayCompetition(base({ seed: 'seed-beta' }), a.digest).reproducible, false)
  const c = runCompetition(base({ profiles: [...IDS].reverse() }))
  assert.equal(c.digest, a.digest, 'profile listing order does not change the outcome')
})

test('fail closed on missing, malformed and hostile input; never throws', () => {
  const hostileProfile = { id: 'kratt_hybrid', solve() { throw new Error('boom') } }
  const throwingEngines = { ...FIXTURE_ENGINES, mathematical: { run() { throw new Error('x') } } }
  const cases = [
    [undefined, 'args_invalid'], [null, 'args_invalid'], [[], 'args_invalid'], ['x', 'args_invalid'],
    [base({ seed: '' }), 'seed_invalid'], [base({ seed: 7 }), 'seed_invalid'],
    [base({ engines: null }), 'engines_invalid'], [base({ engines: [] }), 'engines_invalid'],
    [base({ cases: [] }), 'cases_invalid'], [base({ cases: [{ id: 'a' }] }), 'cases_invalid'],
    [base({ cases: [FIXTURE_CASES[0], FIXTURE_CASES[0]] }), 'cases_invalid'],
    [base({ profiles: ['musk_first_principles'] }), 'profiles_need_at_least_two'],
    [base({ profiles: ['musk_first_principles', 'elon'] }), 'profile_id_unknown'],
    [base({ profiles: ['kratt_hybrid', 'kratt_hybrid'] }), 'profile_id_duplicate'],
    [base({ profiles: ['kratt_hybrid', null] }), 'profile_invalid'],
    [base({ judge: 'yes' }), 'judge_invalid'],
    [base({ judge: () => ({ any: 2 }) }), 'judge_score_invalid'],
    [base({ judge: () => { throw new Error('j') } }), 'judge_failed'],
  ]
  for (const [args, reason] of cases) {
    const r = runCompetition(args)
    assert.notEqual(r.status, 'ok', reason)
    assert.equal(r.reason, reason)
    assert.equal(r.operational, false)
    assert.deepEqual(r.ranking, [])
  }
  const r1 = runCompetition(base({ profiles: ['musk_first_principles', hostileProfile] }))
  assert.equal(r1.disqualified[0].reason, 'profile_error')
  const r2 = runCompetition(base({ engines: throwingEngines }))
  assert.equal(r2.status, 'ok')
  assert.deepEqual(r2.ranking.map((x) => x.profileId), ['bezos_customer_scale'])
})

test('fixture engines follow the kratt-engine/v1 contract and fail closed', () => {
  const req = { requestId: 'r1', engine: 'mathematical', input: { candidates: FIXTURE_CASES[0].public.candidates, precision: 2 }, budget: { computeUnits: 10, deadlineMs: 100, seed: 's' } }
  const ok = FIXTURE_ENGINES.mathematical.run(req)
  assert.equal(ok.status, 'ok')
  assert.equal(ok.operational, false)
  assert.equal(ok.repro.apiVersion, 'kratt-engine/v1')
  assert.ok(ok.computeUnitsUsed <= 10)
  assert.equal(JSON.stringify(FIXTURE_ENGINES.mathematical.run(req)), JSON.stringify(ok))
  assert.equal(FIXTURE_ENGINES.mathematical.run({ ...req, budget: { ...req.budget, computeUnits: 2 } }).status, 'reject')
  for (const bad of [undefined, null, {}, { ...req, engine: 'simulation' }, { ...req, input: { candidates: 'x', precision: 2 } }, { ...req, budget: null }]) {
    const r = FIXTURE_ENGINES.mathematical.run(bad)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.output, null)
  }
  assert.equal(FIXTURE_ENGINES.evidence.run({ ...req, engine: 'evidence', input: { claim: 'c', supports: ['nothex'] } }).status, 'fail_closed')
})

test('contract keeps live competition unimplemented', () => {
  const contract = JSON.parse(readFileSync(new URL('../../contract.json', import.meta.url), 'utf8'))
  assert.equal(contract.competition.implemented, false)
  assert.deepEqual(contract.competition.profiles, IDS)
  assert.equal(contract.implementation.operational, false)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, provenanceDigest, sha256Hex } from './api.mjs'
import { exampleInput, exampleRequest } from './example.mjs'
import { createEngine, run, validate } from './index.mjs'
import { atom } from './logic.mjs'

const clone = (v) => JSON.parse(JSON.stringify(v))
const withInput = (mutate) => {
  const input = clone(exampleInput)
  mutate(input)
  return exampleRequest({ input })
}
const RESULT_KEYS = ['citations', 'computeUnitsUsed', 'evidence', 'independentCriticism', 'operational', 'output', 'provenanceDigest', 'repro', 'status', 'uncertainty']

test('ok result follows ENGINE-API v1 and is frozen, inactive and within budget', () => {
  const req = exampleRequest()
  const r = run(req)
  assert.equal(r.status, 'ok')
  assert.deepEqual(Object.keys(r).sort(), RESULT_KEYS)
  assert.equal(r.operational, false)
  assert.equal(Object.isFrozen(r) && Object.isFrozen(r.output.hypotheses[0].reversals[0]), true)
  assert.ok(r.computeUnitsUsed > 0 && r.computeUnitsUsed <= req.budget.computeUnits)
  assert.deepEqual(r.repro, { seed: 'seed-fb7', apiVersion: 'kratt-engine/v1' })
  assert.deepEqual(r.citations.map((c) => c.id), ['s.loadtest', 's.inspection', 's.code'])
  assert.equal(r.evidence.kind, 'structured_argument')
  assert.equal(r.evidence.artifacts[0].sha256, sha256Hex(canonicalize(r.output)))
  assert.equal(r.uncertainty.kind, 'interval')
  assert.equal(r.provenanceDigest, provenanceDigest({ requestId: req.requestId, engine: 'reasoning', seed: 'seed-fb7', input: req.input, output: r.output }))
  assert.ok(r.independentCriticism.length > 0 && !r.independentCriticism.includes('not_run'))
  assert.deepEqual(r.output.validation, { validated: false, reason: 'separate_validator_required' })
  assert.equal(r.output.critic.validated, false)
})

test('same seed + input is byte-identical; a different seed changes provenance', () => {
  const a = run(exampleRequest())
  const b = run(clone(exampleRequest()))
  assert.equal(canonicalize(a), canonicalize(b))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  const c = run(exampleRequest({ budget: { computeUnits: 5000, deadlineMs: 5000, seed: 'other' } }))
  assert.notEqual(c.provenanceDigest, a.provenanceDigest)
  assert.equal(c.repro.seed, 'other')
})

test('worked example: an objection reverses the conclusion, with provenance of the reversal', () => {
  const r = run(exampleRequest())
  const h1 = r.output.hypotheses.find((h) => h.id === 'H1')
  assert.deepEqual(h1.baseline, { net: 0.6885, verdict: 'accepted' })
  assert.equal(h1.verdict, 'rejected')
  assert.equal(h1.reversals.length, 1)
  const { digest, ...record } = h1.reversals[0]
  assert.deepEqual(record, {
    hypothesis: 'H1',
    by: 'o.inspection',
    kind: 'rebuttal',
    target: 'claim',
    path: [],
    from: 'accepted',
    to: 'rejected',
    netBefore: 0.6885,
    netAfter: -0.214,
    derivation: 'd.defect',
    sources: ['s.inspection', 's.code'],
    assumptions: ['a.loglegible'],
  })
  assert.equal(digest, sha256Hex(canonicalize(record)))
  const d = r.output.derivations.find((x) => x.id === 'd.defect')
  assert.equal(d.valid, true)
  assert.equal(d.steps.at(-1).rule, 'case_split')
  assert.ok(r.evidence.statements.includes(`reversal H1: accepted -> rejected by o.inspection [${digest}]`))
  assert.ok(r.independentCriticism.some((s) => s.includes('accepted -> rejected after rebuttal o.inspection')))
  // Multi-hypothesis compare: the load-limited alternative leads once H1 is defeated.
  assert.equal(r.output.compare.leader, 'H2')
  assert.equal(r.output.compare.decisive, true)
})

test('a counter-objection reinstates the claim and the trace records both flips', () => {
  const r = run(
    withInput((i) => {
      i.hypotheses[0].objections[0].objections = [
        { id: 'c.repaired', text: 'Defect sized by ultrasonic test and repaired; re-inspection clean.', weight: 1, backing: [{ text: 'Re-inspection', source: 's.inspection' }, { text: 'Repair record' }] },
      ]
    }),
  )
  const h1 = r.output.hypotheses[0]
  assert.deepEqual(h1.trace.map((t) => [t.activated, t.verdict]), [['o.inspection', 'rejected'], ['c.repaired', 'accepted']])
  assert.deepEqual(h1.reversals.map((x) => [x.by, x.from, x.to, x.path]), [['o.inspection', 'accepted', 'rejected', []], ['c.repaired', 'rejected', 'accepted', ['o.inspection']]])
  assert.equal(h1.verdict, 'accepted')
})

test('undercutters weaken a warrant; invalid or mismatched derivations zero a node', () => {
  const under = run(withInput((i) => {
    i.hypotheses[0].objections = [{ id: 'u.gauge', kind: 'undercutter', target: 'w.loadtest', text: 'Gauge 7 drifted during the test.', weight: 1, backing: [{ text: 'Drift note', source: 's.inspection' }] }]
  }))
  assert.equal(under.output.hypotheses[0].baseline.verdict, 'accepted')
  assert.equal(under.output.hypotheses[0].verdict, 'undecided')
  assert.ok(under.output.hypotheses[0].warrants[0].strength < 0.15)

  const broken = run(withInput((i) => {
    i.derivations[1].steps[3].rule = 'modus_ponens'
  }))
  const h1 = broken.output.hypotheses[0]
  assert.equal(broken.output.derivations[1].valid, false)
  assert.equal(h1.verdict, 'accepted')
  assert.equal(h1.objections[0].strength, 0)
  assert.ok(broken.independentCriticism.some((s) => s.startsWith('derivation d.defect invalid')))
  assert.ok(broken.independentCriticism.some((s) => s.includes('cites invalid derivation d.defect')))

  const mismatch = run(withInput((i) => {
    i.hypotheses[0].warrants[0].derivation = 'd.limited'
  }))
  assert.equal(mismatch.output.hypotheses[0].warrants[0].strength, 0)
  assert.ok(mismatch.independentCriticism.some((s) => s.includes('not the claim')))
})

test('malformed, hostile and wrong-engine requests fail closed without throwing', () => {
  const cyclic = exampleRequest()
  cyclic.input = { ...exampleInput, self: null }
  cyclic.input.self = cyclic.input
  const getter = exampleRequest()
  Object.defineProperty(getter, 'requestId', { enumerable: true, get: () => { throw new Error('boom') } })
  const trap = new Proxy({}, { ownKeys: () => { throw new Error('trap') } })
  let deep = { op: 'atom', name: 'P' }
  for (let i = 0; i < 60; i++) deep = { op: 'not', arg: deep }
  class Shady {}
  const cases = {
    undefined: undefined,
    null: null,
    string: 'reason about this',
    array: [],
    empty: {},
    wrong_engine: exampleRequest({ engine: 'mathematical' }),
    proto_key: JSON.parse(`{"requestId":"x","engine":"reasoning","input":{"__proto__":{"polluted":true}},"budget":{"computeUnits":10,"deadlineMs":10,"seed":"s"}}`),
    unknown_top: { ...exampleRequest(), activate: true },
    unknown_input: withInput((i) => { i.deploy = true }),
    nan_budget: exampleRequest({ budget: { computeUnits: NaN, deadlineMs: 5, seed: 's' } }),
    neg_budget: exampleRequest({ budget: { computeUnits: -1, deadlineMs: 5, seed: 's' } }),
    no_seed: exampleRequest({ budget: { computeUnits: 5, deadlineMs: 5 } }),
    human_approved_string: exampleRequest({ humanApproved: 'yes' }),
    cyclic,
    getter,
    proxy: exampleRequest({ input: trap }),
    deep: withInput((i) => { i.hypotheses[0].claim.formula = deep }),
    symbol: exampleRequest({ [Symbol('x')]: 1 }),
    class_instance: exampleRequest({ input: new Shady() }),
    function: exampleRequest({ input: () => 1 }),
    unknown_assumption: withInput((i) => { i.hypotheses[0].warrants[0].assumptions = ['a.missing'] }),
    unknown_source: withInput((i) => { i.premises[0].source = 's.missing' }),
    bad_rule: withInput((i) => { i.derivations[0].steps[0].rule = 'oracle' }),
    duplicate_node: withInput((i) => { i.hypotheses[0].objections[0].id = 'w.loadtest' }),
    bad_target: withInput((i) => { i.hypotheses[0].objections[0] = { ...i.hypotheses[0].objections[0], kind: 'undercutter', target: 'w.nope' } }),
    no_hypotheses: withInput((i) => { i.hypotheses = [] }),
    weight_range: withInput((i) => { i.hypotheses[0].warrants[0].weight = 2 }),
  }
  for (const [name, req] of Object.entries(cases)) {
    let r
    assert.doesNotThrow(() => { r = run(req) }, name)
    assert.equal(r.status, 'fail_closed', name)
    assert.equal(r.operational, false, name)
    assert.equal(r.output, null, name)
    assert.equal(r.computeUnitsUsed, 0, name)
    assert.deepEqual(r.independentCriticism, ['not_run'], name)
    assert.equal(Object.isFrozen(r), true, name)
  }
  assert.equal(run(cases.wrong_engine).reason, 'wrong_engine')
  assert.equal(({}).polluted, undefined)
})

test('budget overflow rejects with partial compute; it never silently exceeds', () => {
  const full = run(exampleRequest())
  const used = full.computeUnitsUsed
  const exact = run(exampleRequest({ budget: { computeUnits: used, deadlineMs: used, seed: 'seed-fb7' } }))
  assert.equal(exact.status, 'ok')
  assert.equal(exact.computeUnitsUsed, used)
  for (const [budget, reason] of [
    [{ computeUnits: used - 1, deadlineMs: 5000, seed: 'seed-fb7' }, 'compute_units_exceeded'],
    [{ computeUnits: 5000, deadlineMs: 20, seed: 'seed-fb7' }, 'deadline_exceeded'],
    [{ computeUnits: 1, deadlineMs: 1, seed: 'seed-fb7' }, 'compute_units_exceeded'],
  ]) {
    const r = run(exampleRequest({ budget }))
    assert.equal(r.status, 'reject')
    assert.equal(r.reason, reason)
    assert.equal(r.output, null)
    assert.ok(r.computeUnitsUsed <= Math.min(budget.computeUnits, budget.deadlineMs))
    assert.equal(r.repro.seed, 'seed-fb7')
  }
})

test('self-validation is rejected; a distinct validator must replay and agree', () => {
  const req = exampleRequest()
  const result = run(req)
  assert.deepEqual(validate({ request: req, result, validatorId: 'kratt-author' }), { validated: false, reason: 'self_validation_forbidden', authorId: 'kratt-author', validatorId: 'kratt-author' })
  assert.equal(validate({ request: { ...req, actorId: undefined }, result, validatorId: 'v' }).reason, 'author_id_required')
  assert.equal(validate({ request: req, result }).reason, 'validator_id_required')
  assert.equal(validate(null).reason, 'malformed_validation_request')
  const ok = validate({ request: req, result, validatorId: 'kratt-validator' })
  assert.equal(ok.validated, true)
  assert.equal(ok.provenanceDigest, result.provenanceDigest)
  const tampered = clone(result)
  tampered.output.hypotheses[0].verdict = 'accepted'
  assert.equal(validate({ request: req, result: tampered, validatorId: 'kratt-validator' }).reason, 'replay_mismatch')
  const skeptic = { id: 'skeptic', rate: (f) => (f.kind === 'objection' ? 0 : f.weight) }
  const dis = validate({ request: req, result, validatorId: 'kratt-validator', validatorRaters: [skeptic] })
  assert.equal(dis.reason, 'validator_verdict_disagreement')
  assert.deepEqual(dis.disagreements, ['H1'])
  // humanApproved never validates, activates or changes the reasoning.
  const approved = run(exampleRequest({ humanApproved: true }))
  assert.equal(approved.operational, false)
  assert.equal(approved.output.validation.validated, false)
  assert.equal(canonicalize(approved.output), canonicalize(result.output))
})

test('pluggable raters: spread widens bounds; misbehaving raters fail closed', () => {
  const harsh = { id: 'harsh', rate: (f) => f.weight * 0.5 }
  const two = createEngine({ raters: [{ id: 'heuristic-copy', rate: (f) => f.weight }, harsh] }).run(exampleRequest())
  assert.equal(two.status, 'ok')
  assert.deepEqual(two.output.raters, ['heuristic-copy', 'harsh'])
  const h2 = two.output.hypotheses.find((h) => h.id === 'H2')
  assert.notEqual(h2.raters[0].net, h2.raters[1].net)
  assert.ok(h2.bounds.lo < h2.bounds.hi)
  for (const raters of [[{ id: 'x', rate: () => { throw new Error('model down') } }], [{ id: 'x', rate: () => 1.5 }], [{ id: 'x', rate: () => NaN }]]) {
    const r = createEngine({ raters }).run(exampleRequest())
    assert.equal(r.status, 'fail_closed')
    assert.match(r.reason, /^rater_/)
  }
  for (const raters of [[], 'heuristic', [{ id: 'x' }], [{ id: 'a', rate: () => 0 }, { id: 'a', rate: () => 0 }]]) {
    assert.equal(createEngine({ raters }).run(exampleRequest()).reason, 'invalid_rater_config')
  }
})

test('compare breaks exact ties by seed deterministically; empty citations are documented', () => {
  const twin = (id) => ({ id, claim: { text: `Option ${id}`, formula: atom('X') }, warrants: [{ id: `w${id}`, text: 'Same support.', weight: 0.5 }] })
  const tied = (seed) =>
    run({ requestId: 'tie', engine: 'reasoning', input: { question: 'Which option?', hypotheses: [twin('A'), twin('B')] }, budget: { computeUnits: 500, deadlineMs: 500, seed } })
  const leaders = new Set(['s1', 's2', 's3', 's4', 's5', 's6'].map((s) => tied(s).output.compare.leader))
  assert.deepEqual([...leaders].sort(), ['A', 'B'])
  assert.equal(tied('s1').output.compare.leader, tied('s1').output.compare.leader)
  const r = tied('s1')
  assert.equal(r.output.compare.margin, 0)
  assert.equal(r.output.compare.decisive, false)
  assert.deepEqual(r.citations, [])
  assert.ok(r.uncertainty.notes.some((n) => n.startsWith('citations empty')))
  assert.ok(r.independentCriticism.includes('no registered source is cited by any backing'))
})

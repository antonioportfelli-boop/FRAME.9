import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeter } from './errors.mjs'
import { and, applyRule, atom, checkDerivation, implies, not, or, parseFormula, show } from './logic.mjs'

const P = atom('P')
const Q = atom('Q')
const R = atom('R')
const meter = () => createMeter()

test('each inference rule licenses exactly its conclusion', () => {
  assert.deepEqual(applyRule('modus_ponens', [implies(P, Q), P]), [Q])
  assert.equal(applyRule('modus_ponens', [implies(P, Q), Q]), 'antecedent_mismatch')
  assert.deepEqual(applyRule('modus_tollens', [implies(P, Q), not(Q)]), [not(P)])
  assert.deepEqual(applyRule('and_elim', [and(P, Q)]), [P, Q])
  assert.deepEqual(applyRule('and_intro', [P, Q]), [and(P, Q)])
  assert.deepEqual(applyRule('or_elim', [or(P, Q), not(P)]), [Q])
  assert.deepEqual(applyRule('or_elim', [or(P, Q), not(Q)]), [P])
  assert.equal(applyRule('or_elim', [or(P, Q), not(R)]), 'negation_mismatch')
  assert.deepEqual(applyRule('case_split', [or(P, Q), implies(P, R), implies(Q, R)]), [R])
  assert.equal(applyRule('case_split', [or(P, Q), implies(P, R), implies(Q, P)]), 'case_conclusion_mismatch')
  assert.deepEqual(applyRule('double_negation', [not(not(P))]), [P])
  assert.equal(applyRule('modus_ponens', [P]), 'wrong_arity')
  assert.equal(applyRule('excluded_middle', [P]), 'unknown_rule')
})

test('parseFormula is typed, strict and renders readably', () => {
  const f = parseFormula({ op: 'implies', left: { op: 'and', left: P, right: Q }, right: { op: 'not', arg: R } }, meter())
  assert.equal(show(f), '(P & Q) -> ~R')
  for (const bad of [null, 'P', { op: 'atom', name: '1x' }, { op: 'xor', left: P, right: Q }, { op: 'not', arg: P, extra: 1 }, { op: 'and', left: P }]) {
    assert.throws(() => parseFormula(bad, meter()), (e) => e.name === 'Error' && typeof e.code === 'string')
  }
  let deep = P
  for (let i = 0; i < 30; i++) deep = not(deep)
  assert.throws(() => parseFormula(deep, meter()), /formula_too_deep/)
})

const ctx = {
  premises: new Map([
    ['pq', { formula: implies(P, Q) }],
    ['p', { formula: P }],
  ]),
  assumptions: new Map([['ar', { formula: R, confidence: 0.5 }]]),
}

test('checkDerivation validates steps, tracks assumptions and refuses bad steps', () => {
  const good = checkDerivation(
    {
      id: 'd',
      goal: and(Q, R),
      steps: [
        { id: '1', rule: 'premise', ref: 'p', from: [], formula: P },
        { id: '2', rule: 'premise', ref: 'pq', from: [], formula: implies(P, Q) },
        { id: '3', rule: 'modus_ponens', ref: null, from: ['2', '1'], formula: Q },
        { id: '4', rule: 'assumption', ref: 'ar', from: [], formula: R },
        { id: '5', rule: 'and_intro', ref: null, from: ['3', '4'], formula: and(Q, R) },
      ],
    },
    ctx,
    meter(),
  )
  assert.equal(good.valid, true)
  assert.equal(good.confidence, 0.5)
  assert.deepEqual(good.assumptionsUsed, ['ar'])

  const bad = checkDerivation(
    {
      id: 'b',
      goal: Q,
      steps: [
        { id: '1', rule: 'premise', ref: 'p', from: [], formula: P },
        { id: '2', rule: 'modus_ponens', ref: null, from: ['3', '1'], formula: Q },
        { id: '3', rule: 'premise', ref: 'pq', from: [], formula: implies(P, Q) },
        { id: '4', rule: 'modus_ponens', ref: null, from: ['2', '1'], formula: Q },
      ],
    },
    ctx,
    meter(),
  )
  assert.equal(bad.valid, false)
  assert.equal(bad.confidence, 0)
  assert.equal(bad.steps[1].reason, 'unknown_or_forward_reference')
  assert.equal(bad.steps[3].reason, 'depends_on_invalid_step')

  const unlicensed = checkDerivation({ id: 'u', goal: R, steps: [{ id: '1', rule: 'premise', ref: 'p', from: [], formula: P }, { id: '2', rule: 'and_elim', ref: null, from: ['1'], formula: R }] }, ctx, meter())
  assert.equal(unlicensed.steps[1].reason, 'not_conjunction')
  const wrongGoal = checkDerivation({ id: 'g', goal: Q, steps: [{ id: '1', rule: 'premise', ref: 'p', from: [], formula: P }] }, ctx, meter())
  assert.equal(wrongGoal.reason, 'goal_not_reached')
})

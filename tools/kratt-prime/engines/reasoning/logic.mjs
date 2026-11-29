/**
 * Small typed propositional language and explicit inference-rule checker.
 *
 * Formula := { op: 'atom', name } | { op: 'not', arg }
 *          | { op: 'and' | 'or' | 'implies', left, right }
 *
 * Derivations are lists of steps; every step names its rule and the earlier
 * steps it uses, and states its conclusion explicitly. The checker never
 * searches for proofs: it only licenses or refuses each stated step.
 */
import { canonicalize } from './api.mjs'
import { InputError } from './errors.mjs'

const ATOM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
export const MAX_FORMULA_DEPTH = 24
const BINARY = new Set(['and', 'or', 'implies'])

export const RULES = Object.freeze([
  'premise',
  'assumption',
  'modus_ponens',
  'modus_tollens',
  'and_elim',
  'and_intro',
  'or_elim',
  'case_split',
  'double_negation',
])

export const atom = (name) => ({ op: 'atom', name })
export const not = (arg) => ({ op: 'not', arg })
export const and = (left, right) => ({ op: 'and', left, right })
export const or = (left, right) => ({ op: 'or', left, right })
export const implies = (left, right) => ({ op: 'implies', left, right })

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function keysExactly(obj, keys) {
  const own = Object.keys(obj)
  return own.length === keys.length && keys.every((k) => Object.hasOwn(obj, k))
}

/** Parse an (already sanitized) JSON value into a frozen formula, charging one tick per node. */
export function parseFormula(raw, meter, depth = 0) {
  meter.tick()
  if (depth > MAX_FORMULA_DEPTH) throw new InputError('formula_too_deep')
  if (!isPlain(raw) || typeof raw.op !== 'string') throw new InputError('formula_malformed')
  if (raw.op === 'atom') {
    if (!keysExactly(raw, ['op', 'name'])) throw new InputError('formula_malformed')
    if (typeof raw.name !== 'string' || !ATOM_NAME.test(raw.name)) throw new InputError('formula_bad_atom')
    return Object.freeze({ op: 'atom', name: raw.name })
  }
  if (raw.op === 'not') {
    if (!keysExactly(raw, ['op', 'arg'])) throw new InputError('formula_malformed')
    return Object.freeze({ op: 'not', arg: parseFormula(raw.arg, meter, depth + 1) })
  }
  if (BINARY.has(raw.op)) {
    if (!keysExactly(raw, ['op', 'left', 'right'])) throw new InputError('formula_malformed')
    return Object.freeze({
      op: raw.op,
      left: parseFormula(raw.left, meter, depth + 1),
      right: parseFormula(raw.right, meter, depth + 1),
    })
  }
  throw new InputError('formula_unknown_op')
}

export const formulaKey = (f) => canonicalize(f)
export const sameFormula = (a, b) => formulaKey(a) === formulaKey(b)

const SYMBOL = { and: ' & ', or: ' | ', implies: ' -> ' }

/** Human-readable rendering: atoms bare, compound sub-terms parenthesised. */
export function show(f) {
  if (f.op === 'atom') return f.name
  const wrap = (g) => (g.op === 'atom' || g.op === 'not' ? show(g) : `(${show(g)})`)
  if (f.op === 'not') return `~${wrap(f.arg)}`
  return `${wrap(f.left)}${SYMBOL[f.op]}${wrap(f.right)}`
}

/** Apply one inference rule to input formulas. Returns licensed conclusions or an error code. */
export function applyRule(rule, ins) {
  const arity = (n) => (ins.length === n ? null : 'wrong_arity')
  switch (rule) {
    case 'modus_ponens': {
      // [A -> B, A] |- B
      const [imp, a] = ins
      return arity(2) ?? (imp.op !== 'implies' ? 'major_not_implication' : !sameFormula(imp.left, a) ? 'antecedent_mismatch' : [imp.right])
    }
    case 'modus_tollens': {
      // [A -> B, ~B] |- ~A
      const [imp, nb] = ins
      if (arity(2)) return 'wrong_arity'
      if (imp.op !== 'implies') return 'major_not_implication'
      if (nb.op !== 'not' || !sameFormula(nb.arg, imp.right)) return 'consequent_negation_mismatch'
      return [not(imp.left)]
    }
    case 'and_elim': {
      // [A & B] |- A ; [A & B] |- B
      const [c] = ins
      return arity(1) ?? (c.op !== 'and' ? 'not_conjunction' : [c.left, c.right])
    }
    case 'and_intro':
      // [A, B] |- A & B
      return arity(2) ?? [and(ins[0], ins[1])]
    case 'or_elim': {
      // disjunctive syllogism: [A | B, ~A] |- B ; [A | B, ~B] |- A
      const [d, n] = ins
      if (arity(2)) return 'wrong_arity'
      if (d.op !== 'or') return 'not_disjunction'
      if (n.op !== 'not') return 'minor_not_negation'
      const out = []
      if (sameFormula(n.arg, d.left)) out.push(d.right)
      if (sameFormula(n.arg, d.right)) out.push(d.left)
      return out.length ? out : 'negation_mismatch'
    }
    case 'case_split': {
      // [A | B, A -> C, B -> C] |- C
      const [d, i1, i2] = ins
      if (arity(3)) return 'wrong_arity'
      if (d.op !== 'or') return 'not_disjunction'
      if (i1.op !== 'implies' || i2.op !== 'implies') return 'case_not_implication'
      if (!sameFormula(i1.left, d.left) || !sameFormula(i2.left, d.right)) return 'case_antecedent_mismatch'
      if (!sameFormula(i1.right, i2.right)) return 'case_conclusion_mismatch'
      return [i1.right]
    }
    case 'double_negation': {
      // [~~A] |- A
      const [n] = ins
      return arity(1) ?? (n.op === 'not' && n.arg.op === 'not' ? [n.arg.arg] : 'not_double_negation')
    }
    default:
      return 'unknown_rule'
  }
}

/**
 * Check a normalized derivation against premise and assumption registers.
 * Steps may only reference earlier steps (no cycles, no forward references).
 * Confidence is the product of the confidences of the assumptions the goal
 * transitively depends on; premises count as 1.
 */
export function checkDerivation(derivation, ctx, meter) {
  const done = new Map()
  const steps = []
  for (const step of derivation.steps) {
    meter.tick(2)
    let reason = null
    let used = new Set()
    if (step.rule === 'premise') {
      const p = ctx.premises.get(step.ref)
      if (!p) reason = 'unknown_premise'
      else if (!sameFormula(p.formula, step.formula)) reason = 'formula_mismatch'
    } else if (step.rule === 'assumption') {
      const a = ctx.assumptions.get(step.ref)
      if (!a) reason = 'unknown_assumption'
      else if (!a.formula) reason = 'assumption_has_no_formula'
      else if (!sameFormula(a.formula, step.formula)) reason = 'formula_mismatch'
      else used.add(step.ref)
    } else {
      const inputs = step.from.map((id) => done.get(id))
      if (inputs.some((x) => x === undefined)) reason = 'unknown_or_forward_reference'
      else if (inputs.some((x) => !x.ok)) reason = 'depends_on_invalid_step'
      else {
        const licensed = applyRule(step.rule, inputs.map((x) => x.formula))
        if (typeof licensed === 'string') reason = licensed
        else if (!licensed.some((f) => sameFormula(f, step.formula))) reason = 'conclusion_not_licensed'
        else used = new Set(inputs.flatMap((x) => [...x.used]))
      }
    }
    done.set(step.id, { formula: step.formula, ok: reason === null, used })
    steps.push({ id: step.id, rule: step.rule, from: step.from, ref: step.ref, formula: show(step.formula), ok: reason === null, reason })
  }
  const last = derivation.steps.at(-1)
  const lastState = last ? done.get(last.id) : undefined
  let reason = steps.find((s) => !s.ok) ? 'invalid_step' : null
  if (!reason && (!last || !sameFormula(last.formula, derivation.goal))) reason = 'goal_not_reached'
  const valid = reason === null
  const assumptionsUsed = valid ? [...lastState.used].sort() : []
  const confidence = valid ? round(assumptionsUsed.reduce((p, id) => p * ctx.assumptions.get(id).confidence, 1)) : 0
  return { id: derivation.id, goal: show(derivation.goal), goalFormula: derivation.goal, valid, reason, confidence, assumptionsUsed, steps }
}

/** Fixed 6-decimal rounding keeps outputs byte-stable and readable. */
export function round(x) {
  return Math.round(x * 1e6) / 1e6
}

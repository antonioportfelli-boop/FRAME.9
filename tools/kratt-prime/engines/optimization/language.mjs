/**
 * Constraint/objective language for linear and integer-linear problems over a finite box.
 *
 * input = {
 *   variables:   [{ name, lo, hi, type?: 'integer' | 'continuous' }]        // finite bounds required
 *   constraints: ['c1: 2x + 3*y <= 12', { id, expr: 'x - y >= -2' }, { id, terms: { x: 1 }, op: '=', rhs: 3 }]
 *   objectives:  [{ id, sense: 'max' | 'min', expr: '3x + 2y' } | { id, sense, terms, constant? }]  // 0, 1 or 2
 *   search?:     { strategy?: 'best_first' | 'depth_first', branching?: 'most_fractional' | 'first_fractional' }
 * }
 * Numbers are parsed exactly (decimal or 'p/q' strings); exponent notation is rejected.
 * Parsing never evaluates code: a hand-written tokenizer accepts numbers, identifiers, + - * and <= >= =.
 */
import { ZERO, add, mul, neg, sub, ceil, floor, parseRational } from './rational.mjs'

export const LIMITS = Object.freeze({
  maxVariables: 24,
  maxConstraints: 48,
  maxObjectives: 2,
  maxMagnitude: 1_000_000,
  maxExprLength: 512,
  maxNameLength: 32,
  maxDepth: 8,
  maxNodes: 4000,
})
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const OPS = new Set(['<=', '>=', '='])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export class InputError extends Error {}
const fail = (msg) => {
  throw new InputError(msg)
}

/** Copy plain JSON-like data without invoking getters; rejects cycles, accessors, exotic prototypes, oversize. */
export function sanitize(value, depth = 0, budget = { nodes: 0 }) {
  if (++budget.nodes > LIMITS.maxNodes) fail('input_too_large')
  if (depth > LIMITS.maxDepth) fail('input_too_deep')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : fail('non_finite_number')
  if (typeof value !== 'object') fail(`unsupported_type:${typeof value}`)
  const proto = Object.getPrototypeOf(value)
  if (Array.isArray(value)) {
    if (proto !== Array.prototype) fail('exotic_array')
    const out = []
    for (let i = 0; i < value.length; i++) out.push(sanitize(readOwn(value, String(i)), depth + 1, budget))
    return out
  }
  if (proto !== Object.prototype && proto !== null) fail('non_plain_object')
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(`forbidden_key:${key}`)
    out[key] = sanitize(readOwn(value, key), depth + 1, budget)
  }
  return out
}

function readOwn(obj, key) {
  const desc = Object.getOwnPropertyDescriptor(obj, key)
  if (!desc) fail('sparse_or_missing_entry')
  if (!('value' in desc)) fail('accessor_property')
  return desc.value
}

function num(value, what) {
  const r = parseRational(value)
  if (!r) fail(`bad_number:${what}`)
  const bound = BigInt(LIMITS.maxMagnitude)
  if (r.n > bound * r.d || -r.n > bound * r.d) fail(`magnitude_exceeded:${what}`)
  return r
}

function tokenize(src) {
  if (typeof src !== 'string' || src.length === 0 || src.length > LIMITS.maxExprLength) fail('bad_expression')
  const tokens = []
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(<=|>=|==|=|\+|-|\*))/y
  let pos = 0
  while (pos < src.length) {
    if (/^\s+$/.test(src.slice(pos))) break
    re.lastIndex = pos
    const m = re.exec(src)
    if (!m) fail(`unexpected_character_at:${pos}`)
    pos = re.lastIndex
    if (m[1] !== undefined) tokens.push({ t: 'num', v: m[1] })
    else if (m[2] !== undefined) tokens.push({ t: 'id', v: m[2] })
    else tokens.push({ t: 'op', v: m[3] === '==' ? '=' : m[3] })
  }
  return tokens
}

/** Parse "a1 x1 + a2*x2 - 3 ..." into { terms: Map(name -> Rat), constant: Rat }. */
function parseLinear(tokens, varIndex) {
  const terms = new Map()
  let constant = ZERO
  let i = 0
  if (tokens.length === 0) fail('empty_side')
  while (i < tokens.length) {
    let s = 1
    if (tokens[i].t === 'op' && (tokens[i].v === '+' || tokens[i].v === '-')) {
      if (tokens[i].v === '-') s = -1
      i++
    } else if (i > 0) fail('expected_plus_or_minus')
    let coef = null
    if (tokens[i]?.t === 'num') {
      coef = num(tokens[i].v, 'coefficient')
      i++
      if (tokens[i]?.t === 'op' && tokens[i].v === '*') {
        i++
        if (tokens[i]?.t !== 'id') fail('expected_variable_after_star')
      }
    }
    if (tokens[i]?.t === 'id') {
      const name = tokens[i].v
      if (!varIndex.has(name)) fail(`unknown_variable:${name}`)
      const c = mul(coef ?? num(1, 'one'), num(s, 'sign'))
      terms.set(name, add(terms.get(name) ?? ZERO, c))
      i++
    } else if (coef) {
      constant = add(constant, s < 0 ? neg(coef) : coef)
    } else fail('expected_term')
  }
  return { terms, constant }
}

function termsFromObject(obj, varIndex) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail('terms_must_be_object')
  const terms = new Map()
  for (const [name, v] of Object.entries(obj)) {
    if (!varIndex.has(name)) fail(`unknown_variable:${name}`)
    terms.set(name, num(v, `coef:${name}`))
  }
  return terms
}

const dense = (terms, vars) => vars.map((v) => terms.get(v.name) ?? ZERO)

function parseConstraint(raw, idx, vars, varIndex) {
  let id = `c${idx + 1}`
  let src = null
  if (typeof raw === 'string') src = raw
  else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (raw.id !== undefined) {
      if (typeof raw.id !== 'string' || !NAME.test(raw.id) || raw.id.length > LIMITS.maxNameLength) fail('bad_constraint_id')
      id = raw.id
    }
    if (raw.expr !== undefined) src = raw.expr
    else {
      if (!OPS.has(raw.op)) fail(`bad_operator:${id}`)
      return { id, coef: dense(termsFromObject(raw.terms, varIndex), vars), op: raw.op, rhs: num(raw.rhs, `rhs:${id}`) }
    }
  } else fail('bad_constraint')
  if (typeof src !== 'string') fail('bad_constraint_expr')
  const label = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:(.*)$/s.exec(src)
  if (label) {
    if (typeof raw !== 'string') fail('label_only_in_string_form')
    if (label[1].length > LIMITS.maxNameLength) fail('bad_constraint_id')
    id = label[1]
    src = label[2]
  }
  const tokens = tokenize(src)
  const opAt = tokens.findIndex((t) => t.t === 'op' && OPS.has(t.v))
  if (opAt < 0 || tokens.slice(opAt + 1).some((t) => t.t === 'op' && OPS.has(t.v))) fail(`need_exactly_one_comparison:${id}`)
  const lhs = parseLinear(tokens.slice(0, opAt), varIndex)
  const rhs = parseLinear(tokens.slice(opAt + 1), varIndex)
  // move everything to: (lhs.terms - rhs.terms) op (rhs.constant - lhs.constant)
  const terms = new Map(lhs.terms)
  for (const [k, v] of rhs.terms) terms.set(k, sub(terms.get(k) ?? ZERO, v))
  return { id, coef: dense(terms, vars), op: tokens[opAt].v, rhs: sub(rhs.constant, lhs.constant) }
}

function parseObjective(raw, idx, vars, varIndex) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('bad_objective')
  const id = raw.id ?? `f${idx + 1}`
  if (typeof id !== 'string' || !NAME.test(id) || id.length > LIMITS.maxNameLength) fail('bad_objective_id')
  if (raw.sense !== 'max' && raw.sense !== 'min') fail(`bad_sense:${id}`)
  let terms
  let constant = raw.constant === undefined ? ZERO : num(raw.constant, `constant:${id}`)
  if (raw.expr !== undefined) {
    const tokens = tokenize(raw.expr)
    if (tokens.some((t) => t.t === 'op' && OPS.has(t.v))) fail(`objective_has_comparison:${id}`)
    const lin = parseLinear(tokens, varIndex)
    terms = lin.terms
    constant = add(constant, lin.constant)
  } else terms = termsFromObject(raw.terms, varIndex)
  return { id, sense: raw.sense, coef: dense(terms, vars), constant }
}

/** Validate + normalise. Throws InputError (caught by run()) on anything malformed. */
export function parseProblem(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('input_must_be_object')
  const known = new Set(['variables', 'constraints', 'objectives', 'search'])
  for (const k of Object.keys(input)) if (!known.has(k)) fail(`unknown_input_key:${k}`)
  const { variables, constraints = [], objectives = [], search = {} } = input
  if (!Array.isArray(variables) || variables.length === 0 || variables.length > LIMITS.maxVariables) fail('bad_variables')
  if (!Array.isArray(constraints) || constraints.length > LIMITS.maxConstraints) fail('bad_constraints')
  if (!Array.isArray(objectives) || objectives.length > LIMITS.maxObjectives) fail('bad_objectives')
  const varIndex = new Map()
  const vars = variables.map((v, i) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail('bad_variable')
    if (typeof v.name !== 'string' || !NAME.test(v.name) || v.name.length > LIMITS.maxNameLength) fail('bad_variable_name')
    if (varIndex.has(v.name)) fail(`duplicate_variable:${v.name}`)
    const type = v.type ?? 'continuous'
    if (type !== 'integer' && type !== 'continuous') fail(`bad_variable_type:${v.name}`)
    let lo = num(v.lo, `lo:${v.name}`)
    let hi = num(v.hi, `hi:${v.name}`)
    if (type === 'integer') {
      lo = ceil(lo)
      hi = floor(hi)
    }
    varIndex.set(v.name, i)
    return { name: v.name, lo, hi, integer: type === 'integer' }
  })
  const cons = constraints.map((c, i) => parseConstraint(c, i, vars, varIndex))
  const ids = new Set()
  for (const c of cons) {
    if (ids.has(c.id)) fail(`duplicate_constraint_id:${c.id}`)
    ids.add(c.id)
  }
  const objs = objectives.map((o, i) => parseObjective(o, i, vars, varIndex))
  if (objs.length === 2 && objs[0].id === objs[1].id) fail('duplicate_objective_id')
  if (!search || typeof search !== 'object' || Array.isArray(search)) fail('bad_search')
  const strategy = search.strategy ?? 'best_first'
  const branching = search.branching ?? 'most_fractional'
  if (strategy !== 'best_first' && strategy !== 'depth_first') fail('bad_strategy')
  if (branching !== 'most_fractional' && branching !== 'first_fractional') fail('bad_branching')
  return { vars, constraints: cons, objectives: objs, search: { strategy, branching } }
}

/** True when every variable with a non-zero coefficient is integer and coefficients are integral after scaling. */
export function integerValued(coef, vars) {
  return coef.every((c, j) => c.n === 0n || vars[j].integer)
}

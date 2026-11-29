/**
 * Hostile-input boundary. `sanitize` deep-copies an untrusted value into plain
 * JSON data (rejecting accessors, symbols, cycles, exotic prototypes, prototype
 * keys, non-finite numbers and oversize/deep structures). `normalizeRequest`
 * and `normalizeInput` then enforce exact shapes and reference integrity.
 * Every problem throws InputError, which run() maps to `fail_closed`.
 */
import { InputError } from './errors.mjs'
import { parseFormula, RULES } from './logic.mjs'

export const LIMITS = Object.freeze({
  maxNodes: 20000,
  maxDepth: 40,
  maxString: 4096,
  maxArray: 256,
  maxText: 2000,
  hypotheses: 8,
  warrants: 32,
  objectionsPerHypothesis: 64,
  objectionDepth: 6,
  backing: 16,
  sources: 64,
  assumptions: 64,
  premises: 128,
  derivations: 32,
  steps: 128,
  residual: 16,
  maxComputeUnits: 10_000_000,
})

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

const fail = (code) => {
  throw new InputError(code)
}
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

export function sanitize(value) {
  let nodes = 0
  const stack = new Set()
  const walk = (v, depth) => {
    if (++nodes > LIMITS.maxNodes) fail('input_too_large')
    if (depth > LIMITS.maxDepth) fail('input_too_deep')
    if (v === null || typeof v === 'boolean') return v
    if (typeof v === 'number') return Number.isFinite(v) ? v : fail('non_finite_number')
    if (typeof v === 'string') return v.length <= LIMITS.maxString ? v : fail('string_too_long')
    if (typeof v !== 'object') fail('unsupported_type')
    if (stack.has(v)) fail('cyclic_input')
    if (Object.getOwnPropertySymbols(v).length) fail('symbol_keys')
    stack.add(v)
    let out
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype) fail('exotic_array')
      const len = v.length
      if (len > LIMITS.maxArray) fail('array_too_long')
      if (Object.getOwnPropertyNames(v).length !== len + 1) fail('array_extra_keys')
      out = []
      for (let i = 0; i < len; i++) {
        const d = Object.getOwnPropertyDescriptor(v, i)
        if (!d || !('value' in d)) fail('array_hole_or_accessor')
        out.push(walk(d.value, depth + 1))
      }
    } else {
      const proto = Object.getPrototypeOf(v)
      if (proto !== Object.prototype && proto !== null) fail('non_plain_object')
      out = {}
      for (const k of Object.getOwnPropertyNames(v)) {
        if (FORBIDDEN_KEYS.has(k)) fail('forbidden_key')
        const d = Object.getOwnPropertyDescriptor(v, k)
        if (!d || !('value' in d)) fail('accessor_property')
        if (!d.enumerable) fail('hidden_property')
        out[k] = walk(d.value, depth + 1)
      }
    }
    stack.delete(v)
    return out
  }
  return walk(value, 0)
}

function shape(obj, required, optional, code) {
  if (!isPlain(obj)) fail(`${code}_not_object`)
  for (const k of required) if (!Object.hasOwn(obj, k)) fail(`${code}_missing_field`)
  for (const k of Object.keys(obj)) if (!required.includes(k) && !optional.includes(k)) fail(`${code}_unknown_field`)
}
const id = (v, code) => (typeof v === 'string' && ID.test(v) ? v : fail(`${code}_bad_id`))
const text = (v, code) => (typeof v === 'string' && v.trim().length > 0 && v.length <= LIMITS.maxText ? v : fail(`${code}_bad_text`))
const unit = (v, dflt, code) => (v === undefined ? dflt : typeof v === 'number' && v >= 0 && v <= 1 ? v : fail(`${code}_out_of_range`))
function list(v, max, code, { min = 0, optional = true } = {}) {
  if (v === undefined && optional) return []
  if (!Array.isArray(v)) fail(`${code}_not_array`)
  if (v.length < min || v.length > max) fail(`${code}_bad_length`)
  return v
}
function uniqueIds(items, code) {
  const seen = new Set()
  for (const it of items) {
    if (seen.has(it.id)) fail(`${code}_duplicate_id`)
    seen.add(it.id)
  }
  return seen
}

/** Validate the frozen ENGINE-API envelope. Returns { requestId, engine, input, budget, actorId }. */
export function normalizeRequest(req) {
  shape(req, ['requestId', 'engine', 'input', 'budget'], ['actorId', 'humanApproved'], 'request')
  if (typeof req.requestId !== 'string' || !req.requestId || req.requestId.length > 256) fail('request_bad_request_id')
  if (req.engine !== 'reasoning') fail('wrong_engine')
  if (req.actorId !== undefined && (typeof req.actorId !== 'string' || !req.actorId || req.actorId.length > 256)) fail('request_bad_actor_id')
  if (req.humanApproved !== undefined && typeof req.humanApproved !== 'boolean') fail('request_bad_human_approved')
  const b = req.budget
  shape(b, ['computeUnits', 'deadlineMs', 'seed'], [], 'budget')
  for (const k of ['computeUnits', 'deadlineMs']) {
    if (typeof b[k] !== 'number' || !(b[k] > 0) || b[k] > LIMITS.maxComputeUnits) fail('budget_out_of_range')
  }
  if (typeof b.seed !== 'string' || !b.seed || b.seed.length > 256) fail('budget_bad_seed')
  return { requestId: req.requestId, engine: req.engine, input: req.input, budget: b, actorId: req.actorId ?? null }
}

/** Validate and normalize the reasoning-specific `input`. `meter` counts formula nodes. */
export function normalizeInput(raw, meter) {
  shape(raw, ['question', 'hypotheses'], ['sources', 'assumptions', 'premises', 'derivations'], 'input')
  const question = text(raw.question, 'question')

  const sources = list(raw.sources, LIMITS.sources, 'sources').map((s) => {
    shape(s, ['id', 'source', 'locator'], ['quoted'], 'source')
    const out = { id: id(s.id, 'source'), source: text(s.source, 'source'), locator: text(s.locator, 'source') }
    if (s.quoted !== undefined) out.quoted = text(s.quoted, 'source')
    return out
  })
  const sourceIds = uniqueIds(sources, 'sources')
  const sourceRef = (v, code) => (v === undefined ? null : sourceIds.has(v) ? v : fail(`${code}_unknown_source`))

  const assumptions = list(raw.assumptions, LIMITS.assumptions, 'assumptions').map((a) => {
    shape(a, ['id', 'text', 'confidence'], ['formula'], 'assumption')
    const conf = unit(a.confidence, undefined, 'assumption')
    if (conf === 0) fail('assumption_zero_confidence')
    return { id: id(a.id, 'assumption'), text: text(a.text, 'assumption'), confidence: conf, formula: a.formula === undefined ? null : parseFormula(a.formula, meter) }
  })
  const assumptionIds = uniqueIds(assumptions, 'assumptions')

  const premises = list(raw.premises, LIMITS.premises, 'premises').map((p) => {
    shape(p, ['id', 'formula'], ['text', 'source'], 'premise')
    return { id: id(p.id, 'premise'), formula: parseFormula(p.formula, meter), text: p.text === undefined ? null : text(p.text, 'premise'), source: sourceRef(p.source, 'premise') }
  })
  uniqueIds(premises, 'premises')

  const derivations = list(raw.derivations, LIMITS.derivations, 'derivations').map((d) => {
    shape(d, ['id', 'goal', 'steps'], [], 'derivation')
    const steps = list(d.steps, LIMITS.steps, 'steps', { min: 1, optional: false }).map((s) => {
      if (!isPlain(s) || !RULES.includes(s.rule)) fail('step_unknown_rule')
      const leaf = s.rule === 'premise' || s.rule === 'assumption'
      shape(s, leaf ? ['id', 'rule', 'ref', 'formula'] : ['id', 'rule', 'from', 'formula'], [], 'step')
      const from = leaf ? [] : list(s.from, 3, 'step_from', { min: 1, optional: false }).map((r) => id(r, 'step_from'))
      return { id: id(s.id, 'step'), rule: s.rule, from, ref: leaf ? id(s.ref, 'step_ref') : null, formula: parseFormula(s.formula, meter) }
    })
    uniqueIds(steps, 'steps')
    return { id: id(d.id, 'derivation'), goal: parseFormula(d.goal, meter), steps }
  })
  const derivationIds = uniqueIds(derivations, 'derivations')

  const hypotheses = list(raw.hypotheses, LIMITS.hypotheses, 'hypotheses', { min: 1, optional: false }).map((h) =>
    normalizeHypothesis(h, { sourceRef, assumptionIds, derivationIds, meter }),
  )
  uniqueIds(hypotheses, 'hypotheses')
  return { question, sources, assumptions, premises, derivations, hypotheses }
}

function normalizeNodeCommon(n, code, refs) {
  const backing = list(n.backing, LIMITS.backing, `${code}_backing`).map((b) => {
    shape(b, ['text'], ['source'], 'backing')
    return { text: text(b.text, 'backing'), source: refs.sourceRef(b.source, 'backing') }
  })
  const assumptions = list(n.assumptions, LIMITS.assumptions, `${code}_assumptions`).map((a) =>
    refs.assumptionIds.has(a) ? a : fail(`${code}_unknown_assumption`),
  )
  if (new Set(assumptions).size !== assumptions.length) fail(`${code}_duplicate_assumption`)
  const derivation = n.derivation === undefined ? null : refs.derivationIds.has(n.derivation) ? n.derivation : fail(`${code}_unknown_derivation`)
  return { id: id(n.id, code), text: text(n.text, code), weight: unit(n.weight, 0.5, code), backing, assumptions, derivation }
}

const NODE_FIELDS = ['weight', 'backing', 'assumptions', 'derivation']

function normalizeHypothesis(h, refs) {
  shape(h, ['id', 'claim', 'warrants'], ['objections', 'residualUncertainty'], 'hypothesis')
  shape(h.claim, ['text'], ['formula'], 'claim')
  const claim = { text: text(h.claim.text, 'claim'), formula: h.claim.formula === undefined ? null : parseFormula(h.claim.formula, refs.meter) }
  const warrants = list(h.warrants, LIMITS.warrants, 'warrants', { optional: false }).map((w) => {
    shape(w, ['id', 'text'], NODE_FIELDS, 'warrant')
    return normalizeNodeCommon(w, 'warrant', refs)
  })
  const warrantIds = new Set(warrants.map((w) => w.id))
  let count = 0
  const objection = (o, depth, topLevel) => {
    if (++count > LIMITS.objectionsPerHypothesis) fail('objections_too_many')
    if (depth > LIMITS.objectionDepth) fail('objections_too_deep')
    shape(o, ['id', 'text', ...(topLevel ? ['kind'] : [])], [...NODE_FIELDS, 'objections', ...(topLevel ? ['target'] : [])], 'objection')
    const node = normalizeNodeCommon(o, 'objection', refs)
    let kind = 'counter'
    let target = null
    if (topLevel) {
      if (o.kind === 'rebuttal') {
        if (o.target !== undefined && o.target !== 'claim') fail('rebuttal_bad_target')
        kind = 'rebuttal'
        target = 'claim'
      } else if (o.kind === 'undercutter') {
        if (!warrantIds.has(o.target)) fail('undercutter_unknown_target')
        kind = 'undercutter'
        target = o.target
      } else fail('objection_bad_kind')
    }
    const children = list(o.objections, LIMITS.objectionsPerHypothesis, 'objection_children').map((c) => objection(c, depth + 1, false))
    return { ...node, kind, target, objections: children }
  }
  const objections = list(h.objections, LIMITS.objectionsPerHypothesis, 'objections').map((o) => objection(o, 1, true))
  const nodeIds = []
  const collect = (o) => {
    nodeIds.push({ id: o.id })
    o.objections.forEach(collect)
  }
  objections.forEach(collect)
  uniqueIds([...warrants, ...nodeIds], 'hypothesis_nodes')
  const residualUncertainty = list(h.residualUncertainty, LIMITS.residual, 'residual').map((r) => text(r, 'residual'))
  return { id: id(h.id, 'hypothesis'), claim, warrants, objections, residualUncertainty }
}

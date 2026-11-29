/**
 * KRATT_PRIME optimization engine (offline library, BUILD-25K L06).
 * run(request) -> frozen result per ENGINE-API.md. Never throws, fails closed, operational:false,
 * deterministic on budget.seed, respects a logical compute-unit/tick budget (budget.mjs).
 */
import { ENGINE_API_VERSION, canonicalize, sha256Hex, provenanceDigest, failClosed } from './api.mjs'
import { parseProblem, sanitize, InputError } from './language.mjs'
import { createMeter } from './budget.mjs'
import { branchAndBound, seededRng, objectiveValue } from './search.mjs'
import { paretoFront, describeStep } from './pareto.mjs'
import { checkSolution, checkTree } from './certificate.mjs'
import { ZERO, add, neg, toString, toNumber } from './rational.mjs'

export const ENGINE = 'optimization'
export const MAX_COMPUTE_UNITS = 5_000_000
const REQUEST_KEYS = new Set(['requestId', 'engine', 'input', 'budget', 'actorId', 'humanApproved'])

export const CITATIONS = Object.freeze([
  { id: 'dantzig1963', source: 'Dantzig, G. B. (1963). Linear Programming and Extensions. Princeton University Press.', locator: 'ch. 5-7 (simplex method, two-phase start)' },
  { id: 'bland1977', source: "Bland, R. G. (1977). New finite pivoting rules for the simplex method. Mathematics of Operations Research 2(2):103-107.", locator: 'smallest-subscript rule (anti-cycling)' },
  { id: 'landdoig1960', source: 'Land, A. H. & Doig, A. G. (1960). An automatic method of solving discrete programming problems. Econometrica 28(3):497-520.', locator: 'branch-and-bound' },
  { id: 'farkas1902', source: 'Farkas, J. (1902). Theorie der einfachen Ungleichungen. Journal fuer die reine und angewandte Mathematik 124:1-27.', locator: "Farkas' lemma (infeasibility certificate)" },
  { id: 'haimes1971', source: 'Haimes, Y. Y., Lasdon, L. S. & Wismer, D. A. (1971). On a bicriterion formulation of the problems of integrated system identification and system optimization. IEEE Trans. Systems, Man, and Cybernetics SMC-1(3):296-297.', locator: 'epsilon-constraint method (Pareto front)' },
])

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

function validateEnvelope(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new InputError('request_must_be_object')
  for (const k of Object.keys(req)) if (!REQUEST_KEYS.has(k)) throw new InputError(`unknown_request_key:${k}`)
  if (typeof req.requestId !== 'string' || req.requestId.length === 0 || req.requestId.length > 200) throw new InputError('bad_request_id')
  if (req.engine !== ENGINE) throw new InputError('wrong_engine')
  const b = req.budget
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new InputError('missing_budget')
  if (typeof b.computeUnits !== 'number' || !(b.computeUnits > 0)) throw new InputError('bad_compute_units')
  if (b.computeUnits > MAX_COMPUTE_UNITS) throw new InputError('compute_units_over_engine_cap')
  if (typeof b.deadlineMs !== 'number' || !(b.deadlineMs > 0) || b.deadlineMs > MAX_COMPUTE_UNITS) throw new InputError('bad_deadline_ms')
  if (typeof b.seed !== 'string' || b.seed.length > 256) throw new InputError('bad_seed')
  for (const k of Object.keys(b)) if (!['computeUnits', 'deadlineMs', 'seed'].includes(k)) throw new InputError(`unknown_budget_key:${k}`)
  if (req.actorId !== undefined && typeof req.actorId !== 'string') throw new InputError('bad_actor_id')
  if (req.humanApproved !== undefined && typeof req.humanApproved !== 'boolean') throw new InputError('bad_human_approved')
}

const valuesOf = (problem, x) => Object.fromEntries(problem.vars.map((v, j) => [v.name, toString(x[j])]))
const objOut = (o, x) => {
  const v = objectiveValue(o.coef, o.constant, x)
  return { id: o.id, sense: o.sense, value: toString(v), approx: toNumber(v) }
}
const maxForm = (o) => (o.sense === 'max' ? o.coef : o.coef.map(neg))
/** internal max-form value -> user objective value */
const userValue = (o, v) => toNumber(add(o.sense === 'max' ? v : neg(v), o.constant))

function solve(problem, meter, rng) {
  const objs = problem.objectives
  const mode = objs.length === 0 ? 'feasibility' : objs.length === 1 ? 'single' : 'pareto'
  const statements = []
  const out = { mode, search: problem.search }
  if (mode === 'pareto') {
    const r = paretoFront(problem, maxForm(objs[0]), maxForm(objs[1]), meter, rng)
    if (r.status === 'unsupported') throw new InputError(r.reason)
    out.objectives = objs.map((o) => ({ id: o.id, sense: o.sense }))
    out.step = describeStep(maxForm(objs[1]))
    out.front = r.points.map((p) => {
      const chk = checkSolution(problem, p.x)
      if (!chk.ok) throw new Error(`front_point_failed_check:${chk.reason}`)
      return { values: valuesOf(problem, p.x), objectives: objs.map((o) => objOut(o, p.x)) }
    })
    statements.push(`pareto: ${out.front.length} non-dominated point(s), each exactly re-checked feasible`)
    if (r.status === 'infeasible') return certifyInfeasible(problem, r.firstTree, out, statements)
    out.outcome = r.status === 'complete' ? 'front_complete' : 'budget_exhausted'
    if (r.status === 'complete') statements.push('front complete: epsilon-constraint step proved no further non-dominated point')
    else statements.push(`front partial: ${r.reason ?? 'compute budget exhausted'}; not claimed complete`)
    return { out, statements, ok: r.status === 'complete' }
  }
  const c = mode === 'single' ? maxForm(objs[0]) : problem.vars.map(() => ZERO)
  const r = branchAndBound(problem, c, [], meter, rng, { firstFeasible: mode === 'feasibility' })
  out.nodesRecorded = r.tree.nodes.length
  if (r.status === 'infeasible') return certifyInfeasible(problem, r.tree, out, statements)
  if (r.incumbent) {
    const chk = checkSolution(problem, r.incumbent.x)
    if (!chk.ok) throw new Error(`incumbent_failed_check:${chk.reason}`)
    statements.push('incumbent exactly re-checked against bounds, integrality and every constraint')
  }
  const sol = r.incumbent ? { values: valuesOf(problem, r.incumbent.x), objectives: objs.map((o) => objOut(o, r.incumbent.x)), foundAtNode: r.incumbent.nodeId } : null
  if (r.status === 'optimal') {
    out.outcome = mode === 'single' ? 'optimal' : 'feasible'
    out.solution = sol
    statements.push(mode === 'single' ? 'optimum proven: every open branch closed by integrality, bound or infeasibility' : 'feasible point found')
    return { out, statements, ok: true }
  }
  out.outcome = 'budget_exhausted'
  out.optimalityProven = false
  out.bestSoFar = sol
  out.openNodes = r.openCount
  if (mode === 'single') {
    out.bestBound = r.bound === null ? null : userValue(objs[0], r.bound)
    statements.push(`budget exhausted with ${r.openCount} open node(s); best-so-far is NOT a proven optimum`)
  } else statements.push('budget exhausted before a feasible point was proven or refuted')
  return { out, statements, ok: false }
}

function certifyInfeasible(problem, tree, out, statements) {
  const v = checkTree(problem, tree)
  if (!v.ok) throw new Error(`certificate_unverified:${v.reason}`)
  out.outcome = 'infeasible'
  out.certificate = { type: 'branch_and_bound_tree', verified: true, verifier: v.reason, leaves: v.leaves, nodes: tree.nodes }
  statements.push(`infeasible: certificate tree with ${v.leaves} leaf/leaves, each closed by a Farkas multiplier vector or an empty domain; independently re-verified`)
  return { out, statements, ok: false }
}

export function run(request) {
  try {
    const req = sanitize(request)
    validateEnvelope(req)
    const problem = parseProblem(req.input)
    const { seed } = req.budget
    const meter = createMeter(req.budget)
    const rng = seededRng(seed)
    const { out, statements, ok } = solve(problem, meter, rng)
    const accounting = meter.snapshot()
    const problemDigest = sha256Hex(canonicalize(req.input))
    const output = { kind: 'kratt-optimization/v1', problemDigest, ...out, accounting: { ...accounting, ledgerDigest: sha256Hex(canonicalize({ seed, problemDigest, accounting })) } }
    const art = (name, v) => ({ name, sha256: sha256Hex(canonicalize(v ?? null)) })
    const artifacts = [art('solution', output.solution ?? output.bestSoFar ?? output.front), art('certificate', output.certificate), art('accounting', accounting)]
    let uncertainty
    if (out.outcome === 'budget_exhausted' && out.mode === 'single' && out.bestBound !== null) {
      const lo = out.bestSoFar ? out.bestSoFar.objectives[0].approx : null
      const [a, b] = problem.objectives[0].sense === 'max' ? [lo, out.bestBound] : [out.bestBound, lo]
      uncertainty = { kind: 'interval', notes: ['optimum lies between best-so-far and best open LP bound (null side = unknown)'], bounds: { lo: a, hi: b, unit: `objective:${problem.objectives[0].id}` } }
    } else if (out.outcome === 'budget_exhausted') {
      uncertainty = { kind: 'qualitative', notes: [`search incomplete: ${accounting.exhaustedBy ?? 'front_point_cap'}`] }
    } else {
      uncertainty = { kind: 'none', notes: ['exact rational arithmetic; result proven by exhaustive branch-and-bound / certificate'] }
    }
    const result = {
      operational: false,
      status: ok ? 'ok' : 'reject',
      output,
      evidence: { kind: 'optimization_search', statements: [...statements, `compute: ${accounting.computeUnitsUsed}/${accounting.effectiveTickLimit} ticks (${accounting.pivots} pivots, ${accounting.nodes} nodes)`], digests: [problemDigest, output.accounting.ledgerDigest], artifacts },
      uncertainty,
      citations: CITATIONS.map((c) => ({ ...c })),
      provenanceDigest: provenanceDigest({ requestId: req.requestId, engine: ENGINE, seed, input: req.input, output }),
      computeUnitsUsed: accounting.computeUnitsUsed,
      repro: { seed, apiVersion: ENGINE_API_VERSION },
      independentCriticism: ['not_run'],
    }
    return deepFreeze(result)
  } catch (err) {
    try {
      return failClosed(err instanceof InputError ? err.message : `internal:${String(err?.message ?? 'error').slice(0, 120)}`)
    } catch {
      return failClosed('internal')
    }
  }
}

/**
 * Equal-budget accounting: run several requests under the *same* computeUnits/deadlineMs and return a
 * ledger a caller (e.g. a competition harness) can compare fairly. Never throws.
 */
export function runEqualBudget(args) {
  try {
    if (!args || typeof args !== 'object') return failClosed('bad_arguments')
    const { requests, computeUnits, deadlineMs } = args
    if (!Array.isArray(requests) || requests.length === 0 || requests.length > 8) return failClosed('bad_requests')
    if (typeof computeUnits !== 'number' || !(computeUnits > 0) || computeUnits > MAX_COMPUTE_UNITS) return failClosed('bad_compute_units')
    const dl = deadlineMs ?? computeUnits
    const entries = requests.map((r) => {
      let res
      try {
        const budget = r && typeof r === 'object' && r.budget && typeof r.budget === 'object' ? r.budget : {}
        res = run({ ...r, budget: { seed: budget.seed, computeUnits, deadlineMs: dl } })
      } catch {
        res = failClosed('bad_request')
      }
      const acc = res.output?.accounting ?? null
      return {
        requestId: typeof r?.requestId === 'string' ? r.requestId : null,
        status: res.status,
        outcome: res.output?.outcome ?? null,
        computeUnitsBudget: acc ? acc.computeUnitsBudget : null,
        computeUnitsUsed: res.computeUnitsUsed,
        objectives: (res.output?.solution ?? res.output?.bestSoFar)?.objectives ?? null,
        provenanceDigest: res.provenanceDigest,
      }
    })
    const valid = entries.filter((e) => e.status !== 'fail_closed')
    const fair = valid.length === entries.length && valid.every((e) => e.computeUnitsBudget === Math.floor(computeUnits) && e.computeUnitsUsed <= e.computeUnitsBudget)
    const ledger = { apiVersion: ENGINE_API_VERSION, computeUnits: Math.floor(computeUnits), deadlineMs: Math.floor(dl), entries, fair }
    return deepFreeze({ ...ledger, ledgerDigest: sha256Hex(canonicalize(ledger)) })
  } catch {
    return failClosed('equal_budget_internal')
  }
}

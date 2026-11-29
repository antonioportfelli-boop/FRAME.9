/**
 * Exact two-objective Pareto front (epsilon-constraint, Haimes et al. 1971) for integer-valued f2.
 * Both objectives are handled in maximisation form. Loop:
 *   1. a = max f1  s.t. f2 >= t
 *   2. b = max f2  s.t. f1 >= a, f2 >= t       -> (a, b) is non-dominated
 *   3. t = b + step, where step = 1 / lcm(denominators of f2) makes "f2 > b" exact on integer points.
 * Stops when step 1 is infeasible (front complete) or the meter refuses (partial front, reported as such).
 */
import { add, rat, lcm, toString } from './rational.mjs'
import { branchAndBound } from './search.mjs'
import { integerValued } from './language.mjs'

export const MAX_FRONT_POINTS = 64

export function paretoFront(problem, c1, c2, meter, rng) {
  if (!integerValued(c2, problem.vars)) return { status: 'unsupported', reason: 'pareto_second_objective_must_use_only_integer_variables' }
  const scale = c2.reduce((s, v) => (v.n === 0n ? s : lcm(s, v.d)), 1n)
  const step = rat(1n, scale)
  const points = []
  let floorRow = null
  let firstTree = null
  for (;;) {
    if (points.length >= MAX_FRONT_POINTS) return { status: 'budget', points, reason: 'front_point_cap', firstTree }
    const extra = floorRow ? [floorRow] : []
    const a = branchAndBound(problem, c1, extra, meter, rng)
    if (!firstTree) firstTree = a.tree
    if (a.status === 'budget') return { status: 'budget', points, firstTree }
    if (a.status === 'infeasible') return { status: points.length ? 'complete' : 'infeasible', points, firstTree }
    const lock = { id: '__pareto_f1_floor', coef: c1, op: '>=', rhs: a.incumbent.value }
    const b = branchAndBound(problem, c2, [...extra, lock], meter, rng)
    if (b.status !== 'optimal') return { status: 'budget', points, firstTree }
    points.push({ x: b.incumbent.x, f1: a.incumbent.value, f2: b.incumbent.value })
    floorRow = { id: '__pareto_f2_floor', coef: c2, op: '>=', rhs: add(b.incumbent.value, step) }
  }
}

export const describeStep = (c2) => toString(rat(1n, c2.reduce((s, v) => (v.n === 0n ? s : lcm(s, v.d)), 1n)))

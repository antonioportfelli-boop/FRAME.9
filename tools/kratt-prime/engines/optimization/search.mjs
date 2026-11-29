/**
 * Branch-and-bound over integer variables with exact LP relaxations (simplex.mjs).
 * - strategy 'best_first' (highest parent LP bound, then lowest node id) or 'depth_first'.
 * - branching 'most_fractional' or 'first_fractional'; ties are broken by a PRNG seeded from budget.seed.
 * - every node charges one compute unit; LP pivots charge one each. Out of budget => status 'budget'
 *   with the incumbent (best-so-far) and the best remaining bound, never a claimed optimum.
 * The explored tree is recorded so infeasibility can be certified by certificate.checkTree().
 */
import { add, mul, sub, cmp, isInt, floor, ceil, toString, rat, max } from './rational.mjs'
import { solveLP } from './simplex.mjs'
import { sha256Hex } from './api.mjs'

export function seededRng(seed) {
  let a = parseInt(sha256Hex(`kratt-opt:${seed}`).slice(0, 8), 16) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const HALF = rat(1, 2)
const fracDist = (v) => {
  const f = sub(v, floor(v))
  const d = sub(f, HALF)
  return d.n < 0n ? rat(-d.n, d.d) : d // smaller = closer to .5 = more fractional
}

export function branchAndBound(problem, c, extraRows, meter, rng, opts = {}) {
  const { vars, constraints, search } = problem
  const rowsMeta = [...constraints, ...extraRows]
  const rows = rowsMeta.map((r) => ({ coef: r.coef, op: r.op, rhs: r.rhs }))
  const nodes = []
  let nextId = 0
  const mk = (parent, lo, hi, branch, depth, parentBound) => {
    const rec = { id: nextId++, parent, depth, branch, outcome: 'open', lpBound: parentBound === null ? null : toString(parentBound) }
    nodes.push(rec)
    return { rec, lo, hi, parentBound }
  }
  const open = [mk(null, vars.map((v) => v.lo), vars.map((v) => v.hi), null, 0, null)]
  let incumbent = null
  let status = 'complete'
  const better = (v) => incumbent === null || cmp(v, incumbent.value) > 0

  while (open.length) {
    let idx = open.length - 1
    if (search.strategy === 'best_first') {
      idx = 0
      for (let i = 1; i < open.length; i++) {
        const a = open[i].parentBound
        const b = open[idx].parentBound
        if (a !== null && b !== null && cmp(a, b) > 0) idx = i
      }
    }
    const node = open[idx]
    if (node.parentBound !== null && !better(node.parentBound)) {
      open.splice(idx, 1)
      node.rec.outcome = 'pruned_bound'
      continue
    }
    if (node.lo.some((l, j) => cmp(l, node.hi[j]) > 0)) {
      open.splice(idx, 1)
      node.rec.outcome = 'empty_domain'
      continue
    }
    if (!meter.charge('node')) {
      status = 'budget'
      break
    }
    const lp = solveLP({ lo: node.lo, hi: node.hi, rows, c }, meter)
    if (lp.status === 'budget') {
      status = 'budget'
      break
    }
    open.splice(idx, 1)
    if (lp.status === 'infeasible') {
      node.rec.outcome = 'infeasible'
      const multipliers = {}
      lp.multipliers.forEach((m, i) => {
        if (m.n !== 0n) multipliers[rowsMeta[i].id] = toString(m)
      })
      node.rec.certificate = { type: 'farkas', multipliers }
      continue
    }
    node.rec.lpValue = toString(lp.value)
    if (!better(lp.value)) {
      node.rec.outcome = 'pruned_bound'
      continue
    }
    const cands = []
    lp.x.forEach((v, j) => {
      if (vars[j].integer && !isInt(v)) cands.push(j)
    })
    if (cands.length === 0) {
      node.rec.outcome = 'integral'
      incumbent = { x: lp.x, value: lp.value, nodeId: node.rec.id }
      if (opts.firstFeasible) break
      continue
    }
    let pick = cands
    if (search.branching === 'most_fractional') {
      let best = null
      for (const j of cands) {
        const d = fracDist(lp.x[j])
        const k = best === null ? -1 : cmp(d, best)
        if (k < 0) [best, pick] = [d, [j]]
        else if (k === 0) pick.push(j)
      }
    } else pick = [cands[0]]
    const j = pick[Math.floor(rng() * pick.length) % pick.length]
    const k = floor(lp.x[j])
    node.rec.outcome = 'branched'
    const down = mk(node.rec.id, node.lo, node.hi.map((v, i) => (i === j ? k : v)), { var: vars[j].name, op: '<=', value: toString(k) }, node.rec.depth + 1, lp.value)
    const up = mk(node.rec.id, node.lo.map((v, i) => (i === j ? ceil(lp.x[j]) : v)), node.hi, { var: vars[j].name, op: '>=', value: toString(ceil(lp.x[j])) }, node.rec.depth + 1, lp.value)
    // depth-first pops from the end: the seed decides which child is explored first
    if (rng() < 0.5) open.push(down, up)
    else open.push(up, down)
  }
  let bound = incumbent ? incumbent.value : null
  if (status === 'budget') {
    for (const o of open) {
      if (o.parentBound === null) {
        bound = null
        break
      }
      bound = bound === null ? o.parentBound : max(bound, o.parentBound)
    }
  }
  const result = status === 'budget' ? 'budget' : incumbent ? 'optimal' : 'infeasible'
  return { status: result, incumbent, bound, tree: { nodes }, openCount: open.length }
}

export const objectiveValue = (coef, constant, x) => coef.reduce((s, a, j) => add(s, mul(a, x[j])), constant)

/**
 * Exact two-phase primal simplex (dense tableau, BigInt rationals, Bland's rule => no cycling).
 * Maximises c.x subject to rows (coef.x op rhs) and lo <= x <= hi (finite box).
 * Every pivot charges one compute unit; if the meter refuses, returns { status: 'budget' }.
 * On infeasibility it returns Farkas multipliers for the user rows, read off the phase-1 duals:
 *   m_i >= 0 on '>=' rows, m_i <= 0 on '<=' rows, free on '=' rows, such that
 *   (sum_i m_i a_i) . x >= sum_i m_i b_i is implied by the rows but impossible inside the box.
 */
import { ZERO, ONE, add, sub, mul, div, neg, sign, cmp, isZero } from './rational.mjs'

export function solveLP({ lo, hi, rows, c }, meter) {
  const n = lo.length
  const all = [...rows]
  for (let j = 0; j < n; j++) {
    const coef = lo.map((_, k) => (k === j ? ONE : ZERO))
    all.push({ coef, op: '<=', rhs: hi[j], bound: true })
  }
  const m = all.length
  const sigma = []
  const normRows = all.map((r) => {
    let rhs = sub(r.rhs, r.coef.reduce((s, a, j) => add(s, mul(a, lo[j])), ZERO))
    let coef = r.coef
    let op = r.op
    let s = 1
    if (sign(rhs) < 0) {
      s = -1
      rhs = neg(rhs)
      coef = coef.map(neg)
      op = op === '<=' ? '>=' : op === '>=' ? '<=' : '='
    }
    sigma.push(s)
    return { coef, op, rhs }
  })
  const slackOf = []
  let cols = n
  for (const r of normRows) slackOf.push(r.op === '=' ? -1 : cols++)
  const artStart = cols
  cols += m
  const T = normRows.map((r, i) => {
    const row = new Array(cols + 1).fill(ZERO)
    r.coef.forEach((a, j) => (row[j] = a))
    if (slackOf[i] >= 0) row[slackOf[i]] = r.op === '<=' ? ONE : neg(ONE)
    row[artStart + i] = ONE
    row[cols] = r.rhs
    return row
  })
  const basis = normRows.map((_, i) => artStart + i)

  const reduced = (cost) => {
    const r = new Array(cols).fill(ZERO)
    for (let j = 0; j < cols; j++) {
      let v = cost[j]
      for (let i = 0; i < m; i++) if (!isZero(T[i][j]) && !isZero(cost[basis[i]])) v = sub(v, mul(cost[basis[i]], T[i][j]))
      r[j] = v
    }
    return r
  }
  const pivot = (pr, pc) => {
    const p = T[pr][pc]
    T[pr] = T[pr].map((v) => div(v, p))
    for (let i = 0; i < m; i++) {
      if (i === pr || isZero(T[i][pc])) continue
      const f = T[i][pc]
      T[i] = T[i].map((v, j) => sub(v, mul(f, T[pr][j])))
    }
    basis[pr] = pc
  }
  /** Minimise cost; entering columns restricted to j < limitCol. Returns false if out of budget. */
  const optimise = (cost, limitCol) => {
    for (;;) {
      const r = reduced(cost)
      let pc = -1
      for (let j = 0; j < limitCol; j++) if (sign(r[j]) < 0) { pc = j; break }
      if (pc < 0) return true
      let pr = -1
      let best = null
      for (let i = 0; i < m; i++) {
        if (sign(T[i][pc]) <= 0) continue
        const ratio = div(T[i][cols], T[i][pc])
        const k = best === null ? -1 : cmp(ratio, best)
        if (k < 0 || (k === 0 && basis[i] < basis[pr])) [pr, best] = [i, ratio]
      }
      if (pr < 0) return true // unbounded direction: impossible inside a finite box, treated as done
      if (!meter.charge('pivot')) return false
      pivot(pr, pc)
    }
  }

  const phase1 = new Array(cols).fill(ZERO).map((_, j) => (j >= artStart ? ONE : ZERO))
  if (!optimise(phase1, artStart)) return { status: 'budget' }
  const w = basis.reduce((s, b, i) => (b >= artStart ? add(s, T[i][cols]) : s), ZERO)
  if (sign(w) > 0) {
    const r = reduced(phase1)
    const y = normRows.map((_, i) => sub(ONE, r[artStart + i]))
    const multipliers = rows.map((_, i) => (sigma[i] < 0 ? neg(y[i]) : y[i]))
    return { status: 'infeasible', multipliers }
  }
  // drive zero-valued artificials out of the basis where possible
  for (let i = 0; i < m; i++) {
    if (basis[i] < artStart) continue
    const j = T[i].findIndex((v, k) => k < artStart && !isZero(v))
    if (j >= 0) {
      if (!meter.charge('pivot')) return { status: 'budget' }
      pivot(i, j)
    }
  }
  const phase2 = new Array(cols).fill(ZERO)
  c.forEach((v, j) => (phase2[j] = neg(v)))
  if (!optimise(phase2, artStart)) return { status: 'budget' }
  const xs = lo.map(() => ZERO)
  basis.forEach((b, i) => {
    if (b < n) xs[b] = T[i][cols]
  })
  const x = xs.map((v, j) => add(v, lo[j]))
  const value = c.reduce((s, cj, j) => add(s, mul(cj, x[j])), ZERO)
  return { status: 'optimal', x, value }
}

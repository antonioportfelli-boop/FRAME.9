import { mathError } from './errors.mjs'
import { ONE, ZERO, bitLength, maxR } from './rational.mjs'

/**
 * Solve A·x = b for a small dense square system by Gauss–Jordan elimination
 * over exact rationals (pivot = first non-zero entry in the column; with exact
 * arithmetic pivot size does not affect accuracy). After solving, the residual
 * r = A·x − b is recomputed from the ORIGINAL A and b and must be identically
 * zero; anything else fails closed as `math:residual_check_failed`.
 * A singular matrix fails closed as `math:singular_matrix` (determinant 0).
 */
export const MAX_DIM = 12

export function solveLinear(A, b, meter) {
  const n = A.length
  const M = A.map((row, i) => [...row, b[i]])
  let det = ONE
  const cost = (r) => 1 + ((bitLength(r.n) + bitLength(r.d)) >> 8)
  for (let col = 0; col < n; col++) {
    let piv = -1
    for (let r = col; r < n; r++) {
      meter.tick(1)
      if (!M[r][col].isZero()) {
        piv = r
        break
      }
    }
    if (piv < 0) throw mathError('singular_matrix', `no pivot in column ${col}`)
    if (piv !== col) {
      ;[M[piv], M[col]] = [M[col], M[piv]]
      det = det.neg()
    }
    const p = M[col][col]
    det = det.mul(p)
    for (let c = col; c <= n; c++) {
      meter.tick(cost(M[col][c]))
      M[col][c] = M[col][c].div(p)
    }
    for (let r = 0; r < n; r++) {
      const f = M[r][col]
      if (r === col || f.isZero()) continue
      for (let c = col; c <= n; c++) {
        meter.tick(cost(M[r][c]) + cost(M[col][c]))
        M[r][c] = M[r][c].sub(f.mul(M[col][c]))
      }
    }
  }
  const x = M.map((row) => row[n])
  const residual = A.map((row, i) => {
    meter.tick(n)
    return row.reduce((acc, a, j) => acc.add(a.mul(x[j])), ZERO).sub(b[i])
  })
  const residualMaxAbs = residual.reduce((m, r) => maxR(m, r.abs()), ZERO)
  return { x, determinant: det, residual, residualMaxAbs }
}

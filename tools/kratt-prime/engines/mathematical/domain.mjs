import { mathError } from './errors.mjs'
import { Interval } from './interval.mjs'
import { bitLength } from './rational.mjs'
import { DIMENSIONLESS, divDims, equalDims, formatUnit, isDimensionless, mulDims, powDims } from './units.mjs'

/**
 * Numeric domains share one evaluator. `rationalOps` is exact; `intervalOps`
 * carries uncertainty. `quantityDomain` wraps either one with unit tags and
 * charges the tick meter for every operation.
 */
const MAX_EXPONENT = 4096n

const sizeCost = (r) => (bitLength(r.n) + bitLength(r.d)) >> 8

export function rationalOps() {
  return {
    kind: 'exact',
    lit: (r) => r,
    add: (a, b) => a.add(b),
    sub: (a, b) => a.sub(b),
    mul: (a, b) => a.mul(b),
    div: (a, b) => a.div(b),
    neg: (a) => a.neg(),
    pow: (a, k) => a.pow(k),
    integerOf(a) {
      if (!a.isInteger()) throw mathError('non_integer_exponent', `${a}`)
      return a.n
    },
    cost: (a) => 1 + sizeCost(a),
  }
}

export function intervalOps() {
  return {
    kind: 'interval',
    lit: (r) => Interval.point(r),
    add: (a, b) => a.add(b),
    sub: (a, b) => a.sub(b),
    mul: (a, b) => a.mul(b),
    div: (a, b) => a.div(b),
    neg: (a) => a.neg(),
    pow: (a, k) => a.pow(k),
    integerOf(a) {
      if (!a.isPoint() || !a.lo.isInteger()) throw mathError('non_integer_exponent', 'exponent must be an exact integer')
      return a.lo.n
    },
    cost: (a) => 2 + sizeCost(a.lo) + sizeCost(a.hi),
  }
}

export function quantityDomain(inner, meter) {
  const charge = (...qs) => meter.tick(qs.reduce((s, q) => s + inner.cost(q.v), 0))
  const sameUnit = (a, b, op) => {
    if (!equalDims(a.dim, b.dim)) throw mathError('unit_mismatch', `${formatUnit(a.dim)} ${op} ${formatUnit(b.dim)}`)
  }
  return {
    inner,
    quantity: (v, dim = DIMENSIONLESS) => ({ v, dim }),
    lit: (r) => ({ v: inner.lit(r), dim: DIMENSIONLESS }),
    add(a, b) {
      charge(a, b)
      sameUnit(a, b, '+')
      return { v: inner.add(a.v, b.v), dim: a.dim }
    },
    sub(a, b) {
      charge(a, b)
      sameUnit(a, b, '-')
      return { v: inner.sub(a.v, b.v), dim: a.dim }
    },
    mul(a, b) {
      charge(a, b)
      return { v: inner.mul(a.v, b.v), dim: mulDims(a.dim, b.dim) }
    },
    div(a, b) {
      charge(a, b)
      return { v: inner.div(a.v, b.v), dim: divDims(a.dim, b.dim) }
    },
    neg(a) {
      charge(a)
      return { v: inner.neg(a.v), dim: a.dim }
    },
    pow(a, b) {
      charge(a, b)
      if (!isDimensionless(b.dim)) throw mathError('unit_mismatch', 'exponent must be dimensionless')
      const k = inner.integerOf(b.v)
      if (k > MAX_EXPONENT || k < -MAX_EXPONENT) throw mathError('overflow', 'exponent magnitude')
      meter.tick(inner.cost(a.v) * bitLength(k))
      return { v: inner.pow(a.v, k), dim: powDims(a.dim, Number(k)) }
    },
  }
}

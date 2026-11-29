import { inputError, mathError } from './errors.mjs'
import { ONE, Rational, maxR, minR } from './rational.mjs'

/**
 * Closed intervals [lo, hi] with exact rational endpoints, for propagating
 * measurement uncertainty. Endpoints are exact, so bounds are rigorous (no
 * outward rounding needed). Each occurrence of a variable is treated
 * independently (the classic dependency effect: x - x of [1,2] is [-1,1]).
 */
export class Interval {
  constructor(lo, hi) {
    if (!(lo instanceof Rational) || !(hi instanceof Rational) || lo.cmp(hi) > 0) {
      throw mathError('invalid_interval', 'lo must be <= hi')
    }
    this.lo = lo
    this.hi = hi
    Object.freeze(this)
  }

  static point(r) {
    return new Interval(r, r)
  }

  /** center ± plusMinus; plusMinus must be >= 0. */
  static around(center, plusMinus) {
    if (plusMinus.sign() < 0) throw inputError('negative_plus_minus')
    return new Interval(center.sub(plusMinus), center.add(plusMinus))
  }

  isPoint() {
    return this.lo.equals(this.hi)
  }

  containsZero() {
    return this.lo.sign() <= 0 && this.hi.sign() >= 0
  }

  add(o) {
    return new Interval(this.lo.add(o.lo), this.hi.add(o.hi))
  }

  sub(o) {
    return new Interval(this.lo.sub(o.hi), this.hi.sub(o.lo))
  }

  neg() {
    return new Interval(this.hi.neg(), this.lo.neg())
  }

  mul(o) {
    const p = [this.lo.mul(o.lo), this.lo.mul(o.hi), this.hi.mul(o.lo), this.hi.mul(o.hi)]
    return new Interval(p.reduce(minR), p.reduce(maxR))
  }

  recip() {
    if (this.containsZero()) throw mathError('div_by_zero', `divisor interval [${this.lo}, ${this.hi}] contains 0`)
    return new Interval(this.hi.inv(), this.lo.inv())
  }

  div(o) {
    return this.mul(o.recip())
  }

  /** Integer power; tighter than repeated mul because x^2n is never negative. */
  pow(k) {
    if (k === 0n) {
      if (this.containsZero()) throw mathError('indeterminate', '0^0 within interval')
      return Interval.point(ONE)
    }
    if (k < 0n) return this.recip().pow(-k)
    const a = this.lo.pow(k)
    const b = this.hi.pow(k)
    if (k % 2n === 1n || this.lo.sign() >= 0) return new Interval(a, b)
    if (this.hi.sign() <= 0) return new Interval(b, a)
    return new Interval(Rational.of(0n), maxR(a, b))
  }

  midpoint() {
    return this.lo.add(this.hi).div(Rational.of(2n))
  }

  radius() {
    return this.hi.sub(this.lo).div(Rational.of(2n))
  }
}

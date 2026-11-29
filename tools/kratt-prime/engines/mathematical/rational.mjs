import { inputError, mathError } from './errors.mjs'

/**
 * Exact rational numbers on BigInt, always reduced with a positive denominator.
 * Numerator and denominator are capped at MAX_BITS; exceeding it is an explicit
 * `math:overflow`, never a silent float fallback.
 */
export const MAX_BITS = 4096
export const MAX_LITERAL_LENGTH = 2048
const MAX_DECIMAL_EXPONENT = 1300
const MAX_POWER = 1_000_000n
const TOKEN = Symbol('rational')

const FRACTION = /^([+-]?)(\d+)\/([+-]?)(\d+)$/
const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/

export function bitLength(x) {
  if (x < 0n) x = -x
  return x === 0n ? 0 : x.toString(2).length
}

function gcd(a, b) {
  if (a < 0n) a = -a
  if (b < 0n) b = -b
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

export class Rational {
  constructor(token, n, d) {
    if (token !== TOKEN) throw new TypeError('use Rational.of or Rational.parse')
    this.n = n
    this.d = d
    Object.freeze(this)
  }

  static of(n, d = 1n) {
    if (typeof n !== 'bigint' || typeof d !== 'bigint') throw mathError('invalid_operand', 'bigint required')
    if (d === 0n) throw mathError('div_by_zero')
    if (d < 0n) {
      n = -n
      d = -d
    }
    const g = gcd(n, d)
    if (g > 1n) {
      n /= g
      d /= g
    }
    if (bitLength(n) > MAX_BITS || bitLength(d) > MAX_BITS) throw mathError('overflow', `operand exceeds ${MAX_BITS} bits`)
    return new Rational(TOKEN, n, d)
  }

  /** Accepts Rational, finite number (via its shortest decimal repr), "a/b", "-1.25", "3e-2". */
  static parse(value) {
    if (value instanceof Rational) return value
    let text
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw inputError('non_finite_number')
      text = String(value)
    } else if (typeof value === 'string') {
      text = value.trim()
    } else {
      throw inputError('invalid_literal', typeof value)
    }
    if (text.length === 0 || text.length > MAX_LITERAL_LENGTH) throw inputError('invalid_literal', 'length')
    let m = FRACTION.exec(text)
    if (m) {
      const den = BigInt(m[4])
      if (den === 0n) throw mathError('div_by_zero', 'literal denominator is zero')
      const negative = (m[1] === '-') !== (m[3] === '-')
      return Rational.of(negative ? -BigInt(m[2]) : BigInt(m[2]), den)
    }
    m = DECIMAL.exec(text)
    if (!m) throw inputError('invalid_literal', text.slice(0, 32))
    const frac = m[3] ?? ''
    const exp = m[4] === undefined ? 0 : Number(m[4])
    if (!Number.isSafeInteger(exp) || Math.abs(exp) > MAX_DECIMAL_EXPONENT) throw mathError('overflow', 'decimal exponent')
    let num = BigInt(m[2] + frac)
    let den = 10n ** BigInt(frac.length)
    if (exp > 0) num *= 10n ** BigInt(exp)
    if (exp < 0) den *= 10n ** BigInt(-exp)
    return Rational.of(m[1] === '-' ? -num : num, den)
  }

  add(o) {
    return Rational.of(this.n * o.d + o.n * this.d, this.d * o.d)
  }

  sub(o) {
    return Rational.of(this.n * o.d - o.n * this.d, this.d * o.d)
  }

  mul(o) {
    return Rational.of(this.n * o.n, this.d * o.d)
  }

  div(o) {
    if (o.n === 0n) throw mathError('div_by_zero')
    return Rational.of(this.n * o.d, this.d * o.n)
  }

  neg() {
    return Rational.of(-this.n, this.d)
  }

  abs() {
    return this.n < 0n ? this.neg() : this
  }

  inv() {
    return ONE.div(this)
  }

  sign() {
    return this.n > 0n ? 1 : this.n < 0n ? -1 : 0
  }

  cmp(o) {
    const diff = this.n * o.d - o.n * this.d
    return diff > 0n ? 1 : diff < 0n ? -1 : 0
  }

  equals(o) {
    return this.n === o.n && this.d === o.d
  }

  isZero() {
    return this.n === 0n
  }

  isInteger() {
    return this.d === 1n
  }

  /** Integer power. 0^0 is indeterminate, 0^-k is division by zero. */
  pow(k) {
    if (typeof k !== 'bigint') throw mathError('invalid_operand', 'integer exponent required')
    if (k === 0n) {
      if (this.n === 0n) throw mathError('indeterminate', '0^0')
      return ONE
    }
    if (k < 0n) {
      if (this.n === 0n) throw mathError('div_by_zero', '0 raised to a negative power')
      return this.inv().pow(-k)
    }
    if (this.d === 1n && (this.n === 1n || this.n === -1n || this.n === 0n)) {
      return this.n === -1n && k % 2n === 1n ? Rational.of(-1n) : this.n === 0n ? ZERO : ONE
    }
    if (k > MAX_POWER) throw mathError('overflow', 'exponent too large')
    // |x| >= 2^(bits-1) so |x|^k >= 2^((bits-1)k): reject before allocating.
    const kn = Number(k)
    if ((bitLength(this.n) - 1) * kn >= MAX_BITS || (bitLength(this.d) - 1) * kn >= MAX_BITS) {
      throw mathError('overflow', `power exceeds ${MAX_BITS} bits`)
    }
    return Rational.of(this.n ** k, this.d ** k)
  }

  toString() {
    return this.d === 1n ? `${this.n}` : `${this.n}/${this.d}`
  }

  toJSON() {
    return this.toString()
  }

  /** Display only: truncated toward zero to `places` digits. */
  toDecimal(places = 20) {
    const negative = this.n < 0n
    const scale = 10n ** BigInt(places)
    const q = ((negative ? -this.n : this.n) * scale) / this.d
    const s = q.toString().padStart(places + 1, '0')
    const body = places > 0 ? `${s.slice(0, s.length - places)}.${s.slice(s.length - places)}` : s
    return negative && q !== 0n ? `-${body}` : body
  }
}

export const ZERO = Rational.of(0n)
export const ONE = Rational.of(1n)

export function minR(a, b) {
  return a.cmp(b) <= 0 ? a : b
}

export function maxR(a, b) {
  return a.cmp(b) >= 0 ? a : b
}

/** floor(sqrt(n)) for BigInt n >= 0 (Newton iteration from an upper bound). */
export function isqrt(n) {
  if (n < 0n) throw mathError('domain', 'sqrt of negative')
  if (n < 2n) return n
  let x = 1n << BigInt((bitLength(n) >> 1) + 1)
  for (;;) {
    const y = (x + n / x) >> 1n
    if (y >= x) return x
    x = y
  }
}

/**
 * sqrt of a non-negative rational. Exact when numerator and denominator are
 * perfect squares; otherwise a certified bracket lo <= sqrt(r) < hi of width 10^-places.
 */
export function sqrtRational(r, places = 12) {
  if (r.sign() < 0) throw mathError('domain', 'sqrt of negative')
  const sn = isqrt(r.n)
  const sd = isqrt(r.d)
  if (sn * sn === r.n && sd * sd === r.d) {
    const exact = Rational.of(sn, sd)
    return { exact: true, lo: exact, hi: exact }
  }
  const scale = 10n ** BigInt(places)
  const s = isqrt((r.n * scale * scale) / r.d)
  return { exact: false, lo: Rational.of(s, scale), hi: Rational.of(s + 1n, scale) }
}

/** Exact rational arithmetic over BigInt. Values are immutable { n, d } with d > 0 and gcd(n, d) = 1. */
const gcd = (a, b) => {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b) [a, b] = [b, a % b]
  return a
}

export function rat(n, d = 1n) {
  n = BigInt(n)
  d = BigInt(d)
  if (d === 0n) throw new RangeError('zero denominator')
  if (d < 0n) [n, d] = [-n, -d]
  const g = gcd(n, d) || 1n
  return Object.freeze({ n: n / g, d: d / g })
}

export const ZERO = rat(0)
export const ONE = rat(1)
export const add = (a, b) => rat(a.n * b.d + b.n * a.d, a.d * b.d)
export const sub = (a, b) => rat(a.n * b.d - b.n * a.d, a.d * b.d)
export const mul = (a, b) => rat(a.n * b.n, a.d * b.d)
export const div = (a, b) => rat(a.n * b.d, a.d * b.n)
export const neg = (a) => rat(-a.n, a.d)
export const cmp = (a, b) => {
  const l = a.n * b.d
  const r = b.n * a.d
  return l < r ? -1 : l > r ? 1 : 0
}
export const isZero = (a) => a.n === 0n
export const sign = (a) => (a.n < 0n ? -1 : a.n > 0n ? 1 : 0)
export const isInt = (a) => a.d === 1n
export const floor = (a) => {
  const q = a.n / a.d
  return rat(a.n < 0n && q * a.d !== a.n ? q - 1n : q)
}
export const ceil = (a) => neg(floor(neg(a)))
export const min = (a, b) => (cmp(a, b) <= 0 ? a : b)
export const max = (a, b) => (cmp(a, b) >= 0 ? a : b)
export const lcm = (a, b) => (a / gcd(a, b)) * b
export const toString = (a) => (a.d === 1n ? `${a.n}` : `${a.n}/${a.d}`)
export const toNumber = (a) => Number(a.n) / Number(a.d)

/** Parse a finite JS number or a decimal / fraction string exactly. Returns null on anything else. */
export function parseRational(value) {
  let s
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    s = String(value)
  } else if (typeof value === 'string') {
    s = value.trim()
  } else return null
  if (s.length === 0 || s.length > 40) return null
  const frac = /^(-?\d+)\/(\d+)$/.exec(s)
  if (frac) return frac[2] === '0' || /^0+$/.test(frac[2]) ? null : rat(frac[1], frac[2])
  const dec = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s)
  if (!dec) return null // rejects exponent notation, NaN, Infinity, hex
  const digits = dec[3] ?? ''
  const n = BigInt(`${dec[2]}${digits}`) * (dec[1] ? -1n : 1n)
  return rat(n, 10n ** BigInt(digits.length))
}

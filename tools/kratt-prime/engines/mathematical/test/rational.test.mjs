import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EngineError } from '../errors.mjs'
import { MAX_BITS, ONE, Rational, isqrt, sqrtRational } from '../rational.mjs'

const R = (v) => Rational.parse(v)
const code = (fn) => {
  try {
    fn()
  } catch (e) {
    assert.ok(e instanceof EngineError, `expected EngineError, got ${e}`)
    return e.reason
  }
  assert.fail('expected an EngineError')
}

test('1/3 + 1/3 + 1/3 is exactly 1, not 0.999...', () => {
  const third = R('1/3')
  const sum = third.add(third).add(third)
  assert.ok(sum.equals(ONE))
  assert.equal(sum.toString(), '1')
})

test('decimal literals are exact: 0.1 + 0.2 = 3/10 (money-safe)', () => {
  assert.equal(R('0.1').add(R('0.2')).toString(), '3/10')
  assert.equal(R(0.1).add(R(0.2)).toString(), '3/10')
  assert.equal(R('19.99').mul(R(3)).toString(), '5997/100')
  assert.equal(R('19.99').mul(R(3)).toDecimal(2), '59.97')
})

test('parse normalizes sign and reduces fractions', () => {
  assert.equal(R('6/-8').toString(), '-3/4')
  assert.equal(R('-6/-8').toString(), '3/4')
  assert.equal(R('  -1.250 ').toString(), '-5/4')
  assert.equal(R('3e-2').toString(), '3/100')
  assert.equal(R('2.5E3').toString(), '2500')
  assert.equal(R(1e21).toString(), '1000000000000000000000')
  assert.equal(R(-0).toString(), '0')
  assert.equal(R('0/7').d, 1n)
})

test('invalid literals fail with input errors', () => {
  for (const bad of ['', 'abc', '1/2/3', '1.', '.5', '0x10', '1e', NaN, Infinity, null, {}, 1n]) {
    assert.match(code(() => R(bad)), /^input:/, String(bad))
  }
  assert.equal(code(() => R('1/0')), 'math:div_by_zero')
  assert.equal(code(() => R('1e5000')), 'math:overflow')
})

test('arithmetic, comparison, power', () => {
  assert.equal(R('3/4').sub(R('1/4')).toString(), '1/2')
  assert.equal(R('2/3').div(R('4/9')).toString(), '3/2')
  assert.equal(R('-2/3').abs().toString(), '2/3')
  assert.equal(R('1/3').cmp(R('0.333')), 1)
  assert.equal(R('2/3').pow(3n).toString(), '8/27')
  assert.equal(R('2/3').pow(-2n).toString(), '9/4')
  assert.equal(R(-1).pow(1000001n).toString(), '-1')
  assert.equal(R(1).pow(10n ** 30n).toString(), '1')
})

test('division by zero, 0^0 and 0^-1 fail explicitly', () => {
  assert.equal(code(() => R(1).div(R(0))), 'math:div_by_zero')
  assert.equal(code(() => R(0).inv()), 'math:div_by_zero')
  assert.equal(code(() => R(0).pow(-1n)), 'math:div_by_zero')
  assert.equal(code(() => R(0).pow(0n)), 'math:indeterminate')
})

test(`overflow beyond ${MAX_BITS} bits is explicit and checked before allocation`, () => {
  assert.equal(code(() => R(2).pow(BigInt(MAX_BITS))), 'math:overflow')
  assert.equal(code(() => R(3).pow(10n ** 12n)), 'math:overflow')
  assert.equal(R(2).pow(BigInt(MAX_BITS - 1)).n, 2n ** BigInt(MAX_BITS - 1))
  const big = R(2).pow(4000n)
  assert.equal(code(() => big.mul(big)), 'math:overflow')
})

test('toDecimal truncates toward zero and never prints -0', () => {
  assert.equal(R('2/3').toDecimal(5), '0.66666')
  assert.equal(R('-2/3').toDecimal(5), '-0.66666')
  assert.equal(R('-1/1000').toDecimal(2), '0.00')
  assert.equal(R('7/2').toDecimal(0), '3')
})

test('isqrt and certified sqrt brackets', () => {
  for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 40n + 7n]) {
    const s = isqrt(n)
    assert.ok(s * s <= n && (s + 1n) * (s + 1n) > n, `isqrt(${n})`)
  }
  const exact = sqrtRational(R('9/4'))
  assert.equal(exact.exact, true)
  assert.equal(exact.lo.toString(), '3/2')
  const two = sqrtRational(R(2), 12)
  assert.equal(two.exact, false)
  assert.equal(two.lo.toDecimal(12), '1.414213562373')
  assert.ok(two.lo.mul(two.lo).cmp(R(2)) <= 0 && two.hi.mul(two.hi).cmp(R(2)) > 0)
  assert.equal(code(() => sqrtRational(R(-1))), 'math:domain')
})

test('Rational values are frozen and cannot be constructed directly', () => {
  assert.ok(Object.isFrozen(R('1/2')))
  assert.throws(() => new Rational(null, 1n, 2n), TypeError)
})

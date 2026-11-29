import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TickMeter } from '../budget.mjs'
import { EngineError } from '../errors.mjs'
import { Interval } from '../interval.mjs'
import { solveLinear } from '../linear.mjs'
import { Rational } from '../rational.mjs'
import { describe } from '../stats.mjs'
import { formatUnit, parseUnit } from '../units.mjs'

const R = (v) => Rational.parse(v)
const I = (lo, hi) => new Interval(R(lo), R(hi))
const str = (i) => `[${i.lo}, ${i.hi}]`
const meter = () => new TickMeter(1e7, 1e7)
const reason = (fn) => {
  try {
    fn()
  } catch (e) {
    assert.ok(e instanceof EngineError, String(e))
    return e.reason
  }
  assert.fail('expected EngineError')
}

test('interval arithmetic: add/sub/mul/div with exact endpoints', () => {
  assert.equal(str(Interval.around(R(2), R('0.1')).add(Interval.around(R(3), R('0.2')))), '[47/10, 53/10]')
  assert.equal(str(I(1, 2).sub(I(1, 2))), '[-1, 1]') // dependency effect, documented
  assert.equal(str(I(-1, 2).mul(I(-3, 4))), '[-6, 8]')
  assert.equal(str(I(1, 2).div(I(4, 8))), '[1/8, 1/2]')
  assert.equal(str(I(-2, -1).neg()), '[1, 2]')
  assert.equal(I(1, 3).midpoint().toString(), '2')
  assert.equal(I(1, 3).radius().toString(), '1')
})

test('interval division by an interval containing 0 fails closed', () => {
  assert.equal(reason(() => I(1, 2).div(I(-1, 1))), 'math:div_by_zero')
  assert.equal(reason(() => I(1, 2).div(I(0, 1))), 'math:div_by_zero')
})

test('interval integer powers are tight for even exponents', () => {
  assert.equal(str(I(-2, 3).pow(2n)), '[0, 9]')
  assert.equal(str(I(-3, -2).pow(2n)), '[4, 9]')
  assert.equal(str(I(-2, 3).pow(3n)), '[-8, 27]')
  assert.equal(str(I(2, 4).pow(-1n)), '[1/4, 1/2]')
  assert.equal(reason(() => I(-1, 1).pow(0n)), 'math:indeterminate')
  assert.equal(reason(() => Interval.around(R(1), R(-1))), 'input:negative_plus_minus')
  assert.equal(reason(() => new Interval(R(2), R(1))), 'math:invalid_interval')
})

test('unit parsing and canonical formatting', () => {
  assert.equal(formatUnit(parseUnit('kg*m^2/s^2')), 'kg*m^2/s^2')
  assert.equal(formatUnit(parseUnit('m / s / s')), 'm/s^2')
  assert.equal(formatUnit(parseUnit('s^-1')), '1/s')
  assert.equal(formatUnit(parseUnit('m*m^-1')), '1')
  assert.equal(formatUnit(parseUnit(undefined)), '1')
  for (const bad of ['m^0', '2m', 'm**2', '__proto__', 'm^', 42, 'x'.repeat(200)]) {
    assert.equal(reason(() => parseUnit(bad)), 'input:invalid_unit', String(bad))
  }
  assert.equal(reason(() => parseUnit('m^60*m^10')), 'math:overflow')
})

test('stats: population vs sample variance on a textbook data set', () => {
  const d = describe([2, 4, 4, 4, 5, 5, 7, 9].map(R), meter())
  assert.equal(d.mean.toString(), '5')
  assert.equal(d.median.toString(), '9/2')
  assert.equal(d.populationVariance.toString(), '4')
  assert.equal(d.sampleVariance.toString(), '32/7')
  assert.equal(d.populationStdDev.exact, true)
  assert.equal(d.populationStdDev.lo.toString(), '2')
  assert.equal(d.sampleStdDev.exact, false)
  assert.equal(d.sampleStdDev.lo.toDecimal(12), '2.138089935299')
  assert.equal(`${d.min},${d.max},${d.sum}`, '2,9,40')
})

test('stats: exact rationals, odd median, n = 1, empty', () => {
  const d = describe(['0.1', '0.2', '0.3'].map(R), meter())
  assert.equal(d.mean.toString(), '1/5')
  assert.equal(d.median.toString(), '1/5')
  assert.equal(d.populationVariance.toString(), '1/150')
  assert.equal(d.sampleVariance.toString(), '1/100')
  assert.equal(d.sampleStdDev.exact, true)
  assert.equal(d.sampleStdDev.lo.toString(), '1/10')
  const one = describe([R(7)], meter())
  assert.equal(one.sampleVariance, null)
  assert.equal(one.populationVariance.toString(), '0')
  assert.equal(reason(() => describe([], meter())), 'input:empty_values')
})

test('linear solve: exact solution with residual identically zero', () => {
  const A = [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]].map((r) => r.map(R))
  const b = [8, -11, -3].map(R)
  const s = solveLinear(A, b, meter())
  assert.deepEqual(s.x.map(String), ['2', '3', '-1'])
  assert.equal(s.determinant.toString(), '-1')
  assert.deepEqual(s.residual.map(String), ['0', '0', '0'])
  assert.ok(s.residualMaxAbs.isZero())
})

test('linear solve: Hilbert 5x5 is exact where floats lose digits', () => {
  const n = 5
  const H = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Rational.of(1n, BigInt(i + j + 1))))
  const xTrue = Array.from({ length: n }, () => R(1))
  const b = H.map((row) => row.reduce((s, h) => s.add(h), R(0)))
  const s = solveLinear(H, b, meter())
  assert.ok(s.x.every((x, i) => x.equals(xTrue[i])))
  assert.ok(s.residualMaxAbs.isZero())
  assert.equal(s.determinant.toString(), '1/266716800000')
})

test('linear solve: row swap flips determinant sign; singular fails closed', () => {
  const s = solveLinear([[0, 1], [1, 0]].map((r) => r.map(R)), [R(5), R(7)], meter())
  assert.deepEqual(s.x.map(String), ['7', '5'])
  assert.equal(s.determinant.toString(), '-1')
  assert.equal(reason(() => solveLinear([[1, 2], [2, 4]].map((r) => r.map(R)), [R(1), R(2)], meter())), 'math:singular_matrix')
})

test('tick meter rejects on compute units and on logical deadline', () => {
  const m = new TickMeter(10, 1000)
  m.tick(10)
  assert.equal(reason(() => m.tick(1)), 'budget:compute_units_exceeded')
  assert.equal(m.reported, 10)
  const d = new TickMeter(1e9, 0.05) // 5 ticks
  assert.equal(reason(() => d.tick(6)), 'budget:deadline_exceeded')
})

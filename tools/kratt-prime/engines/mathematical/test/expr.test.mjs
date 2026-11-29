import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TickMeter } from '../budget.mjs'
import { intervalOps, quantityDomain, rationalOps } from '../domain.mjs'
import { EngineError } from '../errors.mjs'
import { LIMITS, evaluate, parse, printAst, tokenize, validateAst } from '../expr.mjs'
import { Interval } from '../interval.mjs'
import { Rational } from '../rational.mjs'
import { parseUnit } from '../units.mjs'

const meter = () => new TickMeter(1e7, 1e7)
const exact = (src, vars = {}) => {
  const d = quantityDomain(rationalOps(), meter())
  const env = new Map(Object.entries(vars).map(([k, v]) => [k, d.quantity(Rational.parse(v))]))
  return evaluate(parse(src), d, env).v.toString()
}
const reason = (fn) => {
  try {
    fn()
  } catch (e) {
    assert.ok(e instanceof EngineError, String(e))
    return e.reason
  }
  assert.fail('expected EngineError')
}

test('precedence and associativity', () => {
  assert.equal(exact('1 + 2 * 3'), '7')
  assert.equal(exact('(1 + 2) * 3'), '9')
  assert.equal(exact('2 ^ 3 ^ 2'), '512')
  assert.equal(exact('-2 ^ 2'), '-4')
  assert.equal(exact('(-2) ^ 2'), '4')
  assert.equal(exact('2 ^ -1'), '1/2')
  assert.equal(exact('10 - 4 - 3'), '3')
  assert.equal(exact('64 / 4 / 2'), '8')
  assert.equal(exact('--3'), '3')
  assert.equal(exact('+3'), '3')
  assert.equal(exact('0.5 * x + y', { x: '1/3', y: '5/6' }), '1')
})

test('printAst is fully parenthesized and re-parses to the same value', () => {
  const src = '1 - 2 / x ^ 2 * -y'
  const vars = { x: '3', y: '7/2' }
  const printed = printAst(parse(src))
  assert.equal(printed, '(1 - ((2 / (x ^ 2)) * (-y)))')
  assert.equal(exact(printed, vars), exact(src, vars))
})

test('division by zero in expressions fails closed', () => {
  assert.equal(reason(() => exact('1 / (3 - 3)')), 'math:div_by_zero')
  assert.equal(reason(() => exact('0 ^ -2')), 'math:div_by_zero')
  assert.equal(reason(() => exact('x / y', { x: 1, y: '0/5' })), 'math:div_by_zero')
})

test('overflow and non-integer exponents fail closed', () => {
  assert.equal(reason(() => exact('10 ^ 5000')), 'math:overflow')
  assert.equal(reason(() => exact('2 ^ 9999999')), 'math:overflow')
  assert.equal(reason(() => exact('2 ^ (1/2)')), 'math:non_integer_exponent')
})

test('syntax errors are input errors', () => {
  const cases = {
    '': 'input:invalid_expression',
    '1 +': 'input:unexpected_end',
    '(1 + 2': 'input:unbalanced_parentheses',
    '1 + 2)': 'input:unexpected_token',
    '2x': 'input:unexpected_token',
    '1 $ 2': 'input:invalid_character',
    'f(2)': 'input:unexpected_token',
    ['a'.repeat(33)]: 'input:invalid_identifier',
    'x': 'input:unknown_variable',
  }
  for (const [src, want] of Object.entries(cases)) assert.equal(reason(() => exact(src)), want, src)
  assert.equal(reason(() => tokenize(42)), 'input:invalid_expression')
})

test('size and depth limits are enforced', () => {
  assert.equal(reason(() => parse('('.repeat(300) + '1' + ')'.repeat(300))), 'input:expression_too_deep')
  assert.equal(reason(() => parse('1+'.repeat(1100) + '1')), 'input:expression_too_large')
  assert.equal(reason(() => parse('1'.repeat(LIMITS.maxLength + 1))), 'input:invalid_expression')
})

test('validateAst accepts well-formed JSON ASTs and rejects the rest', () => {
  const ast = { type: 'bin', op: '/', left: { type: 'num', value: '1' }, right: { type: 'neg', arg: { type: 'var', name: 'x' } } }
  const v = validateAst(ast)
  assert.ok(Object.isFrozen(v))
  assert.equal(printAst(v), '(1 / (-x))')
  const bad = [
    null,
    [],
    { type: 'num', value: 'abc' },
    { type: 'num', value: '1', extra: 1 },
    { type: 'var', name: '1x' },
    { type: 'bin', op: '%', left: { type: 'num', value: 1 }, right: { type: 'num', value: 1 } },
    { type: 'call', name: 'eval' },
  ]
  for (const b of bad) assert.match(reason(() => validateAst(b)), /^input:/)
})

test('units: same-unit add, unit algebra on mul/div/pow, mismatch fails', () => {
  const d = quantityDomain(rationalOps(), meter())
  const q = (v, u) => d.quantity(Rational.parse(v), parseUnit(u))
  const env = new Map([
    ['d', q(100, 'm')],
    ['t', q(8, 's')],
    ['d2', q('0.5', 'm')],
    ['k', q(1, 'km')],
  ])
  const v = evaluate(parse('(d + d2) / t ^ 2'), d, env)
  assert.equal(v.v.toString(), '201/128')
  assert.deepEqual({ ...v.dim }, { m: 1, s: -2 })
  assert.equal(reason(() => evaluate(parse('d + t'), d, env)), 'math:unit_mismatch')
  assert.equal(reason(() => evaluate(parse('d - k'), d, env)), 'math:unit_mismatch')
  assert.equal(reason(() => evaluate(parse('d ^ t'), d, env)), 'math:unit_mismatch')
  assert.deepEqual({ ...evaluate(parse('d / d2'), d, env).dim }, {})
})

test('interval domain propagates (2±0.1)+(3±0.2) = [4.7, 5.3]', () => {
  const d = quantityDomain(intervalOps(), meter())
  const R = Rational.parse
  const env = new Map([
    ['a', d.quantity(Interval.around(R(2), R('0.1')))],
    ['b', d.quantity(Interval.around(R(3), R('0.2')))],
  ])
  const s = evaluate(parse('a + b'), d, env).v
  assert.equal(`${s.lo},${s.hi}`, '47/10,53/10')
  const p = evaluate(parse('a * b'), d, env).v
  assert.equal(`${p.lo},${p.hi}`, '133/25,168/25')
  assert.equal(reason(() => evaluate(parse('a ^ b'), d, env)), 'math:non_integer_exponent')
})

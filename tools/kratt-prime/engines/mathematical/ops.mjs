import { quantityDomain, intervalOps, rationalOps } from './domain.mjs'
import { inputError, mathError } from './errors.mjs'
import { countNodes, evaluate, isIdentifier, parse, printAst, validateAst } from './expr.mjs'
import { Interval } from './interval.mjs'
import { MAX_DIM, solveLinear } from './linear.mjs'
import { Rational } from './rational.mjs'
import { checkKeys, isPlainObject } from './request.mjs'
import { MAX_VALUES, STDDEV_PLACES, describe } from './stats.mjs'
import { formatUnit, parseUnit, powDims } from './units.mjs'

/**
 * Operations behind run(). Each returns { output, uncertainty, statements, citations }
 * with output made only of strings/integers so results canonicalize stably.
 * Citations point at the method and the in-tree implementation that produced
 * the number: this engine computes, it does not retrieve sources.
 */
export const DECIMAL_PLACES = 20
const MAX_VARS = 64
const SRC = 'tools/kratt-prime/engines/mathematical'
const cite = (id, source, locator) => ({ id, source, locator })
const dec = (r) => r.toDecimal(DECIMAL_PLACES)

function parseVars(vars) {
  if (vars === undefined) return []
  if (!isPlainObject(vars)) throw inputError('invalid_vars')
  const names = Object.keys(vars).sort()
  if (names.length > MAX_VARS) throw inputError('too_many_vars')
  return names.map((name) => {
    if (!isIdentifier(name)) throw inputError('invalid_variable_name', name.slice(0, 40))
    let spec = vars[name]
    if (typeof spec === 'string' || typeof spec === 'number') spec = { value: spec }
    if (!isPlainObject(spec)) throw inputError('invalid_variable', name)
    checkKeys(spec, ['value', 'unit', 'plusMinus'], `vars.${name}`)
    if (spec.value === undefined) throw inputError('invalid_variable', `${name}.value missing`)
    return {
      name,
      value: Rational.parse(spec.value),
      plusMinus: spec.plusMinus === undefined ? null : Rational.parse(spec.plusMinus),
      dim: parseUnit(spec.unit),
    }
  })
}

export function opEvaluate(input, meter) {
  checkKeys(input, ['op', 'expression', 'ast', 'vars'], 'input')
  const hasExpr = input.expression !== undefined
  if (hasExpr === (input.ast !== undefined)) throw inputError('expression_xor_ast')
  const ast = hasExpr ? parse(input.expression) : validateAst(input.ast)
  meter.tick(countNodes(ast))
  const vars = parseVars(input.vars)
  const uncertain = vars.some((v) => v.plusMinus !== null)
  const domain = quantityDomain(uncertain ? intervalOps() : rationalOps(), meter)
  const env = new Map()
  for (const v of vars) {
    const value = !uncertain ? v.value : v.plusMinus ? Interval.around(v.value, v.plusMinus) : Interval.point(v.value)
    env.set(v.name, domain.quantity(value, v.dim))
  }
  const result = evaluate(ast, domain, env)
  const unit = formatUnit(result.dim)
  const expression = printAst(ast)
  const citations = [cite('kratt-math/evaluator', `${SRC}/expr.mjs`, 'evaluate'), cite('kratt-math/units', `${SRC}/units.mjs`, 'equalDims')]
  if (!uncertain) {
    const r = result.v
    return {
      output: { kind: 'exact', expression, value: r.toString(), decimal: dec(r), unit },
      uncertainty: {
        kind: 'none',
        notes: ['exact rational arithmetic: value carries no rounding error', `decimal is display-only, truncated toward zero to ${DECIMAL_PLACES} places`],
      },
      statements: [`${expression} = ${r} [${unit}] exactly`],
      citations: [...citations, cite('kratt-math/rational', `${SRC}/rational.mjs`, 'Rational')],
    }
  }
  const I = result.v
  return {
    output: {
      kind: 'interval',
      expression,
      lo: I.lo.toString(),
      hi: I.hi.toString(),
      midpoint: I.midpoint().toString(),
      radius: I.radius().toString(),
      loDecimal: dec(I.lo),
      hiDecimal: dec(I.hi),
      unit,
    },
    uncertainty: {
      kind: 'interval',
      notes: [
        'rigorous enclosure: interval arithmetic with exact rational endpoints (worst-case, not statistical)',
        'each variable occurrence is treated independently, so repeated variables can widen bounds (dependency effect)',
      ],
      bounds: { lo: I.lo.toString(), hi: I.hi.toString(), unit },
    },
    statements: [`${expression} lies in [${I.lo}, ${I.hi}] [${unit}]`],
    citations: [...citations, cite('method/interval-arithmetic', 'Moore, R. E. (1966). Interval Analysis. Prentice-Hall', 'interval arithmetic operations'), cite('kratt-math/interval', `${SRC}/interval.mjs`, 'Interval')],
  }
}

const stdDevOut = (s) => (s === null ? null : s.exact ? { exact: true, value: s.lo.toString() } : { exact: false, lo: s.lo.toString(), hi: s.hi.toString(), loDecimal: s.lo.toDecimal(STDDEV_PLACES) })

export function opStats(input, meter) {
  checkKeys(input, ['op', 'values', 'unit'], 'input')
  if (!Array.isArray(input.values) || input.values.length === 0 || input.values.length > MAX_VALUES) throw inputError('invalid_values')
  const dim = parseUnit(input.unit)
  meter.tick(input.values.length)
  const d = describe(input.values.map((v) => Rational.parse(v)), meter)
  const unit = formatUnit(dim)
  const allExact = d.populationStdDev.exact && (d.sampleStdDev === null || d.sampleStdDev.exact)
  const s = (r) => (r === null ? null : r.toString())
  return {
    output: {
      count: d.count,
      sum: s(d.sum),
      mean: s(d.mean),
      median: s(d.median),
      min: s(d.min),
      max: s(d.max),
      sumSquaredDeviations: s(d.sumSquaredDeviations),
      populationVariance: s(d.populationVariance),
      sampleVariance: s(d.sampleVariance),
      populationStdDev: stdDevOut(d.populationStdDev),
      sampleStdDev: stdDevOut(d.sampleStdDev),
      meanDecimal: dec(d.mean),
      unit,
      varianceUnit: formatUnit(powDims(dim, 2)),
    },
    uncertainty: allExact
      ? { kind: 'none', notes: ['all statistics exact (variances are perfect rational squares)'] }
      : {
          kind: 'interval',
          notes: [
            'count/sum/mean/median/variances are exact rationals',
            `standard deviations are certified brackets [lo, hi) of width 1e-${STDDEV_PLACES}; bounds below are the population std dev`,
            d.sampleVariance === null ? 'sample variance undefined for n = 1 (reported null)' : 'sample variance uses n - 1 (Bessel correction)',
          ],
          bounds: { lo: d.populationStdDev.lo.toString(), hi: d.populationStdDev.hi.toString(), unit },
        },
    statements: [`n=${d.count} mean=${d.mean} median=${d.median} populationVariance=${d.populationVariance} sampleVariance=${s(d.sampleVariance)} [${unit}]`],
    citations: [cite('method/bessel-correction', 'sample variance divides by n - 1 (Bessel correction); population variance divides by n', `${SRC}/stats.mjs#describe`), cite('kratt-math/stats', `${SRC}/stats.mjs`, 'describe')],
  }
}

export function opLinearSolve(input, meter) {
  checkKeys(input, ['op', 'A', 'b'], 'input')
  const { A, b } = input
  if (!Array.isArray(A) || A.length === 0 || A.length > MAX_DIM) throw inputError('invalid_matrix', `1..${MAX_DIM} rows`)
  const n = A.length
  if (!Array.isArray(b) || b.length !== n) throw inputError('invalid_rhs', 'b length must equal rows of A')
  const rows = A.map((row) => {
    if (!Array.isArray(row) || row.length !== n) throw inputError('invalid_matrix', 'A must be square')
    meter.tick(n)
    return row.map((v) => Rational.parse(v))
  })
  const rhs = b.map((v) => Rational.parse(v))
  const sol = solveLinear(rows, rhs, meter)
  if (!sol.residualMaxAbs.isZero()) throw mathError('residual_check_failed', `max |r| = ${sol.residualMaxAbs}`)
  return {
    output: {
      n,
      x: sol.x.map(String),
      xDecimal: sol.x.map(dec),
      determinant: sol.determinant.toString(),
      residual: sol.residual.map(String),
      residualMaxAbs: sol.residualMaxAbs.toString(),
      method: 'gauss-jordan elimination over exact rationals; residual A*x-b recomputed from original A,b',
    },
    uncertainty: { kind: 'none', notes: ['exact solution: residual A*x - b verified identically zero'] },
    statements: [`solved ${n}x${n} system, det=${sol.determinant}, max|A*x-b|=${sol.residualMaxAbs}`],
    citations: [cite('method/gauss-jordan', 'Gauss-Jordan elimination over the field of rationals', `${SRC}/linear.mjs#solveLinear`)],
  }
}

export const OPS = Object.freeze({ evaluate: opEvaluate, stats: opStats, linear_solve: opLinearSolve })

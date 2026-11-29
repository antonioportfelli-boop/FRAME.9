import { inputError } from './errors.mjs'
import { Rational, ZERO, sqrtRational } from './rational.mjs'

/**
 * Exact descriptive statistics over rationals.
 * - mean = Σx / n
 * - median = middle value of the sorted data, or the exact mean of the two
 *   middle values when n is even
 * - populationVariance = Σ(x - mean)² / n      (data IS the whole population)
 * - sampleVariance     = Σ(x - mean)² / (n - 1) (Bessel's correction; data is a
 *   sample from a larger population; undefined, reported null, when n = 1)
 * Standard deviations are exact when the variance is a perfect rational square,
 * otherwise a certified bracket [lo, hi) of width 10^-STDDEV_PLACES.
 */
export const STDDEV_PLACES = 12
export const MAX_VALUES = 10000

export function describe(values, meter) {
  const n = values.length
  if (n === 0) throw inputError('empty_values')
  if (n > MAX_VALUES) throw inputError('too_many_values')
  const N = Rational.of(BigInt(n))
  meter.tick(n)
  const sum = values.reduce((s, x) => s.add(x), ZERO)
  const mean = sum.div(N)
  // Charge the sort as n·ceil(log2 n) up front so ticks are engine-independent.
  meter.tick(n * Math.max(1, Math.ceil(Math.log2(n))))
  const sorted = [...values].sort((a, b) => a.cmp(b))
  const mid = n >> 1
  const median = n % 2 === 1 ? sorted[mid] : sorted[mid - 1].add(sorted[mid]).div(Rational.of(2n))
  meter.tick(2 * n)
  const ss = values.reduce((s, x) => {
    const dev = x.sub(mean)
    return s.add(dev.mul(dev))
  }, ZERO)
  const populationVariance = ss.div(N)
  const sampleVariance = n >= 2 ? ss.div(Rational.of(BigInt(n - 1))) : null
  return {
    count: n,
    sum,
    mean,
    median,
    min: sorted[0],
    max: sorted[n - 1],
    sumSquaredDeviations: ss,
    populationVariance,
    sampleVariance,
    populationStdDev: sqrtRational(populationVariance, STDDEV_PLACES),
    sampleStdDev: sampleVariance === null ? null : sqrtRational(sampleVariance, STDDEV_PLACES),
  }
}

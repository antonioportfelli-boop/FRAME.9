/** Latency SLO helper over a list of duration samples or histogram points. */
import { DEFAULT_SLO } from '../constants.mjs'
import { asFinite, clamp } from '../guards.mjs'
import { quantile } from '../metrics/summary.mjs'
import { quantileFromBuckets } from '../metrics/histogram.mjs'

export function latencySlo({
  samples,
  histogram,
  thresholdMs = DEFAULT_SLO.latencyMs,
  quantile: q = 0.99,
} = {}) {
  const threshold = Math.max(0, asFinite(thresholdMs, DEFAULT_SLO.latencyMs))
  const qq = clamp(asFinite(q, 0.99), 0, 1)
  let observed = null
  let count = 0
  if (Array.isArray(samples) && samples.length) {
    const vals = samples.map((s) => asFinite(s, null)).filter((n) => n !== null && n >= 0)
    count = vals.length
    observed = quantile(vals, qq)
  } else if (histogram) {
    count = asFinite(histogram.count, 0)
    observed = quantileFromBuckets(histogram, qq)
  }
  const meets = observed === null ? true : observed <= threshold
  return Object.freeze({
    quantile: qq,
    thresholdMs: threshold,
    observedMs: observed,
    count,
    meets,
    over: observed === null ? 0 : Math.max(0, observed - threshold),
  })
}

export function latencyFromEvents(events, opts = {}) {
  const samples = (Array.isArray(events) ? events : [])
    .map((e) => asFinite(e?.durationMs, null))
    .filter((n) => n !== null)
  return latencySlo({ samples, ...opts })
}

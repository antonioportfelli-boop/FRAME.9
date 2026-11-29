/** Rate-limit remaining / limit gauges sourced from public headers or explicit fields. */
import { METRIC_NAMES } from './constants.mjs'
import { asInteger } from './guards.mjs'
import { pickSource } from './guards.mjs'
import { failClosed, ok } from './_common/integration-api.mjs'
import { extractRateLimit } from './attributes.mjs'

export function createRateLimitTracker({ registry, seed = '' } = {}) {
  const last = Object.create(null)

  function observe(input, extra = {}) {
    const src = pickSource(input?.source, null)
    if (!src) return failClosed('unknown_source', { seed, requestId: extra.requestId })
    const rl = extractRateLimit(input)
    if (rl.remaining === null && rl.limit === null) {
      return failClosed('malformed_input', { seed, requestId: extra.requestId, action: 'read' })
    }
    last[src] = rl
    if (registry) {
      if (rl.remaining !== null) registry.setGauge(METRIC_NAMES.ratelimitRemaining, rl.remaining, { source: src })
      if (rl.limit !== null) registry.setGauge(METRIC_NAMES.ratelimitLimit, rl.limit, { source: src })
    }
    return ok('read', { source: src, rateLimit: rl }, { seed, requestId: extra.requestId })
  }

  function get(source) {
    const src = pickSource(source, null)
    return src ? last[src] ?? null : null
  }

  function snapshot() {
    const out = {}
    for (const [k, v] of Object.entries(last)) out[k] = v
    return Object.freeze(out)
  }

  function remaining(source) {
    return asInteger(get(source)?.remaining, null)
  }

  return Object.freeze({ observe, get, snapshot, remaining })
}

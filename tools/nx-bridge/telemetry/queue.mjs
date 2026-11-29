/** Queue-depth instrumentation. Records a gauge; does not run a real worker pool. */
import { METRIC_NAMES } from './constants.mjs'
import { asInteger, clamp } from './guards.mjs'
import { failClosed, ok } from './_common/integration-api.mjs'
import { pickSource } from './guards.mjs'

export function createQueueTracker({ registry, seed = '', maxDepth = 10_000 } = {}) {
  const depths = Object.create(null)
  const ceiling = Math.max(1, asInteger(maxDepth, 10_000))

  function set(source, depth, extra = {}) {
    const src = pickSource(source, 'nx')
    const d = clamp(asInteger(depth, 0) ?? 0, 0, ceiling)
    depths[src] = d
    if (registry) registry.setGauge(METRIC_NAMES.queueDepth, d, { source: src })
    return ok('read', { source: src, depth: d }, { seed, requestId: extra.requestId })
  }

  function inc(source, delta = 1, extra = {}) {
    const src = pickSource(source, 'nx')
    const next = (depths[src] || 0) + (asInteger(delta, 0) ?? 0)
    return set(src, next, extra)
  }

  function dec(source, delta = 1, extra = {}) {
    return inc(source, -(asInteger(delta, 1) ?? 1), extra)
  }

  function get(source) {
    const src = pickSource(source, 'nx')
    return depths[src] || 0
  }

  function snapshot() {
    return Object.freeze({ ...depths })
  }

  function observe(input, extra = {}) {
    const depth = asInteger(input?.queueDepth ?? input?.depth, null)
    if (depth === null) return failClosed('malformed_input', { seed, requestId: extra.requestId })
    return set(input?.source, depth, extra)
  }

  return Object.freeze({ set, inc, dec, get, snapshot, observe })
}

/** Immutable metric snapshots and diffs used by exporters and SLO helpers. */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { asFinite } from '../guards.mjs'

export function flattenSnapshot(snapshot) {
  const points = []
  for (const inst of snapshot?.instruments || []) {
    for (const p of inst.points || []) {
      if (inst.type === 'histogram' || p.buckets) {
        points.push(Object.freeze({ kind: 'histogram', ...p, type: 'histogram' }))
      } else if (inst.type === 'summary' || p.quantiles) {
        points.push(Object.freeze({ kind: 'summary', ...p, type: 'summary' }))
      } else {
        points.push(Object.freeze({ kind: inst.type || p.type || 'gauge', ...p }))
      }
    }
  }
  return Object.freeze(points)
}

export function digestSnapshot(snapshot) {
  const flat = flattenSnapshot(snapshot).map((p) => ({
    name: p.name,
    type: p.type,
    labels: p.labels ?? {},
    value: p.value ?? null,
    sum: p.sum ?? null,
    count: p.count ?? null,
    buckets: p.buckets ?? null,
    quantiles: p.quantiles ?? null,
  }))
  return sha256Hex(canonicalize(flat))
}

export function diffCounters(before, after) {
  const a = indexByKey(flattenSnapshot(before))
  const b = indexByKey(flattenSnapshot(after))
  const out = []
  for (const [key, point] of b.entries()) {
    if (point.type !== 'counter') continue
    const prev = a.get(key)
    const delta = asFinite(point.value, 0) - asFinite(prev?.value, 0)
    if (delta) out.push(Object.freeze({ ...point, value: delta }))
  }
  return Object.freeze(out)
}

export function indexByKey(points) {
  const map = new Map()
  for (const p of points) {
    const key = `${p.name}|${canonicalize(p.labels || {})}`
    map.set(key, p)
  }
  return map
}

export function sumCounter(snapshot, name, predicate) {
  let total = 0
  for (const p of flattenSnapshot(snapshot)) {
    if (p.type !== 'counter' || p.name !== name) continue
    if (predicate && !predicate(p.labels || {}, p)) continue
    total += asFinite(p.value, 0)
  }
  return total
}

export function collectGauges(snapshot, name) {
  const out = []
  for (const p of flattenSnapshot(snapshot)) {
    if (p.type === 'gauge' && p.name === name) out.push(p)
  }
  return Object.freeze(out)
}

export function collectHistograms(snapshot, name) {
  const out = []
  for (const p of flattenSnapshot(snapshot)) {
    if (p.type === 'histogram' && (!name || p.name === name)) out.push(p)
  }
  return Object.freeze(out)
}

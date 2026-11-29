/** In-memory exporter. Holds frozen snapshots and spans; no I/O. */
import { failClosed, ok } from '../_common/integration-api.mjs'
import { digestSnapshot, flattenSnapshot } from '../metrics/snapshot.mjs'
import { sanitizeRecord } from './sanitize.mjs'

export function createMemoryExporter({ seed = '', limit = 10_000 } = {}) {
  const snapshots = []
  const spans = []
  const records = []
  const max = Math.max(1, Number(limit) || 10_000)
  let hits = 0

  function remember(list, item) {
    list.push(item)
    if (list.length > max) list.shift()
  }

  function exportSnapshot(snapshot, extra = {}) {
    const flat = flattenSnapshot(snapshot)
    const sanitized = sanitizeRecord({
      kind: 'snapshot',
      at: extra.at ?? 0,
      digest: digestSnapshot(snapshot),
      points: flat,
      cardinality: snapshot?.cardinality ?? null,
    })
    hits += sanitized.hits
    remember(snapshots, Object.freeze(sanitized.record))
    remember(records, Object.freeze(sanitized.record))
    return ok('read', { digest: sanitized.digest, hits: sanitized.hits, stored: snapshots.length }, { seed, requestId: extra.requestId })
  }

  function exportSpans(list, extra = {}) {
    const arr = Array.isArray(list) ? list : []
    let localHits = 0
    for (const span of arr) {
      const sanitized = sanitizeRecord({ kind: 'span', ...span })
      localHits += sanitized.hits
      remember(spans, Object.freeze(sanitized.record))
      remember(records, Object.freeze(sanitized.record))
    }
    hits += localHits
    return ok('read', { count: arr.length, hits: localHits, stored: spans.length }, { seed, requestId: extra.requestId })
  }

  function exportAll(payload, extra = {}) {
    const snap = exportSnapshot(payload?.snapshot, extra)
    const sp = exportSpans(payload?.spans || [], extra)
    if (snap.status !== 'ok') return snap
    if (sp.status !== 'ok') return sp
    return ok('read', { snapshot: snap.output, spans: sp.output, hits }, { seed, requestId: extra.requestId })
  }

  function list() {
    return Object.freeze(records.slice())
  }

  function clear() {
    snapshots.length = 0
    spans.length = 0
    records.length = 0
    hits = 0
  }

  return Object.freeze({
    kind: 'memory',
    exportSnapshot,
    exportSpans,
    exportAll,
    list,
    snapshots: () => Object.freeze(snapshots.slice()),
    spans: () => Object.freeze(spans.slice()),
    hits: () => hits,
    clear,
    fail: (reason, extra) => failClosed(reason, { seed, ...extra }),
  })
}

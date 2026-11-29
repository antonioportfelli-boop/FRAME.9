/** Canonical JSONL exporter. Writes one canonicalized object per line to an injected sink. */
import { canonicalize, failClosed, ok, sha256Hex } from '../_common/integration-api.mjs'
import { digestSnapshot, flattenSnapshot } from '../metrics/snapshot.mjs'
import { sanitizeRecord } from './sanitize.mjs'

export function canonicalLine(record) {
  return canonicalize(record)
}

export function createMemorySink(limit = 10_000) {
  const lines = []
  const max = Math.max(1, Number(limit) || 10_000)
  return Object.freeze({
    kind: 'memory-sink',
    write(line) {
      if (typeof line !== 'string') return false
      lines.push(line)
      if (lines.length > max) lines.shift()
      return true
    },
    append(line) {
      return this.write(line)
    },
    list() {
      return lines.slice()
    },
    text() {
      return lines.join('\n') + (lines.length ? '\n' : '')
    },
    clear() {
      lines.length = 0
    },
    length() {
      return lines.length
    },
  })
}

export function createJsonlExporter({ sink, seed = '' } = {}) {
  const dest = sink && (typeof sink.write === 'function' || typeof sink.append === 'function') ? sink : createMemorySink()
  const write = typeof dest.write === 'function' ? (line) => dest.write(line) : (line) => dest.append(line)
  let hits = 0
  let written = 0

  function emit(kind, record, extra = {}) {
    const sanitized = sanitizeRecord({ kind, ...record })
    hits += sanitized.hits
    const line = canonicalLine(sanitized.record)
    let okWrite = true
    try {
      okWrite = write(line) !== false
    } catch {
      return failClosed('sink_error', { seed, requestId: extra.requestId, action: 'deny' })
    }
    if (!okWrite) return failClosed('sink_error', { seed, requestId: extra.requestId, action: 'deny' })
    written += 1
    return ok('read', { line, digest: sha256Hex(line), hits: sanitized.hits }, { seed, requestId: extra.requestId })
  }

  function exportSnapshot(snapshot, extra = {}) {
    return emit(
      'snapshot',
      {
        at: extra.at ?? 0,
        digest: digestSnapshot(snapshot),
        cardinality: snapshot?.cardinality ?? null,
        points: flattenSnapshot(snapshot),
      },
      extra,
    )
  }

  function exportSpan(span, extra = {}) {
    return emit('span', { span }, extra)
  }

  function exportSpans(list, extra = {}) {
    const arr = Array.isArray(list) ? list : []
    const digests = []
    for (const span of arr) {
      const res = exportSpan(span, extra)
      if (res.status !== 'ok') return res
      digests.push(res.output.digest)
    }
    return ok('read', { count: arr.length, digests }, { seed, requestId: extra.requestId })
  }

  function exportEvent(event, extra = {}) {
    return emit('event', { event }, extra)
  }

  function exportAll(payload, extra = {}) {
    if (payload?.snapshot) {
      const r = exportSnapshot(payload.snapshot, extra)
      if (r.status !== 'ok') return r
    }
    if (payload?.spans) {
      const r = exportSpans(payload.spans, extra)
      if (r.status !== 'ok') return r
    }
    if (payload?.event) {
      const r = exportEvent(payload.event, extra)
      if (r.status !== 'ok') return r
    }
    return ok('read', { written, hits }, { seed, requestId: extra.requestId })
  }

  return Object.freeze({
    kind: 'jsonl',
    exportSnapshot,
    exportSpan,
    exportSpans,
    exportEvent,
    exportAll,
    emit,
    sink: dest,
    written: () => written,
    hits: () => hits,
    text: () => (typeof dest.text === 'function' ? dest.text() : ''),
  })
}

/**
 * In-memory audit sink (the default). Append-only: there is no remove, update or
 * truncate method. Segments are tracked with the shared rotation policy so the
 * memory sink and the file sink report identical segment layouts for the same
 * entries, which keeps rotation behaviour testable without any filesystem.
 */
import { deepFreeze } from '../deep-freeze.mjs'
import { accountEntry, entryLine, newSegment, normalizeRotation, publicSegments, shouldRotate, utf8Length } from './rotation.mjs'

export function createMemorySink({ rotation } = {}) {
  const norm = normalizeRotation(rotation)
  const policy = norm.ok ? norm.policy : null
  const entries = []
  const segments = []

  function append(entry) {
    if (!policy) {
      const err = new Error('invalid rotation policy')
      err.code = norm.reason
      throw err
    }
    const frozen = deepFreeze(entry)
    const bytes = utf8Length(entryLine(frozen))
    let seg = segments[segments.length - 1]
    if (shouldRotate(seg, bytes, policy)) {
      seg = newSegment(segments.length + 1, `memory-${String(segments.length + 1).padStart(6, '0')}`)
      segments.push(seg)
    }
    accountEntry(seg, frozen, bytes)
    entries.push(frozen)
  }

  return Object.freeze({
    kind: 'memory',
    policyOk: norm.ok,
    policyReason: norm.reason,
    append,
    list: () => entries.slice(),
    size: () => entries.length,
    segments: () => publicSegments(segments),
    stats: () =>
      Object.freeze({
        kind: 'memory',
        entries: entries.length,
        segments: segments.length,
        bytes: segments.reduce((n, s) => n + s.bytes, 0),
        loadErrors: Object.freeze([]),
      }),
  })
}

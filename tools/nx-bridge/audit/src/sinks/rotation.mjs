/**
 * Segment rotation policy shared by the memory and file sinks.
 *
 * Rotation never deletes or rewrites anything: it only decides when the next entry
 * starts a new segment. A segment closes when it holds `maxEntriesPerSegment`
 * entries (rotation by seq) or when the next serialized line would push it past
 * `maxBytesPerSegment` (rotation by size). A single line larger than the byte limit
 * still gets written, alone, in its own segment, so nothing is ever dropped.
 */
import { SINK_REASONS } from '../reason-codes.mjs'

export const ROTATION_DEFAULTS = Object.freeze({
  maxEntriesPerSegment: 10000,
  maxBytesPerSegment: 8 * 1024 * 1024,
})

/** Normalize a rotation policy. Returns `{ ok, policy, reason }`. */
export function normalizeRotation(input) {
  if (input === undefined || input === null) return Object.freeze({ ok: true, policy: ROTATION_DEFAULTS, reason: 'ok' })
  if (typeof input !== 'object' || Array.isArray(input)) {
    return Object.freeze({ ok: false, policy: null, reason: SINK_REASONS.policyInvalid })
  }
  const maxEntries = input.maxEntriesPerSegment ?? ROTATION_DEFAULTS.maxEntriesPerSegment
  const maxBytes = input.maxBytesPerSegment ?? ROTATION_DEFAULTS.maxBytesPerSegment
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    return Object.freeze({ ok: false, policy: null, reason: SINK_REASONS.policyInvalid })
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 64) {
    return Object.freeze({ ok: false, policy: null, reason: SINK_REASONS.policyInvalid })
  }
  return Object.freeze({
    ok: true,
    policy: Object.freeze({ maxEntriesPerSegment: maxEntries, maxBytesPerSegment: maxBytes }),
    reason: 'ok',
  })
}

/** True when a line of `lineBytes` must start a new segment after `segment`. */
export function shouldRotate(segment, lineBytes, policy) {
  if (!segment) return true
  if (segment.entries === 0) return false
  if (segment.entries >= policy.maxEntriesPerSegment) return true
  return segment.bytes + lineBytes > policy.maxBytesPerSegment
}

/** UTF-8 byte length of a string without Buffer (works in any JS runtime). */
export function utf8Length(s) {
  let n = 0
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0)
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return n
}

/** Serialize an entry as one JSONL line (with trailing newline). */
export function entryLine(entry) {
  return `${JSON.stringify(entry)}\n`
}

/** A fresh segment descriptor. */
export function newSegment(index, name = null) {
  return { index, name, firstSeq: null, lastSeq: null, entries: 0, bytes: 0 }
}

/** Account one written entry in a segment descriptor (mutates the descriptor). */
export function accountEntry(segment, entry, lineBytes) {
  if (segment.firstSeq === null) segment.firstSeq = entry.seq
  segment.lastSeq = entry.seq
  segment.entries++
  segment.bytes += lineBytes
  return segment
}

/** Frozen public copy of a segment descriptor list. */
export function publicSegments(segments) {
  return Object.freeze(segments.map((s) => Object.freeze({ ...s })))
}

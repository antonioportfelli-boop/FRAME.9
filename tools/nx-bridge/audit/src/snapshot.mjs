/**
 * Snapshot export / import.
 *
 * A snapshot is a self-verifying slice of the chain:
 *   { format, apiVersion, createdAt, anchor, head, range, entryCount,
 *     merkleRoot, entries, snapshotDigest }
 * `anchor` is the link immediately before the first exported entry (genesis for a
 * full export), so a slice can be verified on its own. `snapshotDigest` covers
 * every other field. Import re-verifies everything and re-scans for secrets; it
 * never trusts the embedded digests blindly and never rewrites existing history.
 */
import { NX_API_VERSION, canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { SNAPSHOT_REASONS as S } from './reason-codes.mjs'
import { GENESIS_ANCHOR, isValidAnchor, verifyChain } from './chain.mjs'
import { entriesRoot } from './receipt-proof.mjs'
import { scanSerialized } from './redaction.mjs'
import { cloneData, deepFreeze } from './deep-freeze.mjs'

export const SNAPSHOT_FORMAT = 'nx-audit-snapshot/v1'
export const SNAPSHOT_FIELDS = Object.freeze([
  'format',
  'apiVersion',
  'createdAt',
  'anchor',
  'head',
  'range',
  'entryCount',
  'merkleRoot',
  'entries',
  'snapshotDigest',
])

function withoutDigest(snapshot) {
  const out = {}
  for (const k of SNAPSHOT_FIELDS) if (k !== 'snapshotDigest') out[k] = snapshot[k]
  return out
}

/** Digest over every snapshot field except snapshotDigest itself. */
export function computeSnapshotDigest(snapshot) {
  return sha256Hex(canonicalize(withoutDigest(snapshot)))
}

/**
 * Export entries in `[fromSeq, toSeq]` (inclusive; defaults: whole list).
 * `anchor` is the link before the first entry of `entries` (genesis by default).
 * Returns `{ ok, snapshot, reason }`; refuses to export a range that does not verify.
 */
export function exportSnapshot(entries, { fromSeq, toSeq, anchor = GENESIS_ANCHOR, createdAt = null } = {}) {
  const list = Array.isArray(entries) ? entries : []
  if (!isValidAnchor(anchor)) return Object.freeze({ ok: false, snapshot: null, reason: S.rangeInvalid })
  const firstSeq = list.length ? list[0]?.seq : anchor.seq + 1
  const lastSeq = list.length ? list[list.length - 1]?.seq : anchor.seq
  const from = fromSeq === undefined ? firstSeq : fromSeq
  const to = toSeq === undefined ? lastSeq : toSeq
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return Object.freeze({ ok: false, snapshot: null, reason: S.rangeInvalid })
  if (list.length && (from < firstSeq || to > lastSeq || from > to + 1)) {
    return Object.freeze({ ok: false, snapshot: null, reason: S.rangeInvalid })
  }
  const whole = verifyChain(list, { anchor })
  if (!whole.ok && (whole.index < 0 || list[whole.index]?.seq <= to)) {
    return Object.freeze({ ok: false, snapshot: null, reason: S.chainInvalid })
  }
  const startIdx = list.findIndex((e) => e.seq === from)
  const slice = list.length && from <= to ? list.slice(startIdx, startIdx + (to - from + 1)) : []
  const sliceAnchor =
    startIdx > 0 ? { seq: list[startIdx - 1].seq, digest: list[startIdx - 1].digest } : { seq: anchor.seq, digest: anchor.digest }
  const head = slice.length ? { seq: slice[slice.length - 1].seq, digest: slice[slice.length - 1].digest } : { ...sliceAnchor }
  const snapshot = {
    format: SNAPSHOT_FORMAT,
    apiVersion: NX_API_VERSION,
    createdAt,
    anchor: sliceAnchor,
    head,
    range: { fromSeq: slice.length ? from : null, toSeq: slice.length ? to : null },
    entryCount: slice.length,
    merkleRoot: entriesRoot(slice),
    entries: slice.map(cloneData),
  }
  snapshot.snapshotDigest = computeSnapshotDigest(snapshot)
  return Object.freeze({ ok: true, snapshot: deepFreeze(snapshot), reason: 'ok' })
}

/**
 * Fully validate a snapshot object. Returns `{ ok, reason, verdict }` where
 * verdict is the chain verification result for the embedded entries.
 */
export function validateSnapshot(snapshot) {
  const fail = (reason, verdict = null) => Object.freeze({ ok: false, reason, verdict })
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return fail(S.formatInvalid)
  if (snapshot.format !== SNAPSHOT_FORMAT || snapshot.apiVersion !== NX_API_VERSION) return fail(S.formatInvalid)
  for (const k of Object.keys(snapshot)) if (!SNAPSHOT_FIELDS.includes(k)) return fail(S.formatInvalid)
  if (!Array.isArray(snapshot.entries) || !isValidAnchor(snapshot.anchor) || !isValidAnchor(snapshot.head)) return fail(S.formatInvalid)
  if (!snapshot.range || typeof snapshot.range !== 'object') return fail(S.formatInvalid)
  if (typeof snapshot.snapshotDigest !== 'string') return fail(S.formatInvalid)
  if (computeSnapshotDigest(snapshot) !== snapshot.snapshotDigest) return fail(S.digestMismatch)
  if (snapshot.entryCount !== snapshot.entries.length) return fail(S.countMismatch)
  const verdict = verifyChain(snapshot.entries, { anchor: snapshot.anchor })
  if (!verdict.ok) return fail(S.chainInvalid, verdict)
  if (verdict.head.seq !== snapshot.head.seq || verdict.head.digest !== snapshot.head.digest) return fail(S.headMismatch, verdict)
  const n = snapshot.entries.length
  const expectFrom = n ? snapshot.entries[0].seq : null
  const expectTo = n ? snapshot.entries[n - 1].seq : null
  if (snapshot.range.fromSeq !== expectFrom || snapshot.range.toSeq !== expectTo) return fail(S.rangeInvalid, verdict)
  if (entriesRoot(snapshot.entries) !== snapshot.merkleRoot) return fail(S.rootMismatch, verdict)
  if (scanSerialized(canonicalize(snapshot.entries)).length > 0) return fail(S.containsSecret, verdict)
  return Object.freeze({ ok: true, reason: 'ok', verdict })
}

/** Serialize a snapshot to canonical JSON text. */
export function snapshotToJson(snapshot) {
  return canonicalize(snapshot)
}

/** Parse snapshot JSON text. Returns `{ ok, snapshot, reason }`; never throws. */
export function parseSnapshotJson(text) {
  if (typeof text !== 'string' || text.length === 0) return Object.freeze({ ok: false, snapshot: null, reason: S.formatInvalid })
  try {
    const parsed = JSON.parse(text)
    return Object.freeze({ ok: true, snapshot: parsed, reason: 'ok' })
  } catch {
    return Object.freeze({ ok: false, snapshot: null, reason: S.formatInvalid })
  }
}

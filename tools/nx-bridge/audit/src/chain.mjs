/**
 * Hash-chain primitives for the audit log.
 *
 * Entry digest (frozen contract, INTEGRATION-API.md):
 *   digest = sha256(canonicalize({ seq, prevDigest, ts, actor, kind, payloadRedacted }))
 *
 * Index fields that callers query on (requestId, repo, siteId, receiptDigest) are
 * stored inside `payloadRedacted.ctx`, so they are covered by the digest, and are
 * mirrored at the top level of the entry for cheap filtering. `verifyChain` checks
 * the mirrors against the hashed copy, so editing a mirror is detected
 * (`mirror_mismatch`) even though the mirror itself is not hashed.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { isHexDigest } from '../_common/receipt-digest.mjs'
import { CHAIN_REASONS as C } from './reason-codes.mjs'
import { AUDIT_KINDS } from './taxonomy.mjs'
import { deepFreeze } from './deep-freeze.mjs'

export const ZERO_DIGEST = '0'.repeat(64)
export const GENESIS_ANCHOR = Object.freeze({ seq: 0, digest: ZERO_DIGEST })
export const MIRROR_FIELDS = Object.freeze(['requestId', 'repo', 'siteId', 'receiptDigest'])
export const ENTRY_FIELDS = Object.freeze([
  'seq',
  'ts',
  'actor',
  'kind',
  'requestId',
  'repo',
  'siteId',
  'receiptDigest',
  'payloadRedacted',
  'prevDigest',
  'digest',
])

/** The exact object that is hashed for an entry. */
export function digestInput({ seq, prevDigest, ts, actor, kind, payloadRedacted }) {
  return { seq, prevDigest, ts, actor, kind, payloadRedacted }
}

/** sha256 hex of the canonical digest input. Never throws (returns null on failure). */
export function computeEntryDigest(entry) {
  try {
    return sha256Hex(canonicalize(digestInput(entry)))
  } catch {
    return null
  }
}

/**
 * Build a frozen entry. `ctx` holds the mirrored index fields and is placed inside
 * payloadRedacted (so it is hashed); `data` is the redacted caller payload.
 */
export function buildEntry({ seq, prevDigest, ts, actor, kind, ctx, data }) {
  const fullCtx = {
    requestId: ctx?.requestId ?? '',
    repo: ctx?.repo ?? null,
    siteId: ctx?.siteId ?? null,
    receiptDigest: ctx?.receiptDigest ?? null,
  }
  const payloadRedacted = { ctx: fullCtx, data: data ?? {} }
  const entry = {
    seq,
    ts,
    actor,
    kind,
    requestId: fullCtx.requestId,
    repo: fullCtx.repo,
    siteId: fullCtx.siteId,
    receiptDigest: fullCtx.receiptDigest,
    payloadRedacted,
    prevDigest,
  }
  entry.digest = computeEntryDigest(entry)
  return deepFreeze(entry)
}

/** Structural check of one entry. Returns a CHAIN_REASONS code or null when well-formed. */
export function entryShapeError(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return C.malformedEntry
  if (!Number.isSafeInteger(entry.seq) || entry.seq < 1) return C.malformedEntry
  if (!isHexDigest(entry.prevDigest) || !isHexDigest(entry.digest)) return C.malformedEntry
  if (typeof entry.ts !== 'string' || !Number.isFinite(Date.parse(entry.ts))) return C.malformedEntry
  if (typeof entry.actor !== 'string' || entry.actor.length === 0) return C.malformedEntry
  const p = entry.payloadRedacted
  if (!p || typeof p !== 'object' || Array.isArray(p)) return C.malformedEntry
  if (!AUDIT_KINDS.includes(entry.kind)) return C.kindInvalid
  return null
}

function mirrorsMatch(entry) {
  const ctx = entry.payloadRedacted?.ctx
  if (!ctx || typeof ctx !== 'object') {
    // Entries written by the bare frozen kernel have no ctx; mirrors must then be absent/empty.
    return MIRROR_FIELDS.every((f) => entry[f] === undefined || entry[f] === null || entry[f] === '')
  }
  return MIRROR_FIELDS.every((f) => {
    const top = entry[f] === undefined ? null : entry[f]
    const hashed = ctx[f] === undefined ? null : ctx[f]
    if (f === 'requestId') return (top ?? '') === (hashed ?? '')
    return top === hashed
  })
}

/** Validate an anchor `{ seq, digest }`. */
export function isValidAnchor(anchor) {
  return Boolean(anchor) && Number.isSafeInteger(anchor.seq) && anchor.seq >= 0 && isHexDigest(anchor.digest)
}

/**
 * Check one entry against the expected previous link. Returns a reason code or null.
 * Exposed for the repair reporter, which classifies every entry independently.
 */
export function checkEntry(entry, expectedSeq, expectedPrev) {
  const shape = entryShapeError(entry)
  if (shape) return shape
  if (entry.seq < expectedSeq) return C.seqDuplicate
  if (entry.seq > expectedSeq) return C.seqGap
  if (entry.prevDigest !== expectedPrev) return C.prevLinkMismatch
  if (computeEntryDigest(entry) !== entry.digest) return C.digestMismatch
  if (!mirrorsMatch(entry)) return C.mirrorMismatch
  return null
}

/**
 * Verify an entry list. Never throws. Returns a frozen
 * `{ ok, breakAt, index, reason, length, head }` where `breakAt` is the seq of the
 * first bad entry (or anchor.seq + index + 1 when the entry has no usable seq),
 * `index` its array position (-1 when ok) and `head` the last verified link.
 */
export function verifyChain(entries, { anchor = GENESIS_ANCHOR } = {}) {
  if (!Array.isArray(entries)) {
    return Object.freeze({ ok: false, breakAt: 0, index: -1, reason: C.notArray, length: 0, head: GENESIS_ANCHOR })
  }
  if (!isValidAnchor(anchor)) {
    return Object.freeze({ ok: false, breakAt: 0, index: -1, reason: C.anchorInvalid, length: entries.length, head: GENESIS_ANCHOR })
  }
  let expectedSeq = anchor.seq + 1
  let prev = anchor.digest
  let head = Object.freeze({ seq: anchor.seq, digest: anchor.digest })
  for (let i = 0; i < entries.length; i++) {
    let reason
    try {
      reason = checkEntry(entries[i], expectedSeq, prev)
    } catch {
      reason = C.malformedEntry
    }
    if (reason) return Object.freeze({ ok: false, breakAt: safeSeq(entries[i], expectedSeq), index: i, reason, length: entries.length, head })
    prev = entries[i].digest
    head = Object.freeze({ seq: entries[i].seq, digest: prev })
    expectedSeq++
  }
  return Object.freeze({ ok: true, breakAt: 0, index: -1, reason: C.ok, length: entries.length, head })
}

/** The entry's own seq when readable and positive, else `fallback`. Never throws. */
function safeSeq(entry, fallback) {
  try {
    return Number.isSafeInteger(entry?.seq) && entry.seq > 0 ? entry.seq : fallback
  } catch {
    return fallback
  }
}

/** Head link of a (verified or not) entry list. */
export function chainHead(entries, anchor = GENESIS_ANCHOR) {
  if (!Array.isArray(entries) || entries.length === 0) return Object.freeze({ seq: anchor.seq, digest: anchor.digest })
  const last = entries[entries.length - 1]
  return Object.freeze({ seq: last?.seq ?? anchor.seq, digest: last?.digest ?? anchor.digest })
}

/**
 * Receipt inclusion proofs: show that a specific NxReceipt was logged.
 *
 * Proof contents:
 *   receiptDigest  sha256(canonicalize(receipt)) (shared receipt digest)
 *   entry          the full logged entry whose ctx.receiptDigest equals it
 *   leafIndex      position of that entry in the proven range
 *   treeSize       number of entries covered by the Merkle root
 *   auditPath      RFC 9162 inclusion path for entry.digest
 *   merkleRoot     root over all entry digests in the range
 *   head           { seq, digest } of the last entry covered
 *
 * A verifier needs only the receipt, the proof and (ideally) a trusted root it got
 * from somewhere else (e.g. a published snapshot head). No other entries required.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { isHexDigest, receiptDigest } from '../_common/receipt-digest.mjs'
import { PROOF_REASONS as P } from './reason-codes.mjs'
import { computeEntryDigest, entryShapeError } from './chain.mjs'
import { inclusionProof, merkleRoot, verifyInclusion } from './merkle.mjs'
import { deepFreeze, cloneData } from './deep-freeze.mjs'

export const RECEIPT_PROOF_FORMAT = 'nx-audit-receipt-proof/v1'
export const ENTRY_PROOF_FORMAT = 'nx-audit-entry-proof/v1'

function digestsOf(entries) {
  return entries.map((e) => (e && typeof e.digest === 'string' ? e.digest : null))
}

/**
 * Inclusion proof for the entry at `seq`. Returns `{ ok, proof, reason }`.
 * Fails (`proof_path_invalid`) if any covered entry lacks a valid digest.
 */
export function buildEntryProof(entries, seq) {
  const list = Array.isArray(entries) ? entries : []
  const index = list.findIndex((e) => e?.seq === seq)
  if (index < 0) return Object.freeze({ ok: false, proof: null, reason: P.indexOutOfRange })
  const digests = digestsOf(list)
  if (!digests.every(isHexDigest)) return Object.freeze({ ok: false, proof: null, reason: P.pathInvalid })
  const inc = inclusionProof(digests, index)
  if (!inc.ok) return Object.freeze({ ok: false, proof: null, reason: P.pathInvalid })
  const last = list[list.length - 1]
  const proof = {
    format: ENTRY_PROOF_FORMAT,
    entry: cloneData(list[index]),
    leafIndex: inc.leafIndex,
    treeSize: inc.treeSize,
    auditPath: [...inc.path],
    merkleRoot: inc.root,
    head: { seq: last.seq, digest: last.digest },
  }
  proof.proofDigest = sha256Hex(canonicalize(proof))
  return Object.freeze({ ok: true, proof: deepFreeze(proof), reason: 'ok' })
}

/** Verify an entry proof. Returns `{ ok, reason }`. Never throws. */
export function verifyEntryProof(proof, { trustedRoot = null } = {}) {
  try {
    if (!proof || (proof.format !== ENTRY_PROOF_FORMAT && proof.format !== RECEIPT_PROOF_FORMAT)) {
      return Object.freeze({ ok: false, reason: P.pathInvalid })
    }
    const e = proof.entry
    if (entryShapeError(e) || computeEntryDigest(e) !== e.digest) return Object.freeze({ ok: false, reason: P.entryMismatch })
    if (trustedRoot !== null && trustedRoot !== proof.merkleRoot) return Object.freeze({ ok: false, reason: P.rootMismatch })
    const ok = verifyInclusion({
      leaf: e.digest,
      leafIndex: proof.leafIndex,
      treeSize: proof.treeSize,
      path: proof.auditPath,
      root: proof.merkleRoot,
    })
    return Object.freeze({ ok, reason: ok ? 'ok' : P.pathInvalid })
  } catch {
    return Object.freeze({ ok: false, reason: P.pathInvalid })
  }
}

/**
 * Build a receipt proof. `receiptOrDigest` is an NxReceipt or its hex digest.
 * Returns `{ ok, proof, reason }`.
 */
export function buildReceiptProof(entries, receiptOrDigest) {
  const digest = typeof receiptOrDigest === 'string' ? receiptOrDigest : receiptDigest(receiptOrDigest)
  if (!isHexDigest(digest)) return Object.freeze({ ok: false, proof: null, reason: P.receiptInvalid })
  const list = Array.isArray(entries) ? entries : []
  const target = list.find((e) => e?.receiptDigest === digest && e?.payloadRedacted?.ctx?.receiptDigest === digest)
  if (!target) return Object.freeze({ ok: false, proof: null, reason: P.receiptNotLogged })
  const base = buildEntryProof(list, target.seq)
  if (!base.ok) return base
  const proof = { ...cloneData(base.proof), format: RECEIPT_PROOF_FORMAT, receiptDigest: digest }
  delete proof.proofDigest
  proof.proofDigest = sha256Hex(canonicalize(proof))
  return Object.freeze({ ok: true, proof: deepFreeze(proof), reason: 'ok' })
}

/**
 * Verify that `receipt` is proven by `proof`. Checks, in order: receipt digest,
 * entry binding (mirror + hashed ctx), entry self-digest, optional trusted root,
 * and the Merkle inclusion path. Returns `{ ok, reason }`. Never throws.
 */
export function verifyReceiptProof(receipt, proof, { trustedRoot = null } = {}) {
  try {
    const d = receiptDigest(receipt)
    if (!d) return Object.freeze({ ok: false, reason: P.receiptInvalid })
    if (!proof || proof.format !== RECEIPT_PROOF_FORMAT || proof.receiptDigest !== d) {
      return Object.freeze({ ok: false, reason: P.entryMismatch })
    }
    const e = proof.entry
    if (!e || e.receiptDigest !== d || e.payloadRedacted?.ctx?.receiptDigest !== d) {
      return Object.freeze({ ok: false, reason: P.entryMismatch })
    }
    return verifyEntryProof(proof, { trustedRoot })
  } catch {
    return Object.freeze({ ok: false, reason: P.pathInvalid })
  }
}

/** Merkle root over the digests of `entries` (null if any digest is invalid). */
export function entriesRoot(entries) {
  return merkleRoot(digestsOf(Array.isArray(entries) ? entries : []))
}

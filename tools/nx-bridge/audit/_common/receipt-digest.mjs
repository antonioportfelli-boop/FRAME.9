/**
 * Shared receipt digest (extension of the frozen BUILD-NX kernels).
 *
 * A receipt digest is sha256 hex over the canonical form of the full NxReceipt,
 * including its signature and nonce, so two receipts that differ in any field
 * (or that were signed with different secrets) never share a digest.
 * The digest is what the audit chain stores in `payloadRedacted.ctx.receiptDigest`.
 */
import { NX_RECEIPT_TYPES, NX_SOURCES, canonicalize, sha256Hex } from './integration-api.mjs'

export const RECEIPT_DIGEST_ALG = 'sha256/canonical-receipt/v1'

const RECEIPT_ID_RE = /^(nxr_[0-9a-f]{8,64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const HEX64_RE = /^[0-9a-f]{64}$/

/** True when `value` looks like an NxReceipt per INTEGRATION-API.md. Never throws. */
export function isReceiptShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (typeof value.id !== 'string' || !RECEIPT_ID_RE.test(value.id)) return false
  if (typeof value.ts !== 'string' || !Number.isFinite(Date.parse(value.ts))) return false
  if (!NX_SOURCES.includes(value.source)) return false
  if (!NX_RECEIPT_TYPES.includes(value.type)) return false
  if (!value.payloadRedacted || typeof value.payloadRedacted !== 'object') return false
  if (typeof value.nonce !== 'string' || !value.nonce) return false
  if (!value.signature || typeof value.signature !== 'object') return false
  return true
}

/** sha256 hex of canonicalize(receipt). Returns null for anything that is not a receipt. */
export function receiptDigest(receipt) {
  if (!isReceiptShape(receipt)) return null
  try {
    return sha256Hex(canonicalize(receipt))
  } catch {
    return null
  }
}

/** True when `value` is a lowercase 64-char hex digest. */
export function isHexDigest(value) {
  return typeof value === 'string' && HEX64_RE.test(value)
}

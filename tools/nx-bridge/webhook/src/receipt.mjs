/**
 * Canonical NxReceipt factory and verifier.
 *
 * A receipt is a frozen record that a verified delivery was accepted (or
 * denied). Fields follow INTEGRATION-API.md. The HMAC covers the *unsigned*
 * fields exactly as the shared kernel (`_common/webhook-receipt.mjs`) does:
 *
 *   canonicalize({ id, ts, source, type, payloadRedacted, nonce })
 *
 * The contract text lists { id, ts, source, type, payloadRedacted }; the
 * kernel also signs `nonce`, which this package keeps so a receipt cannot be
 * re-issued under a fresh nonce. Top-level mirrors (repo, ref, siteId,
 * deployId, previewUrl, action, status, requestId, seed) are duplicated inside
 * `payloadRedacted` so they are covered by the signature too; verifyReceipt
 * rejects a receipt whose mirrors disagree with the signed copy.
 *
 * Ids and nonces are derived deterministically from (seed, source, delivery
 * nonce) so the same delivery under the same seed yields a byte-identical
 * receipt.
 */
import {
  NX_ACTIONS,
  NX_RECEIPT_TYPES,
  NX_SOURCES,
  NX_STATUSES,
  canonicalize,
  hmacSha256Hex,
  redactValue,
  safeEqualHex,
  sha256Hex,
} from '../_common/integration-api.mjs'

export const RECEIPT_ID_RE = /^nxr_[0-9a-f]{32}$/
export const RECEIPT_NONCE_RE = /^nxn_[0-9a-f]{32}$/
const MIRROR_FIELDS = Object.freeze(['repo', 'ref', 'siteId', 'deployId', 'previewUrl', 'action', 'status', 'requestId', 'seed'])

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

export function unsignedView(receipt) {
  return {
    id: receipt.id,
    ts: receipt.ts,
    source: receipt.source,
    type: receipt.type,
    payloadRedacted: receipt.payloadRedacted,
    nonce: receipt.nonce,
  }
}

export function receiptSigningInput(receipt) {
  return canonicalize(unsignedView(receipt))
}

export function deriveReceiptId(seed, source, nonce) {
  return `nxr_${sha256Hex(canonicalize({ kind: 'receipt-id', seed: String(seed ?? ''), source, nonce })).slice(0, 32)}`
}

export function deriveReceiptNonce(source, nonce) {
  return `nxn_${sha256Hex(`${source}:${nonce}`).slice(0, 32)}`
}

/**
 * Create a factory bound to a receipt-signing secret and seed.
 * `build()` returns `{ ok: true, receipt }` or `{ ok: false, code, detail }`; never throws.
 */
export function createReceiptFactory({ secret, seed = '' } = {}) {
  function build({ ts, source, type, action = 'read', status = 'ok', refs = {}, requestId = '', fields = {}, event = null, nonce, extra = {} } = {}) {
    if (typeof secret !== 'string' || secret.length === 0) return { ok: false, code: 'missing_token', detail: 'receipt secret' }
    if (!NX_SOURCES.includes(source)) return { ok: false, code: 'malformed_input', detail: 'source' }
    if (!NX_RECEIPT_TYPES.includes(type)) return { ok: false, code: 'malformed_input', detail: 'type' }
    if (!NX_ACTIONS.includes(action)) return { ok: false, code: 'malformed_input', detail: 'action' }
    if (!NX_STATUSES.includes(status)) return { ok: false, code: 'malformed_input', detail: 'status' }
    if (typeof ts !== 'string' || !Number.isFinite(Date.parse(ts))) return { ok: false, code: 'malformed_input', detail: 'ts' }
    if (typeof nonce !== 'string' || nonce.length === 0) return { ok: false, code: 'malformed_input', detail: 'nonce' }
    const mirrors = {
      repo: refs.repo ?? null,
      ref: refs.ref ?? null,
      siteId: refs.siteId ?? null,
      deployId: refs.deployId ?? null,
      previewUrl: refs.previewUrl ?? null,
      action,
      status,
      requestId: String(requestId ?? ''),
      seed: String(seed ?? ''),
    }
    const payloadRedacted = redactValue({ event, fields, mirrors, ...extra })
    const receipt = {
      id: deriveReceiptId(seed, source, nonce),
      ts,
      source,
      type,
      ...mirrors,
      payloadRedacted,
      nonce: deriveReceiptNonce(source, nonce),
      signature: { alg: 'hmac-sha256', hex: '' },
    }
    receipt.signature.hex = hmacSha256Hex(secret, receiptSigningInput(receipt))
    return { ok: true, receipt: deepFreeze(receipt) }
  }
  return Object.freeze({ build, seed: String(seed ?? '') })
}

/** Verify a receipt object (or its JSON text). Never throws. */
export function verifyReceipt(input, secret) {
  let receipt = input
  if (typeof input === 'string') {
    try {
      receipt = JSON.parse(input)
    } catch {
      return { ok: false, code: 'malformed_input', detail: 'json' }
    }
  }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { ok: false, code: 'malformed_input', detail: 'not an object' }
  if (typeof secret !== 'string' || secret.length === 0) return { ok: false, code: 'missing_token', detail: 'secret' }
  if (typeof receipt.id !== 'string' || !RECEIPT_ID_RE.test(receipt.id)) return { ok: false, code: 'malformed_input', detail: 'id' }
  if (typeof receipt.nonce !== 'string' || !RECEIPT_NONCE_RE.test(receipt.nonce)) return { ok: false, code: 'malformed_input', detail: 'nonce' }
  if (!NX_SOURCES.includes(receipt.source) || !NX_RECEIPT_TYPES.includes(receipt.type)) return { ok: false, code: 'malformed_input', detail: 'source/type' }
  if (!receipt.signature || receipt.signature.alg !== 'hmac-sha256' || typeof receipt.signature.hex !== 'string') {
    return { ok: false, code: 'signature_invalid', detail: 'signature block' }
  }
  const expected = hmacSha256Hex(secret, receiptSigningInput(receipt))
  if (!safeEqualHex(expected, receipt.signature.hex)) return { ok: false, code: 'signature_invalid', detail: 'mismatch' }
  const mirrors = receipt.payloadRedacted?.mirrors
  if (!mirrors || typeof mirrors !== 'object') return { ok: false, code: 'signature_invalid', detail: 'no signed mirrors' }
  for (const f of MIRROR_FIELDS) {
    if (canonicalize(receipt[f] ?? null) !== canonicalize(mirrors[f] ?? null)) {
      return { ok: false, code: 'signature_invalid', detail: `unsigned mirror ${f} tampered` }
    }
  }
  return { ok: true, id: receipt.id }
}

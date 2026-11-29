/**
 * nx (internal heartbeat / control) webhook verification.
 *
 *   X-Nx-Signature: sha256=<64 lowercase hex>
 *   X-Nx-Timestamp: unix seconds or ISO-8601 instant
 *   X-Nx-Nonce:     16..128 chars [A-Za-z0-9_-]
 *   X-Nx-Event:     heartbeat | deny
 *
 * Signed content: "nx-v1\n" + timestamp + "\n" + nonce + "\n" + event + "\n" + rawBody
 *
 * Binding timestamp, nonce and event into the MAC means none of those headers
 * can be replaced (to refresh a stale delivery, mint a new nonce for a replay,
 * or turn a heartbeat into a deny) without invalidating the signature.
 */
import { parseTimestamp } from '../timestamp.mjs'
import { hmacSha256, safeEqualDigestHex } from './crypto.mjs'

export const NX_EVENTS = Object.freeze(['heartbeat', 'deny'])
const SIG_RE = /^sha256=([0-9a-f]{64})$/
const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/

export function nxSigningInput(timestamp, nonce, event) {
  return `nx-v1\n${timestamp}\n${nonce}\n${event}\n`
}

export function verifyNx({ bytes, headers, secret }) {
  if (headers.signature === null) return { ok: false, code: 'signature_invalid', detail: 'missing X-Nx-Signature' }
  const m = SIG_RE.exec(headers.signature)
  if (!m) return { ok: false, code: 'signature_invalid', detail: 'malformed X-Nx-Signature' }
  if (headers.timestamp === null) return { ok: false, code: 'timestamp_missing', detail: 'missing X-Nx-Timestamp' }
  if (headers.nonce === null || !NONCE_RE.test(headers.nonce)) return { ok: false, code: 'nonce_missing', detail: 'missing or malformed X-Nx-Nonce' }
  if (headers.event === null) return { ok: false, code: 'malformed_input', detail: 'missing X-Nx-Event' }
  const digest = hmacSha256(secret, nxSigningInput(headers.timestamp, headers.nonce, headers.event), bytes)
  if (!safeEqualDigestHex(digest, m[1])) return { ok: false, code: 'signature_invalid', detail: 'mismatch' }
  const timestampMs = parseTimestamp(headers.timestamp)
  if (timestampMs === null) return { ok: false, code: 'timestamp_missing', detail: 'malformed X-Nx-Timestamp' }
  if (!NX_EVENTS.includes(headers.event)) return { ok: false, code: 'unsupported_event', detail: `nx event ${headers.event}` }
  return {
    ok: true,
    nonce: headers.nonce,
    event: headers.event,
    timestampMs,
    requestId: headers.requestId && /^[A-Za-z0-9_.:-]{1,128}$/.test(headers.requestId) ? headers.requestId : headers.nonce,
    signatureHex: m[1],
  }
}

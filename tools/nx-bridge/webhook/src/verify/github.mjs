/**
 * GitHub webhook verification.
 *
 * - `X-Hub-Signature-256: sha256=<64 lowercase hex>` = HMAC-SHA256(secret, raw body bytes).
 * - The legacy `X-Hub-Signature` (sha1) is never accepted on its own; offering
 *   only sha1 is reported as `signature_downgrade`.
 * - `X-GitHub-Delivery` is the replay nonce; `X-GitHub-Event` names the event.
 * - GitHub sends no timestamp header, so replay protection for GitHub relies on
 *   the delivery-id nonce retained for `githubNonceTtlMs` (see README).
 */
import { hmacSha256, safeEqualDigestHex } from './crypto.mjs'

const SIG_RE = /^sha256=([0-9a-f]{64})$/
const EVENT_RE = /^[a-z][a-z_]{0,63}$/
const DELIVERY_RE = /^[0-9A-Za-z][0-9A-Za-z-]{7,63}$/

export function verifyGithub({ bytes, headers, secret }) {
  const sig = headers.signature
  if (sig === null) {
    if (headers.legacySignature !== null) return { ok: false, code: 'signature_downgrade', detail: 'sha1-only signature' }
    return { ok: false, code: 'signature_invalid', detail: 'missing X-Hub-Signature-256' }
  }
  const m = SIG_RE.exec(sig)
  if (!m) return { ok: false, code: 'signature_invalid', detail: 'malformed X-Hub-Signature-256' }
  const digest = hmacSha256(secret, bytes)
  if (!safeEqualDigestHex(digest, m[1])) return { ok: false, code: 'signature_invalid', detail: 'mismatch' }
  if (headers.delivery === null || !DELIVERY_RE.test(headers.delivery)) {
    return { ok: false, code: 'nonce_missing', detail: 'missing or malformed X-GitHub-Delivery' }
  }
  if (headers.event === null || !EVENT_RE.test(headers.event)) {
    return { ok: false, code: 'malformed_input', detail: 'missing or malformed X-GitHub-Event' }
  }
  return {
    ok: true,
    nonce: headers.delivery,
    event: headers.event,
    timestampMs: null,
    requestId: headers.delivery,
    signatureHex: m[1],
  }
}

/**
 * Netlify webhook verification (JWS, HS256).
 *
 * Netlify signs outgoing deploy notifications with a compact JWS in
 * `X-Webhook-Signature`. Claims: `iss: "netlify"` and `sha256: <hex of raw
 * body>`. We additionally honour `iat` / `exp` when present.
 *
 * Rejected explicitly:
 *   - `alg: none` and any non-HS256 algorithm (alg confusion)  -> signature_downgrade / signature_invalid
 *   - `crit` headers we do not understand                       -> signature_invalid
 *   - non-canonical base64url segments, extra segments          -> signature_invalid
 *   - duplicate keys in the JWS header or claims                -> duplicate_key
 *   - body hash mismatch (body swapped under a valid token)      -> signature_invalid
 */
import { sha256Hex } from '../../_common/integration-api.mjs'
import { base64urlDecode } from '../encoding.mjs'
import { parseStrictJson } from '../strict-json.mjs'
import { hmacSha256, safeEqualBytes, sha256HexBytes } from './crypto.mjs'

export const NETLIFY_ISSUER = 'netlify'
export const NETLIFY_EVENTS = Object.freeze([
  'deploy_building',
  'deploy_created',
  'deploy_failed',
  'deploy_locked',
  'deploy_unlocked',
  'deploy_request_pending',
  'deploy_request_accepted',
  'deploy_request_rejected',
])

const JWS_SEGMENT_MAX = 4096

function decodeJsonSegment(segment) {
  const buf = base64urlDecode(segment)
  if (!buf || buf.length === 0) return { ok: false, code: 'signature_invalid', detail: 'bad base64url segment' }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return { ok: false, code: 'signature_invalid', detail: 'segment not utf-8' }
  }
  const parsed = parseStrictJson(text, { maxDepth: 4, maxNodes: 64 })
  if (!parsed.ok) {
    const code = parsed.code === 'duplicate_key' || parsed.code === 'prototype_key' ? parsed.code : 'signature_invalid'
    return { ok: false, code, detail: `segment json: ${parsed.detail}` }
  }
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return { ok: false, code: 'signature_invalid', detail: 'segment not an object' }
  }
  return { ok: true, value: parsed.value }
}

export function verifyNetlify({ bytes, headers, secret, nowMs }) {
  const token = headers.signature
  if (token === null) return { ok: false, code: 'signature_invalid', detail: 'missing X-Webhook-Signature' }
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((p) => p.length > JWS_SEGMENT_MAX) || parts[0].length === 0 || parts[1].length === 0) {
    return { ok: false, code: 'signature_invalid', detail: 'not a compact JWS' }
  }
  const [h64, p64, s64] = parts
  const header = decodeJsonSegment(h64)
  if (!header.ok) return header
  const alg = header.value.alg
  // Classify `alg: none` (typically sent with an empty signature segment) before the signature shape check.
  if (typeof alg !== 'string' || alg.toLowerCase() === 'none') return { ok: false, code: 'signature_downgrade', detail: 'alg none' }
  if (s64.length === 0) return { ok: false, code: 'signature_invalid', detail: 'empty signature segment' }
  if (alg !== 'HS256') return { ok: false, code: 'signature_invalid', detail: `alg ${alg} not allowed` }
  if (header.value.typ !== undefined && header.value.typ !== 'JWT') return { ok: false, code: 'signature_invalid', detail: 'bad typ' }
  if (header.value.crit !== undefined) return { ok: false, code: 'signature_invalid', detail: 'crit not supported' }
  const sig = base64urlDecode(s64)
  if (!sig || sig.length !== 32) return { ok: false, code: 'signature_invalid', detail: 'bad signature length' }
  const expected = hmacSha256(secret, `${h64}.${p64}`)
  if (!safeEqualBytes(expected, sig)) return { ok: false, code: 'signature_invalid', detail: 'mismatch' }
  const claims = decodeJsonSegment(p64)
  if (!claims.ok) return claims
  if (claims.value.iss !== NETLIFY_ISSUER) return { ok: false, code: 'signature_invalid', detail: 'bad iss' }
  const bodyHash = claims.value.sha256
  if (typeof bodyHash !== 'string' || !/^[0-9a-f]{64}$/.test(bodyHash)) return { ok: false, code: 'signature_invalid', detail: 'bad sha256 claim' }
  if (bodyHash !== sha256HexBytes(bytes)) return { ok: false, code: 'signature_invalid', detail: 'body hash mismatch' }
  let timestampMs = null
  if (claims.value.iat !== undefined) {
    if (!Number.isSafeInteger(claims.value.iat) || claims.value.iat < 0) return { ok: false, code: 'signature_invalid', detail: 'bad iat' }
    timestampMs = claims.value.iat * 1000
  }
  if (claims.value.exp !== undefined) {
    if (!Number.isSafeInteger(claims.value.exp)) return { ok: false, code: 'signature_invalid', detail: 'bad exp' }
    if (Number.isFinite(nowMs) && nowMs >= claims.value.exp * 1000) return { ok: false, code: 'timestamp_window', detail: 'token expired' }
  }
  const event = headers.event
  if (event !== null && !NETLIFY_EVENTS.includes(event)) return { ok: false, code: 'unsupported_event', detail: `netlify event ${event}` }
  return {
    ok: true,
    nonce: `jws:${sha256Hex(token)}`,
    event,
    timestampMs,
    requestId: `netlify_${sha256Hex(token).slice(0, 24)}`,
    signatureHex: sig.toString('hex'),
  }
}

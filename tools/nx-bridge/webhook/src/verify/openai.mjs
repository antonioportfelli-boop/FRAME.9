/**
 * OpenAI webhook verification (Standard Webhooks scheme), used here against
 * the deterministic mock emitter only.
 *
 *   webhook-id:        message id, used as the replay nonce
 *   webhook-timestamp: unix seconds
 *   webhook-signature: space-separated list of `v1,<base64 HMAC-SHA256>`
 *   signed content:    `${id}.${timestamp}.${rawBody}`
 *
 * A `whsec_` secret is base64-decoded to its key bytes; any other secret is
 * used as UTF-8 bytes.
 */
import { base64Decode } from '../encoding.mjs'
import { parseUnixSeconds } from '../timestamp.mjs'
import { hmacSha256, safeEqualBytes } from './crypto.mjs'

const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/
const MAX_SIGNATURES = 8

/** Decode the configured secret to key bytes. Returns null when unusable. */
export function openaiKeyBytes(secret) {
  if (typeof secret !== 'string' || secret.length === 0) return null
  if (secret.startsWith('whsec_')) {
    const key = base64Decode(secret.slice(6))
    return key && key.length >= 16 ? key : null
  }
  return Buffer.from(secret, 'utf8')
}

export function parseSignatureList(value) {
  if (typeof value !== 'string') return { ok: false, detail: 'missing' }
  const entries = value.split(' ').filter((e) => e.length > 0)
  if (entries.length === 0) return { ok: false, detail: 'empty' }
  if (entries.length > MAX_SIGNATURES) return { ok: false, detail: 'too many signatures' }
  const v1 = []
  for (const e of entries) {
    const comma = e.indexOf(',')
    if (comma <= 0) return { ok: false, detail: 'malformed entry' }
    const version = e.slice(0, comma)
    const sig = e.slice(comma + 1)
    if (version !== 'v1') continue
    const bytes = base64Decode(sig)
    if (!bytes) return { ok: false, detail: 'bad base64' }
    v1.push(bytes)
  }
  return { ok: true, v1 }
}

export function verifyOpenai({ bytes, headers, secret }) {
  const key = openaiKeyBytes(secret)
  if (!key) return { ok: false, code: 'missing_token', detail: 'openai secret unusable' }
  if (headers.signature === null) return { ok: false, code: 'signature_invalid', detail: 'missing webhook-signature' }
  if (headers.id === null || !ID_RE.test(headers.id)) return { ok: false, code: 'nonce_missing', detail: 'missing or malformed webhook-id' }
  if (headers.timestamp === null) return { ok: false, code: 'timestamp_missing', detail: 'missing webhook-timestamp' }
  const timestampMs = parseUnixSeconds(headers.timestamp)
  if (timestampMs === null) return { ok: false, code: 'timestamp_missing', detail: 'malformed webhook-timestamp' }
  const list = parseSignatureList(headers.signature)
  if (!list.ok) return { ok: false, code: 'signature_invalid', detail: list.detail }
  if (list.v1.length === 0) return { ok: false, code: 'signature_invalid', detail: 'no v1 signature' }
  const expected = hmacSha256(key, `${headers.id}.${headers.timestamp}.`, bytes)
  let matched = false
  for (const candidate of list.v1) if (safeEqualBytes(expected, candidate)) matched = true
  if (!matched) return { ok: false, code: 'signature_invalid', detail: 'mismatch' }
  return {
    ok: true,
    nonce: headers.id,
    event: null,
    timestampMs,
    requestId: headers.id,
    signatureHex: expected.toString('hex'),
  }
}

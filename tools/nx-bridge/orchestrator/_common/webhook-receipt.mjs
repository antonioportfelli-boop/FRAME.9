/** Webhook + receipt helpers. HMAC-SHA256, replay window, redaction. */
// Local copy (BUILD-NX L02): verifyWebhook rebuilds the receipt from payloadRedacted; the frozen kernel passed `payload` as undefined and dropped it.
import {
  NX_RECEIPT_TYPES,
  NX_SOURCES,
  canonicalize,
  failClosed,
  hmacSha256Hex,
  makeId,
  ok,
  redactValue,
  rejected,
  safeEqualHex,
} from './integration-api.mjs'

export const DEFAULT_WINDOW_MS = 5 * 60 * 1000

export function buildReceipt({
  id,
  ts,
  source,
  type,
  action = 'read',
  status = 'ok',
  repo,
  ref,
  siteId,
  deployId,
  previewUrl,
  requestId,
  seed,
  payload,
  secret,
  nonce,
}) {
  if (!NX_SOURCES.includes(source) || !NX_RECEIPT_TYPES.includes(type)) return null
  const receipt = {
    id: id || makeId('nxr'),
    ts: ts || new Date().toISOString(),
    source,
    type,
    action,
    status,
    repo: repo ?? null,
    ref: ref ?? null,
    siteId: siteId ?? null,
    deployId: deployId ?? null,
    previewUrl: previewUrl ?? null,
    requestId: requestId ?? '',
    seed: seed ?? '',
    payloadRedacted: redactValue(payload ?? {}),
    nonce: nonce || makeId('nxn'),
    signature: { alg: 'hmac-sha256', hex: '' },
  }
  if (secret) {
    receipt.signature.hex = hmacSha256Hex(secret, canonicalize(unsigned(receipt)))
  }
  return Object.freeze(receipt)
}

function unsigned(receipt) {
  return {
    id: receipt.id,
    ts: receipt.ts,
    source: receipt.source,
    type: receipt.type,
    payloadRedacted: receipt.payloadRedacted,
    nonce: receipt.nonce,
  }
}

export function verifyWebhook(rawBody, headers, { secret, now = Date.now(), seenNonces, windowMs = DEFAULT_WINDOW_MS } = {}) {
  if (typeof rawBody !== 'string' || !rawBody) return failClosed('malformed_input')
  if (!secret) return failClosed('missing_token')
  let parsed
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return failClosed('malformed_input')
  }
  const sigHeader = headers?.['x-nx-signature'] || headers?.['X-Nx-Signature'] || parsed?.signature?.hex
  if (typeof sigHeader !== 'string') return failClosed('signature_invalid')
  const expected = hmacSha256Hex(secret, canonicalize(unsigned(parsed)))
  if (!safeEqualHex(expected, sigHeader) && !safeEqualHex(expected, String(sigHeader).replace(/^sha256=/i, ''))) {
    return failClosed('signature_invalid')
  }
  const tsMs = Date.parse(parsed.ts)
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > windowMs) return rejected('timestamp_window')
  if (seenNonces) {
    if (seenNonces.has(parsed.nonce)) return failClosed('replay')
    seenNonces.add(parsed.nonce)
  }
  return ok('read', { receipt: buildReceipt({ ...parsed, payload: parsed.payloadRedacted, secret }) }, { requestId: parsed.requestId, seed: parsed.seed })
}

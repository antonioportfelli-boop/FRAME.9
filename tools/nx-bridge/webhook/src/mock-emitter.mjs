/**
 * Deterministic mock emitter for tests and local demos.
 *
 * Produces `{ raw, headers }` pairs that the handler accepts, plus tampered
 * variants for every attack the verifier must reject. All identifiers are
 * derived from `seed` and an internal counter, timestamps from the injected
 * clock, so a test run is reproducible byte for byte. The emitter never opens
 * a socket; it only builds strings.
 *
 * Secrets are supplied by the caller. Tests derive obviously synthetic keys
 * with `syntheticSecret(label)`; nothing secret is stored in fixtures.
 */
import { createHmac } from 'node:crypto'
import { sha256Hex } from '../_common/integration-api.mjs'
import { readClock } from './clock.mjs'
import { base64urlEncode } from './encoding.mjs'
import { nxSigningInput } from './verify/nx.mjs'
import { openaiKeyBytes } from './verify/openai.mjs'
import { sha256HexBytes } from './verify/crypto.mjs'

/** Deterministic, clearly-labelled test secret. Not a real credential. */
export function syntheticSecret(label) {
  return `test-only-${sha256Hex(`nx-l07-synthetic:${label}`).slice(0, 40)}`
}

/** Deterministic Standard-Webhooks style `whsec_` secret for the OpenAI mock. */
export function syntheticWhsec(label) {
  return `whsec_${Buffer.from(sha256Hex(`nx-l07-synthetic-whsec:${label}`), 'hex').toString('base64')}`
}

function hmacHex(key, ...parts) {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest('hex')
}

function hmacB64(key, ...parts) {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest('base64')
}

function uuidFrom(hex) {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function createMockEmitter({ secrets = {}, clock, seed = 'mock' } = {}) {
  let counter = 0

  function nextHex() {
    counter += 1
    return sha256Hex(`${seed}:${counter}`)
  }

  function nowMs() {
    const t = readClock(clock)
    return t === null ? 0 : t
  }

  function github({ event = 'push', payload, rawBody, deliveryId, contentType = 'json', secret = secrets.github } = {}) {
    const json = JSON.stringify(payload ?? {})
    // `rawBody` is sent verbatim (already form-encoded when contentType is 'form').
    const raw = rawBody ?? (contentType === 'form' ? `payload=${encodeURIComponent(json)}` : json)
    const delivery = deliveryId ?? uuidFrom(nextHex())
    const headers = {
      'Content-Type': contentType === 'form' ? 'application/x-www-form-urlencoded' : 'application/json',
      'User-Agent': 'GitHub-Hookshot/mock',
      'X-GitHub-Event': event,
      'X-GitHub-Delivery': delivery,
      'X-GitHub-Hook-ID': '100000001',
      'X-Hub-Signature-256': `sha256=${hmacHex(secret ?? '', raw)}`,
    }
    return { raw, headers, deliveryId: delivery }
  }

  function netlifyToken({ raw, secret = secrets.netlify, alg = 'HS256', iss = 'netlify', iat, exp, bodyHash, extraHeader = {} }) {
    const header = base64urlEncode(JSON.stringify({ alg, typ: 'JWT', ...extraHeader }))
    const claims = { iss, sha256: bodyHash ?? sha256HexBytes(Buffer.from(raw, 'utf8')) }
    if (iat !== undefined && iat !== null) claims.iat = iat
    if (exp !== undefined && exp !== null) claims.exp = exp
    const body = base64urlEncode(JSON.stringify(claims))
    const sig = alg === 'none' ? '' : createHmac('sha256', secret ?? '').update(`${header}.${body}`).digest('base64url')
    return `${header}.${body}.${sig}`
  }

  function netlify({ payload, rawBody, event = 'deploy_created', secret = secrets.netlify, alg, iss, iat, exp, bodyHash, includeIat = true } = {}) {
    const raw = rawBody ?? JSON.stringify(payload ?? {})
    const issuedAt = iat ?? (includeIat ? Math.floor(nowMs() / 1000) : null)
    const token = netlifyToken({ raw, secret, alg, iss, iat: issuedAt, exp, bodyHash })
    const headers = {
      'content-type': 'application/json',
      'user-agent': 'Netlify/mock',
      'x-netlify-event': event,
      'x-webhook-signature': token,
    }
    return { raw, headers, token }
  }

  function openai({ payload, rawBody, secret = secrets.openai, id, timestampSec, extraSignatures = [] } = {}) {
    const raw = rawBody ?? JSON.stringify(payload ?? {})
    const msgId = id ?? `msg_${nextHex().slice(0, 24)}`
    const ts = String(timestampSec ?? Math.floor(nowMs() / 1000))
    const key = openaiKeyBytes(secret ?? '') ?? Buffer.alloc(32)
    const sig = hmacB64(key, `${msgId}.${ts}.`, raw)
    const headers = {
      'content-type': 'application/json',
      'webhook-id': msgId,
      'webhook-timestamp': ts,
      'webhook-signature': [...extraSignatures, `v1,${sig}`].join(' '),
    }
    return { raw, headers, id: msgId }
  }

  function nx({ payload, rawBody, event = 'heartbeat', secret = secrets.nx, nonce, timestamp, requestId } = {}) {
    const raw = rawBody ?? JSON.stringify(payload ?? {})
    const n = nonce ?? `nxnonce_${nextHex().slice(0, 32)}`
    const ts = timestamp ?? String(Math.floor(nowMs() / 1000))
    const sig = hmacHex(secret ?? '', nxSigningInput(ts, n, event), raw)
    const headers = {
      'content-type': 'application/json',
      'x-nx-event': event,
      'x-nx-nonce': n,
      'x-nx-timestamp': ts,
      'x-nx-signature': `sha256=${sig}`,
    }
    if (requestId) headers['x-nx-request-id'] = requestId
    return { raw, headers, nonce: n }
  }

  return Object.freeze({ github, netlify, netlifyToken, openai, nx, counter: () => counter })
}

/* ----------------------------- tamper helpers ----------------------------- */

function findHeader(headers, name) {
  return Object.keys(headers).find((k) => k.toLowerCase() === name)
}

/** Remove a header (case-insensitive). */
export function stripHeader(delivery, name) {
  const headers = { ...delivery.headers }
  const k = findHeader(headers, name.toLowerCase())
  if (k) delete headers[k]
  return { ...delivery, headers }
}

/** Replace (or add) a header value. */
export function setHeader(delivery, name, value) {
  const headers = { ...delivery.headers }
  const k = findHeader(headers, name.toLowerCase())
  if (k) delete headers[k]
  headers[name] = value
  return { ...delivery, headers }
}

/** Add a second copy of a header with a different case, as a smuggling attempt. */
export function duplicateHeader(delivery, name, value) {
  const headers = { ...delivery.headers }
  const k = findHeader(headers, name.toLowerCase())
  const alt = k === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase()
  headers[alt] = value ?? (k ? headers[k] : '')
  return { ...delivery, headers }
}

/** Replace the raw body while keeping all headers (signature now stale). */
export function replaceBody(delivery, raw) {
  return { ...delivery, raw }
}

/** Flip one byte of the body at `index` (default: middle). */
export function flipBodyByte(delivery, index) {
  const buf = Buffer.from(delivery.raw, 'utf8')
  const i = index ?? Math.floor(buf.length / 2)
  buf[i] = buf[i] ^ 0x01
  return { ...delivery, raw: buf }
}

/**
 * Insert a duplicate top-level key into a JSON body *without* changing the
 * signature recipe: callers re-sign through the emitter with the returned raw
 * string to prove the strict parser (not the HMAC) rejects it.
 */
export function withDuplicateKey(jsonText, key, value) {
  const trimmed = jsonText.trim()
  if (!trimmed.startsWith('{')) return jsonText
  const inner = trimmed.slice(1)
  const sep = inner.trim().startsWith('}') ? '' : ','
  return `{${JSON.stringify(key)}:${JSON.stringify(value)}${sep}${inner}`
}

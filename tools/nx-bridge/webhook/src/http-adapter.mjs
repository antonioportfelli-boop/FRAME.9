/**
 * Optional Node `http` request-listener adapter.
 *
 * `createHttpAdapter()` returns `(req, res) => Promise<envelope>` suitable for
 * `http.createServer(listener)`. This module never creates a server, never
 * calls `listen()` and imports nothing from `node:http`/`node:net`: binding a
 * port is the deployer's decision and is out of scope this wave. Tests drive
 * the listener with in-memory request/response doubles.
 *
 * Responses are minimal JSON `{ status, reason, receiptId }`; the receipt
 * body, verifier details and headers are never echoed back to the sender.
 */
import { failClosed } from '../_common/integration-api.mjs'
import { httpStatusFor } from './reasons.mjs'

export const DEFAULT_ROUTES = Object.freeze({
  '/webhooks/github': 'github',
  '/webhooks/netlify': 'netlify',
  '/webhooks/openai': 'openai',
  '/webhooks/nx': 'nx',
})
export const DEFAULT_ADAPTER_MAX_BYTES = 1024 * 1024

function routeFor(routes, url) {
  if (typeof url !== 'string') return null
  const path = url.split('?', 1)[0]
  return Object.prototype.hasOwnProperty.call(routes, path) ? routes[path] : null
}

function send(res, code, body, extraHeaders = {}) {
  try {
    if (res.headersSent || res.writableEnded) return
    const text = JSON.stringify(body)
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': String(Buffer.byteLength(text)),
      ...extraHeaders,
    })
    res.end(text)
  } catch {
    // Response object misbehaved; nothing more we can safely do.
  }
}

/** Collect a request body with a hard byte cap. Resolves { ok, bytes } or { ok: false, code }. */
export async function collectBody(req, maxBytes) {
  const chunks = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        if (typeof req.destroy === 'function') req.destroy()
        return { ok: false, code: 'body_too_large' }
      }
      chunks.push(buf)
    }
  } catch {
    return { ok: false, code: 'malformed_input' }
  }
  return { ok: true, bytes: Buffer.concat(chunks, total) }
}

export function createHttpAdapter({ handler, routes = DEFAULT_ROUTES, maxBodyBytes = DEFAULT_ADAPTER_MAX_BYTES } = {}) {
  const cap = Number.isSafeInteger(maxBodyBytes) && maxBodyBytes > 0 ? maxBodyBytes : DEFAULT_ADAPTER_MAX_BYTES

  return async function listener(req, res) {
    try {
      if (!handler || typeof handler.handle !== 'function') {
        const env = failClosed('missing_token')
        send(res, 503, { status: env.status, reason: env.reason, receiptId: null })
        return env
      }
      const source = routeFor(routes, req?.url)
      if (!source) {
        const env = failClosed('unknown_source')
        send(res, 404, { status: env.status, reason: 'not_found', receiptId: null })
        return env
      }
      if (req.method !== 'POST') {
        const env = failClosed('malformed_input')
        send(res, 405, { status: env.status, reason: 'method_not_allowed', receiptId: null }, { allow: 'POST' })
        return env
      }
      const declared = req.headers?.['content-length']
      if (declared !== undefined && /^[0-9]+$/.test(String(declared)) && Number(declared) > cap) {
        const env = failClosed('body_too_large')
        send(res, 413, { status: 'reject', reason: 'body_too_large', receiptId: null })
        return env
      }
      const body = await collectBody(req, cap)
      if (!body.ok) {
        send(res, httpStatusFor(body.code), { status: 'reject', reason: body.code, receiptId: null })
        return failClosed(body.code)
      }
      const headers = Array.isArray(req.rawHeaders) && req.rawHeaders.length ? req.rawHeaders : req.headers
      const env = handler.handle(body.bytes, headers, { expectedSource: source })
      const extra = {}
      if (env.reason === 'rate_limited' && Number.isFinite(env.output?.retryAfterMs)) {
        extra['retry-after'] = String(Math.max(1, Math.ceil(env.output.retryAfterMs / 1000)))
      }
      send(res, httpStatusFor(env.reason), { status: env.status, reason: env.reason, receiptId: env.receipt?.id ?? null }, extra)
      return env
    } catch {
      const env = failClosed('internal_error')
      send(res, 500, { status: env.status, reason: env.reason, receiptId: null })
      return env
    }
  }
}

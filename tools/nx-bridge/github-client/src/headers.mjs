/**
 * Request header construction. Header names are emitted in their canonical
 * GitHub casing; the transport receives a plain object.
 */

import { ACCEPT_MEDIA_TYPES, DEFAULT_ACCEPT, DEFAULT_API_VERSION, SUPPORTED_API_VERSIONS, USER_AGENT } from './constants.mjs'

const ACCEPT_VALUES = new Set(Object.values(ACCEPT_MEDIA_TYPES))

/**
 * Resolves the caller's `accept` option. Accepts a short alias (`raw`, `diff`)
 * or a full media type from the allow-list. Returns `null` when invalid.
 */
export function resolveAccept(accept) {
  if (accept === undefined || accept === null || accept === '') return DEFAULT_ACCEPT
  if (typeof accept !== 'string') return null
  if (Object.prototype.hasOwnProperty.call(ACCEPT_MEDIA_TYPES, accept)) return ACCEPT_MEDIA_TYPES[accept]
  if (ACCEPT_VALUES.has(accept)) return accept
  return null
}

export function resolveApiVersion(version) {
  if (version === undefined || version === null || version === '') return DEFAULT_API_VERSION
  if (typeof version !== 'string') return null
  return SUPPORTED_API_VERSIONS.includes(version) ? version : null
}

/**
 * @param {object} input
 * @param {string} input.accept resolved media type
 * @param {string} input.apiVersion resolved API version
 * @param {string|null} input.authorization `Bearer ...` or null
 * @param {string|null} [input.ifNoneMatch] cached ETag
 * @param {string} [input.userAgent]
 */
export function buildRequestHeaders({ accept, apiVersion, authorization, ifNoneMatch, userAgent }) {
  const headers = {
    Accept: accept || DEFAULT_ACCEPT,
    'X-GitHub-Api-Version': apiVersion || DEFAULT_API_VERSION,
    'User-Agent': typeof userAgent === 'string' && userAgent ? userAgent : USER_AGENT,
  }
  if (authorization) headers.Authorization = authorization
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch
  return headers
}

/** Copy of `headers` with credentials replaced, safe for receipts and audit. */
export function redactRequestHeaders(headers) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') {
      out[key] = value ? '[REDACTED]' : value
    } else {
      out[key] = value
    }
  }
  return out
}

/**
 * Normalises a transport response header bag to lower-case keys with string
 * values. Accepts a plain object, a `Map`, or a WHATWG `Headers`-like object.
 */
export function normaliseResponseHeaders(headers) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  try {
    const entries = typeof headers.entries === 'function' && !Array.isArray(headers) ? [...headers.entries()] : Object.entries(headers)
    for (const [key, value] of entries) {
      if (typeof key !== 'string') continue
      if (value === undefined || value === null) continue
      out[key.toLowerCase()] = Array.isArray(value) ? value.map(String).join(', ') : String(value)
    }
  } catch {
    return {}
  }
  return out
}

export function pickHeaders(normalised, allowList) {
  const out = {}
  for (const name of allowList) {
    if (normalised[name] !== undefined) out[name] = normalised[name]
  }
  return out
}

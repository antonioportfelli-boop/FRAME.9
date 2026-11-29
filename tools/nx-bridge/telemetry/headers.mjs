/** Header capture rules. Accidental Authorization headers must never reach an exporter. */
import { redactString, isForbiddenKey } from './redaction.mjs'

const PUBLIC_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'cache-control',
  'content-type',
  'etag',
  'link',
  'retry-after',
  'user-agent',
  'x-github-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-used',
  'x-ratelimit-resource',
  'x-request-id',
])

export function normalizeHeaderName(name) {
  return String(name || '').trim().toLowerCase()
}

export function isPublicHeader(name) {
  return PUBLIC_HEADERS.has(normalizeHeaderName(name))
}

export function isBlockedHeader(name) {
  const n = normalizeHeaderName(name)
  if (!n) return true
  if (isForbiddenKey(n)) return true
  if (n.endsWith('-authorization') || n.endsWith('-token') || n.endsWith('-secret') || n.endsWith('-key')) return true
  return false
}

/**
 * Project a header map down to the public allow-list and redact residual values.
 * Blocked or unknown headers are dropped, never echoed.
 */
export function publicHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    const name = normalizeHeaderName(k)
    if (!isPublicHeader(name) || isBlockedHeader(name)) continue
    if (typeof v === 'string') out[name] = redactString(v)
    else if (typeof v === 'number' && Number.isFinite(v)) out[name] = v
    else if (typeof v === 'string') out[name] = redactString(String(v))
  }
  return out
}

/** Extract rate-limit gauges from a (possibly dirty) header map. */
export function rateLimitFromHeaders(headers) {
  const pub = publicHeaders(headers)
  const remaining = toInt(pub['x-ratelimit-remaining'])
  const limit = toInt(pub['x-ratelimit-limit'])
  const reset = toInt(pub['x-ratelimit-reset'])
  const used = toInt(pub['x-ratelimit-used'])
  return Object.freeze({
    remaining,
    limit,
    reset,
    used,
    resource: typeof pub['x-ratelimit-resource'] === 'string' ? pub['x-ratelimit-resource'] : null,
  })
}

function toInt(value) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.trunc(n)
}

export function retryAfterMs(headers, nowMs) {
  const pub = publicHeaders(headers)
  const raw = pub['retry-after']
  if (raw === undefined) return null
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.trunc(seconds * 1000)
  if (typeof raw === 'string') {
    const at = Date.parse(raw)
    if (Number.isFinite(at) && Number.isFinite(Number(nowMs))) {
      const delta = at - Number(nowMs)
      return delta >= 0 ? delta : 0
    }
  }
  return null
}

export { PUBLIC_HEADERS }

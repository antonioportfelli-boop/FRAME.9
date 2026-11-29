/**
 * Header normalisation and per-provider header maps.
 *
 * Accepts the three shapes callers realistically have:
 *   - a plain object (`{ 'X-Hub-Signature-256': 'sha256=…' }`), values may be
 *     strings, numbers or arrays (Node's `IncomingMessage.headers`),
 *   - a flat raw array (`['X-A', '1', 'X-B', '2']`, Node's `rawHeaders`) or an
 *     array of `[name, value]` pairs,
 *   - a `Headers`-like object exposing `entries()`.
 *
 * Names are lower-cased. A name that appears more than once (case-insensitive
 * or as an array with several entries) is recorded in `duplicates`, so the
 * verifier can refuse an ambiguous security header instead of silently
 * choosing one copy.
 */

export const MAX_HEADER_VALUE_LENGTH = 8192
export const MAX_HEADER_COUNT = 256

export const HEADER_MAPS = Object.freeze({
  github: Object.freeze({
    signature: 'x-hub-signature-256',
    legacySignature: 'x-hub-signature',
    event: 'x-github-event',
    delivery: 'x-github-delivery',
    hookId: 'x-github-hook-id',
    targetType: 'x-github-hook-installation-target-type',
    targetId: 'x-github-hook-installation-target-id',
    userAgent: 'user-agent',
  }),
  netlify: Object.freeze({
    signature: 'x-webhook-signature',
    event: 'x-netlify-event',
    userAgent: 'user-agent',
  }),
  openai: Object.freeze({
    signature: 'webhook-signature',
    id: 'webhook-id',
    timestamp: 'webhook-timestamp',
    userAgent: 'user-agent',
  }),
  nx: Object.freeze({
    signature: 'x-nx-signature',
    timestamp: 'x-nx-timestamp',
    nonce: 'x-nx-nonce',
    event: 'x-nx-event',
    requestId: 'x-nx-request-id',
  }),
})

/** Headers whose duplication is always treated as an attack. */
export const SECURITY_HEADERS = Object.freeze(
  [
    ...new Set(
      Object.values(HEADER_MAPS).flatMap((m) =>
        Object.entries(m)
          .filter(([k]) => k !== 'userAgent')
          .map(([, v]) => v),
      ),
    ),
    'content-type',
    'content-length',
  ].sort(),
)

/** Header families used for source detection: signature headers are decisive. */
const SIGNATURE_HEADERS = Object.freeze({
  github: ['x-hub-signature-256', 'x-hub-signature'],
  netlify: ['x-webhook-signature'],
  openai: ['webhook-signature'],
  nx: ['x-nx-signature'],
})

const HINT_HEADERS = Object.freeze({
  github: ['x-github-event', 'x-github-delivery', 'x-github-hook-id'],
  netlify: ['x-netlify-event'],
  openai: ['webhook-id', 'webhook-timestamp'],
  nx: ['x-nx-event', 'x-nx-nonce', 'x-nx-timestamp'],
})

function* iterateHeaderInput(input) {
  if (Array.isArray(input)) {
    if (input.length > 0 && Array.isArray(input[0])) {
      for (const pair of input) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError('bad header pair')
        yield [pair[0], pair[1]]
      }
      return
    }
    if (input.length % 2 !== 0) throw new TypeError('odd raw header array')
    for (let i = 0; i < input.length; i += 2) yield [input[i], input[i + 1]]
    return
  }
  if (input && typeof input.entries === 'function' && typeof input.get === 'function') {
    for (const [k, v] of input.entries()) yield [k, v]
    return
  }
  for (const k of Object.keys(input)) yield [k, input[k]]
}

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if ((c < 0x20 && c !== 0x09) || c === 0x7f) return true
  }
  return false
}

/**
 * Normalise headers. Never throws.
 * @returns {{ ok: true, map: Map<string,string>, duplicates: string[] } | { ok: false, code: string, detail: string }}
 */
export function normalizeHeaders(input) {
  if (input === null || input === undefined) return { ok: true, map: new Map(), duplicates: [] }
  if (typeof input !== 'object') return { ok: false, code: 'malformed_input', detail: 'headers must be an object' }
  const map = new Map()
  const duplicates = new Set()
  let count = 0
  try {
    for (const [rawName, rawValue] of iterateHeaderInput(input)) {
      count += 1
      if (count > MAX_HEADER_COUNT) return { ok: false, code: 'header_invalid', detail: 'too many headers' }
      if (typeof rawName !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(rawName)) {
        return { ok: false, code: 'header_invalid', detail: 'bad header name' }
      }
      const name = rawName.toLowerCase()
      const values = Array.isArray(rawValue) ? rawValue : [rawValue]
      for (const v of values) {
        if (v === undefined || v === null) continue
        if (typeof v !== 'string' && typeof v !== 'number') return { ok: false, code: 'header_invalid', detail: `bad value for ${name}` }
        const value = String(v).trim()
        if (value.length > MAX_HEADER_VALUE_LENGTH) return { ok: false, code: 'header_invalid', detail: `${name} too long` }
        if (hasControlChars(value)) return { ok: false, code: 'header_invalid', detail: `${name} has control characters` }
        if (map.has(name)) {
          duplicates.add(name)
          continue
        }
        map.set(name, value)
      }
    }
  } catch {
    return { ok: false, code: 'malformed_input', detail: 'headers could not be iterated' }
  }
  return { ok: true, map, duplicates: [...duplicates].sort() }
}

/** Return duplicated security headers (subset of `duplicates`). */
export function securityDuplicates(duplicates) {
  return duplicates.filter((d) => SECURITY_HEADERS.includes(d))
}

/**
 * Identify the provider family. Signature headers decide; hint headers are
 * only used when no signature header is present (so a stripped signature is
 * still attributed to its provider and fails as `signature_invalid`).
 */
export function detectSource(map, expectedSource = null) {
  const bySignature = Object.keys(SIGNATURE_HEADERS).filter((src) => SIGNATURE_HEADERS[src].some((h) => map.has(h)))
  if (bySignature.length > 1) return { ok: false, code: 'ambiguous_source', detail: bySignature.join(',') }
  let detected = bySignature[0] ?? null
  if (!detected) {
    const byHint = Object.keys(HINT_HEADERS).filter((src) => HINT_HEADERS[src].some((h) => map.has(h)))
    if (byHint.length > 1) return { ok: false, code: 'ambiguous_source', detail: byHint.join(',') }
    detected = byHint[0] ?? null
  }
  if (expectedSource) {
    if (detected && detected !== expectedSource) return { ok: false, code: 'source_mismatch', detail: `${detected}!=${expectedSource}` }
    return { ok: true, source: expectedSource, viaRoute: true }
  }
  if (!detected) return { ok: false, code: 'unknown_source', detail: 'no provider headers' }
  return { ok: true, source: detected, viaRoute: false }
}

/** Read every mapped header for a source into a plain object of name -> value|null. */
export function pickHeaders(map, source) {
  const spec = HEADER_MAPS[source]
  const out = {}
  if (!spec) return out
  for (const [field, name] of Object.entries(spec)) out[field] = map.has(name) ? map.get(name) : null
  return out
}

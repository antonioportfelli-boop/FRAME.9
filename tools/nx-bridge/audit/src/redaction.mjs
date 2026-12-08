/**
 * Redaction engine for audit payloads.
 *
 * Two independent layers, both applied to every payload before it is hashed:
 *  1. Key-name scrubbing: any object key (or header-pair name) whose folded,
 *     separator-free form looks like a credential name has its value replaced.
 *  2. Value-shape scrubbing: every string is folded (NFKC + homoglyphs + invisible
 *     characters removed) and scanned for token prefixes, auth schemes, JWTs, PEM
 *     private keys, URL credentials, credential query parameters, header lines and
 *     high-entropy base64-ish runs. Matches are cut out of the ORIGINAL string.
 *
 * The engine never throws and never mutates its input. It is total over JSON-ish
 * values and degrades gracefully on cycles, deep nesting, binary data and exotic
 * objects. `REDACTED` is the only replacement marker so downstream scanners
 * (including the frozen kernel's `containsSecretShape`) never see a secret shape.
 */
import { SECRET_KEY_RE } from '../_common/integration-api.mjs'
import { compactKey, fold, foldWithMap, originalRange } from './unicode-fold.mjs'

export const REDACTED = '[REDACTED]'
export const CIRCULAR = '[CIRCULAR]'
export const DEPTH_MARKER = '[TRUNCATED_DEPTH]'

export const REDACTION_DEFAULTS = Object.freeze({
  maxDepth: 32,
  maxStringLength: 8192,
  maxArrayLength: 1000,
  maxKeys: 1000,
  entropyMinLength: 32,
  entropyMinBits: 3.5,
})

/** Compact (folded, lowercased, separator-free) key fragments that mark a credential. */
export const SECRET_KEY_FRAGMENTS = Object.freeze([
  'token',
  'secret',
  'authorization',
  'password',
  'passwd',
  'passphrase',
  'apikey',
  'cookie',
  'privatekey',
  'accesskey',
  'credential',
  'sessionid',
  'bearer',
])

/** Compact keys that are credentials only when they match exactly. */
export const SECRET_KEY_EXACT = Object.freeze(['pwd', 'pass', 'auth', 'sig', 'key', 'jwt', 'otp', 'pin'])

/**
 * Value-shape rules applied to the folded skeleton of each string. Each rule has a
 * `name` (reported in redaction reports, never the matched text) and a global regex
 * whose whole match is cut. Look-behinds keep context (scheme, header name, query
 * key) readable while removing only the credential.
 */
export const VALUE_RULES = Object.freeze([
  Object.freeze({ name: 'pem_private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g }),
  Object.freeze({ name: 'openai_key', re: /(?<![A-Za-z0-9])sk-(?:proj-|live-|test-|svcacct-|admin-)?[A-Za-z0-9_-]{8,}/gi }),
  Object.freeze({ name: 'github_token', re: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{8,}/gi }),
  Object.freeze({ name: 'github_pat', re: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{8,}/gi }),
  Object.freeze({ name: 'netlify_token', re: /(?<![A-Za-z0-9])nf(?:p|c|o|u)?_[A-Za-z0-9]{8,}/gi }),
  Object.freeze({ name: 'slack_token', re: /(?<![A-Za-z0-9])xox[abprse]-[A-Za-z0-9-]{8,}/gi }),
  Object.freeze({ name: 'aws_access_key', re: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g }),
  Object.freeze({ name: 'jwt', re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g }),
  Object.freeze({ name: 'auth_scheme', re: /(?<![A-Za-z0-9])(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi }),
  Object.freeze({ name: 'url_userinfo', re: /(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+(?=@)/gi }),
  Object.freeze({
    name: 'query_credential',
    re: /(?<=[?&;](?:access_token|refresh_token|id_token|token|api_key|apikey|key|secret|client_secret|password|passwd|sig|signature|code|auth)=)[^&#\s"']+/gi,
  }),
  Object.freeze({
    name: 'header_line',
    re: /(?<=^[ \t]*(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-netlify-token|x-github-token|private-token)[ \t]*:[ \t]*)\S[^\r\n]*/gim,
  }),
])

const BASE64ISH_RE = /[A-Za-z0-9+/_-]{32,}={0,2}/g
// A match that consists only of redaction markers is already clean; without this a
// second pass over redacted output (e.g. `?token=[REDACTED]`) would flag itself.
const MARKER_ONLY_RE = /^(?:\[REDACTED(?:_KEY_\d+)?\])+$/
const HEXISH_RE = /^[0-9a-fA-F-]+$/

/** Shannon entropy in bits per character. */
export function shannonEntropy(s) {
  if (typeof s !== 'string' || s.length === 0) return 0
  const counts = new Map()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const c of counts.values()) {
    const p = c / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/**
 * True when `run` looks like an opaque credential: long, mixes upper, lower and
 * digits, is not pure hex (commit SHAs, digests, Netlify ids, UUIDs stay readable)
 * and has high per-character entropy.
 */
export function isBase64ishSecret(run, opts = REDACTION_DEFAULTS) {
  if (typeof run !== 'string') return false
  const body = run.replace(/=+$/, '')
  if (body.length < (opts.entropyMinLength ?? REDACTION_DEFAULTS.entropyMinLength)) return false
  if (HEXISH_RE.test(body)) return false
  if (!/[a-z]/.test(body) || !/[A-Z]/.test(body) || !/[0-9]/.test(body)) return false
  return shannonEntropy(body) >= (opts.entropyMinBits ?? REDACTION_DEFAULTS.entropyMinBits)
}

/** True when an object key / header name denotes a credential. */
export function isSecretKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false
  if (SECRET_KEY_RE.test(fold(key))) return true
  const compact = compactKey(key)
  if (SECRET_KEY_EXACT.includes(compact)) return true
  return SECRET_KEY_FRAGMENTS.some((f) => compact.includes(f))
}

function mergeRanges(ranges) {
  if (ranges.length < 2) return ranges
  const sorted = ranges.slice().sort((a, b) => a.start - b.start || b.end - a.end)
  const out = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    const top = out[out.length - 1]
    if (cur.start <= top.end) {
      if (cur.end > top.end) top.end = cur.end
      for (const r of cur.rules) if (!top.rules.includes(r)) top.rules.push(r)
    } else {
      out.push(cur)
    }
  }
  return out
}

/**
 * Find secret ranges in `input`. Returns original-string ranges
 * `[{ start, end, rules: [ruleName] }]`, merged and sorted. Never throws.
 */
export function findSecretRanges(input, opts = REDACTION_DEFAULTS) {
  if (typeof input !== 'string' || input.length === 0) return []
  const { folded, map } = foldWithMap(input)
  const found = []
  for (const rule of VALUE_RULES) {
    rule.re.lastIndex = 0
    let m
    while ((m = rule.re.exec(folded)) !== null) {
      if (m[0].length === 0) {
        rule.re.lastIndex++
        continue
      }
      if (MARKER_ONLY_RE.test(m[0])) continue
      const [start, end] = originalRange(map, m.index, m.index + m[0].length, input.length)
      if (end > start) found.push({ start, end, rules: [rule.name] })
    }
  }
  BASE64ISH_RE.lastIndex = 0
  let b
  while ((b = BASE64ISH_RE.exec(folded)) !== null) {
    if (isBase64ishSecret(b[0], opts)) {
      const [start, end] = originalRange(map, b.index, b.index + b[0].length, input.length)
      if (end > start) found.push({ start, end, rules: ['base64ish_entropy'] })
    }
  }
  return mergeRanges(found)
}

/** True when the string contains any secret shape after folding. */
export function isSecretLike(input, opts = REDACTION_DEFAULTS) {
  return findSecretRanges(input, opts).length > 0
}

/** Redact secret shapes inside one string. Returns `{ value, rules }`. */
export function redactString(input, opts = REDACTION_DEFAULTS) {
  if (typeof input !== 'string') return { value: input, rules: [] }
  const ranges = findSecretRanges(input, opts)
  if (ranges.length === 0) return { value: input, rules: [] }
  let out = ''
  let cursor = 0
  const rules = []
  for (const r of ranges) {
    out += input.slice(cursor, r.start) + REDACTED
    cursor = r.end
    for (const name of r.rules) if (!rules.includes(name)) rules.push(name)
  }
  out += input.slice(cursor)
  return { value: out, rules }
}

function isBinary(value) {
  return (
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)
  )
}

function isHeaderPair(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string'
}

function isNameValueRecord(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    Object.prototype.hasOwnProperty.call(value, 'value')
  )
}

function isHeadersLike(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.entries === 'function' &&
    typeof value.get === 'function' &&
    typeof value.has === 'function' &&
    !(value instanceof Map)
  )
}

function pathJoin(path, key) {
  const k = String(key).replace(/~/g, '~0').replace(/\//g, '~1')
  return `${path}/${k}`
}

/**
 * Redact an arbitrary value. Returns `{ value, redactions, truncated }` where
 * `redactions` is `[{ path, rule }]` (JSON-pointer paths, rule names only).
 */
export function redact(input, options = {}) {
  const opts = { ...REDACTION_DEFAULTS, ...(options && typeof options === 'object' ? options : {}) }
  const redactions = []
  let truncated = false
  const seen = new WeakSet()
  let keyCounter = 0

  function note(path, rule) {
    redactions.push({ path: path || '/', rule })
  }

  function str(s, path) {
    const r = redactString(s, opts)
    for (const rule of r.rules) note(path, rule)
    let v = r.value
    if (v.length > opts.maxStringLength) {
      truncated = true
      v = `${v.slice(0, opts.maxStringLength)}…[TRUNCATED ${r.value.length - opts.maxStringLength}]`
    }
    return v
  }

  function walkArray(arr, path, depth) {
    if (isHeaderPair(arr) && isSecretKey(arr[0])) {
      note(pathJoin(path, 1), 'header_pair')
      return [str(arr[0], pathJoin(path, 0)), REDACTED]
    }
    const limit = Math.min(arr.length, opts.maxArrayLength)
    const out = []
    for (let i = 0; i < limit; i++) {
      const v = walk(arr[i], pathJoin(path, i), depth + 1)
      out.push(v === undefined ? null : v)
    }
    if (arr.length > limit) {
      truncated = true
      out.push(`[TRUNCATED_ITEMS ${arr.length - limit}]`)
    }
    return out
  }

  function walkObject(value, path, depth) {
    let entries
    if (value instanceof Map) {
      entries = [...value.entries()].map(([k, v]) => [typeof k === 'string' ? k : String(k), v])
    } else if (isHeadersLike(value)) {
      entries = [...value.entries()].map(([k, v]) => [String(k), v])
    } else {
      entries = Object.keys(value).map((k) => [k, value[k]])
    }
    const nameValueSecret = isNameValueRecord(value) && isSecretKey(value.name)
    const out = {}
    let count = 0
    for (const [rawKey, v] of entries) {
      if (count >= opts.maxKeys) {
        truncated = true
        out['[TRUNCATED_KEYS]'] = entries.length - opts.maxKeys
        break
      }
      count++
      let key = rawKey
      if (isSecretLike(key, opts)) {
        keyCounter++
        key = `[REDACTED_KEY_${keyCounter}]`
        note(pathJoin(path, key), 'secret_key_name')
      }
      const childPath = pathJoin(path, key)
      const viaRecord = nameValueSecret && rawKey === 'value'
      if (isSecretKey(rawKey) || viaRecord) {
        if (v === undefined) continue
        out[key] = REDACTED
        note(childPath, viaRecord ? 'header_record' : 'secret_key')
        continue
      }
      const w = walk(v, childPath, depth + 1)
      if (w !== undefined) out[key] = w
    }
    return out
  }

  function walk(value, path, depth) {
    if (value === null) return null
    const t = typeof value
    if (t === 'string') return str(value, path)
    if (t === 'number') return Number.isFinite(value) ? value : null
    if (t === 'boolean') return value
    if (t === 'bigint') return str(value.toString(), path)
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined
    if (depth >= opts.maxDepth) {
      truncated = true
      return DEPTH_MARKER
    }
    if (seen.has(value)) return CIRCULAR
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null
    if (value instanceof RegExp) return str(String(value), path)
    if (isBinary(value)) return `[BINARY:${typeof value.byteLength === 'number' ? value.byteLength : 0}]`
    seen.add(value)
    try {
      if (value instanceof Error) {
        return {
          name: str(String(value.name), pathJoin(path, 'name')),
          message: str(String(value.message), pathJoin(path, 'message')),
        }
      }
      if (Array.isArray(value)) return walkArray(value, path, depth)
      if (value instanceof Set) return walkArray([...value], path, depth)
      return walkObject(value, path, depth)
    } catch {
      return '[UNREADABLE]'
    } finally {
      seen.delete(value)
    }
  }

  let value
  try {
    value = walk(input, '', 0)
  } catch {
    value = '[UNREADABLE]'
  }
  return { value: value === undefined ? null : value, redactions, truncated }
}

/** Convenience: redacted value only. */
export function redactValueDeep(input, options) {
  return redact(input, options).value
}

/**
 * Scan an already-serialized string (e.g. canonicalize(entry)) for secret shapes.
 * Returns `[{ start, end, rules }]`; empty means clean. Never returns the text.
 */
export function scanSerialized(serialized, opts = REDACTION_DEFAULTS) {
  if (typeof serialized !== 'string') return []
  return findSecretRanges(serialized, opts).map((r) => ({ start: r.start, end: r.end, rules: r.rules.slice() }))
}

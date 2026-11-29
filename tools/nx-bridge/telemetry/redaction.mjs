/** Telemetry redaction: keys, values, headers, and a last-chance secret scanner. */
import {
  SECRET_KEY_RE,
  SECRET_VALUE_RE,
  canonicalize,
  fingerprint,
  redactValue,
} from './_common/integration-api.mjs'
import { FORBIDDEN_ATTRIBUTE_KEYS } from './constants.mjs'

const HEADER_BLOCK = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-github-token',
  'x-netlify-token',
  'x-openai-key',
  'openai-api-key',
  'x-webhook-secret',
])

const EXTRA_VALUE_RE =
  /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|ghu_[A-Za-z0-9]{8,}|ghs_[A-Za-z0-9]{8,}|ghr_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|nfp_[A-Za-z0-9]{8,}|nf_[A-Za-z0-9]{8,}|Bearer\s+\S+)/gi

export function isForbiddenKey(key) {
  const k = String(key || '')
  if (FORBIDDEN_ATTRIBUTE_KEYS.includes(k) || FORBIDDEN_ATTRIBUTE_KEYS.includes(k.toLowerCase())) return true
  if (HEADER_BLOCK.has(k.toLowerCase())) return true
  return SECRET_KEY_RE.test(k)
}

export function redactString(value) {
  if (typeof value !== 'string') return value
  SECRET_VALUE_RE.lastIndex = 0
  let out = value.replace(SECRET_VALUE_RE, '[REDACTED]')
  EXTRA_VALUE_RE.lastIndex = 0
  out = out.replace(EXTRA_VALUE_RE, '[REDACTED]')
  return out
}

export function redactDeep(value, keyHint = '') {
  if (isForbiddenKey(keyHint)) return '[REDACTED]'
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, keyHint))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = isForbiddenKey(k) ? '[REDACTED]' : redactDeep(v, k)
    }
    return out
  }
  return value
}

/** Redact then apply the shared kernel redactor as a second pass. */
export function redactAll(value) {
  return redactValue(redactDeep(value))
}

export function scanSecrets(value) {
  const hits = []
  walk(value, '', hits)
  return Object.freeze({ ok: hits.length === 0, hits: Object.freeze(hits.slice()) })
}

function walk(value, path, hits) {
  if (typeof value === 'string') {
    SECRET_VALUE_RE.lastIndex = 0
    if (SECRET_VALUE_RE.test(value)) hits.push({ path, kind: 'value' })
    EXTRA_VALUE_RE.lastIndex = 0
    if (EXTRA_VALUE_RE.test(value)) hits.push({ path, kind: 'value' })
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, path ? `${path}[${i}]` : `[${i}]`, hits))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const next = path ? `${path}.${k}` : k
      if (isForbiddenKey(k) && v !== '[REDACTED]' && v !== undefined) {
        hits.push({ path: next, kind: 'key' })
      }
      walk(v, next, hits)
    }
  }
}

export function containsSecret(value) {
  const c = canonicalize(value)
  SECRET_VALUE_RE.lastIndex = 0
  if (SECRET_VALUE_RE.test(c)) return true
  EXTRA_VALUE_RE.lastIndex = 0
  return EXTRA_VALUE_RE.test(c)
}

export function fingerprintOnly(secret) {
  return fingerprint(secret)
}

export function scrubOrReplace(value) {
  const redacted = redactAll(value)
  if (!containsSecret(redacted)) return redacted
  return replaceRemaining(redacted)
}

function replaceRemaining(value) {
  if (typeof value === 'string') {
    return containsSecret(value) ? '[REDACTED]' : value
  }
  if (Array.isArray(value)) return value.map(replaceRemaining)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = isForbiddenKey(k) ? '[REDACTED]' : replaceRemaining(v)
    }
    return out
  }
  return value
}

export function assertCleanExport(value) {
  const scan = scanSecrets(value)
  return scan
}

export { redactValue, SECRET_KEY_RE, SECRET_VALUE_RE, HEADER_BLOCK }

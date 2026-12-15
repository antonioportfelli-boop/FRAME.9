/**
 * Format assertions for the nx-bridge validator. Draft 2020-12 treats `format`
 * as an annotation by default; this lane runs it as an assertion (the
 * "format-assertion" vocabulary) because the integration contract depends on it.
 *
 * Every checker is a pure function `(string) => boolean` and never throws.
 */

const HEX64 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const NIL_UUID = '00000000-0000-0000-0000-000000000000'
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?([Zz]|[+-](\d{2}):(\d{2}))$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/
const HOST_LABEL = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)$/
const GIT_SHA = /^[0-9a-f]{40}$/
const RECEIPT_ID = /^nxr_[0-9a-f]{8,64}$/
const NONCE = /^nxn_[0-9a-f]{8,64}$/
const REPO_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
const NETLIFY_DEPLOY_ID = /^[0-9a-f]{24}$/
const FINGERPRINT = /^[0-9a-f]{12}$/

function hasAsciiControlCharacters(value) {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

function daysInMonth(y, m) {
  if (m === 2) return isLeapYear(y) ? 29 : 28
  return [4, 6, 9, 11].includes(m) ? 30 : 31
}

function validDate(y, m, d) {
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m)
}

export function isDateTime(s) {
  if (typeof s !== 'string') return false
  const m = DATE_TIME.exec(s)
  if (!m) return false
  const [, y, mo, d, h, mi, se, , tz, oh, om] = m
  if (!validDate(Number(y), Number(mo), Number(d))) return false
  if (Number(h) > 23 || Number(mi) > 59) return false
  // RFC 3339 permits a leap second (:60); accept it only at 23:59 UTC-equivalent.
  if (Number(se) > 60) return false
  if (Number(se) === 60) {
    let utcMinutes = Number(h) * 60 + Number(mi)
    if (tz !== 'Z' && tz !== 'z') {
      const sign = tz[0] === '+' ? 1 : -1
      utcMinutes -= sign * (Number(oh) * 60 + Number(om))
    }
    utcMinutes = ((utcMinutes % 1440) + 1440) % 1440
    if (utcMinutes !== 23 * 60 + 59) return false
  }
  if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) return false
  return true
}

export function isDate(s) {
  if (typeof s !== 'string') return false
  const m = DATE.exec(s)
  return Boolean(m) && validDate(Number(m[1]), Number(m[2]), Number(m[3]))
}

export function isUuid(s) {
  return typeof s === 'string' && (UUID.test(s) || s === NIL_UUID)
}

export function isSha256Hex(s) {
  return typeof s === 'string' && HEX64.test(s)
}

export function isHostname(s) {
  if (typeof s !== 'string' || s.length === 0 || s.length > 253) return false
  const labels = s.endsWith('.') ? s.slice(0, -1).split('.') : s.split('.')
  return labels.length > 0 && labels.every((l) => HOST_LABEL.test(l))
}

/**
 * Absolute URI (RFC 3986 scheme + hier-part). Uses the WHATWG URL parser for
 * the structural check and additionally rejects whitespace, control characters
 * and raw non-ASCII, which the WHATWG parser would silently percent-encode.
 */
export function isUri(s) {
  if (typeof s !== 'string' || !SCHEME.test(s)) return false
  if (/\s/.test(s) || hasAsciiControlCharacters(s)) return false
  if (/[^\x21-\x7e]/.test(s)) return false
  if (/%(?![0-9A-Fa-f]{2})/.test(s)) return false
  try {
    const u = new URL(s)
    if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.hostname) return false
    return true
  } catch {
    return false
  }
}

/** Relative or absolute URI reference. */
export function isUriReference(s) {
  if (typeof s !== 'string') return false
  if (s === '') return true
  if (/\s/.test(s) || hasAsciiControlCharacters(s) || /[^\x21-\x7e]/.test(s)) return false
  if (SCHEME.test(s)) return isUri(s)
  try {
    new URL(s, 'https://nx-bridge.invalid/')
    return true
  } catch {
    return false
  }
}

export function isEcmaRegex(s) {
  if (typeof s !== 'string') return false
  try {
    new RegExp(s, 'u')
    return true
  } catch {
    return false
  }
}

export function isIpv4(s) {
  if (typeof s !== 'string') return false
  const parts = s.split('.')
  return parts.length === 4 && parts.every((p) => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255)
}

export function isJsonPointer(s) {
  if (typeof s !== 'string') return false
  if (s === '') return true
  return s[0] === '/' && !/~(?![01])/.test(s)
}

export const FORMATS = Object.freeze({
  'date-time': isDateTime,
  date: isDate,
  uri: isUri,
  'uri-reference': isUriReference,
  uuid: isUuid,
  'sha256-hex': isSha256Hex,
  hostname: isHostname,
  ipv4: isIpv4,
  regex: isEcmaRegex,
  'json-pointer': isJsonPointer,
  'git-sha': (s) => typeof s === 'string' && GIT_SHA.test(s),
  'nx-receipt-id': (s) => typeof s === 'string' && (RECEIPT_ID.test(s) || isUuid(s)),
  'nx-nonce': (s) => typeof s === 'string' && (NONCE.test(s) || isUuid(s)),
  'repo-slug': (s) => typeof s === 'string' && REPO_SLUG.test(s) && !s.includes('..'),
  'git-ref': isGitRef,
  'netlify-deploy-id': (s) => typeof s === 'string' && NETLIFY_DEPLOY_ID.test(s),
  'token-fingerprint': (s) => typeof s === 'string' && FINGERPRINT.test(s),
})

/**
 * Fully-qualified git ref per git-check-ref-format, restricted to refs/heads,
 * refs/tags and refs/pull. `Forge.-9` style names are legal.
 */
export function isGitRef(s) {
  if (typeof s !== 'string' || s.length > 255) return false
  if (!/^refs\/(heads|tags|pull)\/./.test(s)) return false
  if (hasAsciiControlCharacters(s) || s.includes(' ') || ['~', '^', ':', '?', '*', '[', '\\'].some((character) => s.includes(character))) return false
  if (s.includes('..') || s.includes('@{') || s.includes('//')) return false
  if (s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return false
  return s.split('/').every((part) => part.length > 0 && !part.startsWith('.'))
}

export const FORMAT_NAMES = Object.freeze(Object.keys(FORMATS))

export function checkFormat(name, value, extra = null) {
  const fn = (extra && Object.prototype.hasOwnProperty.call(extra, name) ? extra[name] : null) ?? FORMATS[name]
  if (typeof fn !== 'function') return { known: false, valid: false }
  try {
    return { known: true, valid: Boolean(fn(value)) }
  } catch {
    return { known: true, valid: false }
  }
}

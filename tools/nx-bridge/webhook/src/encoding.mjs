/** Strict base64 / base64url / hex helpers. Never throw. */

const B64URL_RE = /^[A-Za-z0-9_-]*$/
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const HEX_RE = /^[0-9a-f]*$/

export function base64urlEncode(input) {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return buf.toString('base64url')
}

/** Decode unpadded base64url; rejects padding, illegal chars and non-canonical tails. */
export function base64urlDecode(text) {
  if (typeof text !== 'string' || !B64URL_RE.test(text) || text.length % 4 === 1) return null
  const buf = Buffer.from(text, 'base64url')
  if (buf.toString('base64url') !== text) return null
  return buf
}

/** Decode padded standard base64, canonical form only. */
export function base64Decode(text) {
  if (typeof text !== 'string' || text.length === 0 || !B64_RE.test(text)) return null
  const buf = Buffer.from(text, 'base64')
  if (buf.toString('base64') !== text) return null
  return buf
}

export function isLowerHex(text, length) {
  return typeof text === 'string' && HEX_RE.test(text) && (length === undefined || text.length === length)
}

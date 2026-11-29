/**
 * Raw-body handling: byte cap, accepted input types and strict UTF-8 decode.
 *
 * Signatures are computed over exact bytes, so the verifier keeps both the
 * byte view (for HMAC) and the decoded text (for parsing). Strings are encoded
 * to UTF-8 once; a string containing lone surrogates cannot round-trip and is
 * rejected as invalid_utf8.
 */

export const DEFAULT_MAX_BODY_BYTES = 256 * 1024

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()

function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1)
      if (n >= 0xdc00 && n <= 0xdfff) {
        i += 1
        continue
      }
      return true
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true
  }
  return false
}

/**
 * Convert caller input to `{ bytes: Buffer, text: string }`.
 * Accepts string, Buffer, Uint8Array and ArrayBuffer. Never throws.
 */
export function readRawBody(raw, { maxBytes = DEFAULT_MAX_BODY_BYTES } = {}) {
  let bytes
  try {
    if (typeof raw === 'string') {
      if (raw.length > maxBytes) return { ok: false, code: 'body_too_large', detail: `>${maxBytes}` }
      if (hasLoneSurrogate(raw)) return { ok: false, code: 'invalid_utf8', detail: 'lone surrogate in string body' }
      bytes = Buffer.from(encoder.encode(raw))
    } else if (Buffer.isBuffer(raw)) {
      bytes = raw
    } else if (raw instanceof Uint8Array) {
      bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    } else if (raw instanceof ArrayBuffer) {
      bytes = Buffer.from(raw)
    } else {
      return { ok: false, code: 'malformed_input', detail: 'raw body must be string, Buffer, Uint8Array or ArrayBuffer' }
    }
  } catch {
    return { ok: false, code: 'malformed_input', detail: 'raw body unreadable' }
  }
  if (bytes.length === 0) return { ok: false, code: 'body_empty', detail: 'empty' }
  if (bytes.length > maxBytes) return { ok: false, code: 'body_too_large', detail: `${bytes.length}>${maxBytes}` }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { ok: false, code: 'invalid_utf8', detail: 'byte-order mark' }
  }
  let text
  try {
    text = decoder.decode(bytes)
  } catch {
    return { ok: false, code: 'invalid_utf8', detail: 'malformed utf-8' }
  }
  return { ok: true, bytes, text, length: bytes.length }
}

/** Check a declared Content-Length against the actual byte length. */
export function checkContentLength(declared, actual) {
  if (declared === null || declared === undefined) return { ok: true }
  if (!/^[0-9]{1,15}$/.test(String(declared))) return { ok: false, code: 'header_invalid', detail: 'content-length not a decimal' }
  if (Number(declared) !== actual) return { ok: false, code: 'malformed_input', detail: 'content-length mismatch' }
  return { ok: true }
}

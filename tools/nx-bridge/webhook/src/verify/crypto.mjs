/** Byte-exact HMAC helpers shared by the provider verifiers. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export function hmacSha256(key, ...parts) {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest()
}

export function hmacSha256HexBytes(key, ...parts) {
  return hmacSha256(key, ...parts).toString('hex')
}

export function sha256HexBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Constant-time comparison of two Buffers; false on length mismatch. */
export function safeEqualBytes(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length === 0 || a.length !== b.length) return false
  try {
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/** Compare a computed digest with a lowercase-hex candidate in constant time. */
export function safeEqualDigestHex(digest, candidateHex) {
  if (typeof candidateHex !== 'string' || !/^[0-9a-f]+$/.test(candidateHex) || candidateHex.length !== digest.length * 2) return false
  return safeEqualBytes(digest, Buffer.from(candidateHex, 'hex'))
}

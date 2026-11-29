/** Deterministic identifier helpers derived from a seed plus a sequence. */
import { sha256Hex } from './_common/integration-api.mjs'

export function normalizeSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return String(seed)
  if (typeof seed === 'string') return seed
  return ''
}

export function deriveHex(seed, purpose, seq, bytes) {
  const material = `${normalizeSeed(seed)}:${purpose}:${Number(seq) || 0}`
  return sha256Hex(material).slice(0, bytes * 2)
}

export function traceId(seed, seq) {
  return deriveHex(seed, 'trace', seq, 16)
}

export function spanId(seed, seq) {
  return deriveHex(seed, 'span', seq, 8)
}

export function seriesKey(name, labels) {
  const parts = [String(name)]
  const keys = Object.keys(labels || {}).sort()
  for (const k of keys) parts.push(`${k}=${labels[k]}`)
  return parts.join('|')
}

export function requestFingerprint(requestId, seed) {
  return sha256Hex(`${normalizeSeed(seed)}:req:${requestId ?? ''}`).slice(0, 16)
}

export function createSeq(start = 1) {
  let n = Number.isInteger(start) && start > 0 ? start : 1
  return Object.freeze({
    next() {
      const current = n
      n += 1
      return current
    },
    peek() {
      return n
    },
  })
}

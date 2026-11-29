/**
 * Seeded deterministic pseudo-random generator.
 *
 * The seed string is hashed with sha256 and the first 16 bytes initialise a
 * xoshiro128** state. The same seed always yields the same sequence on every
 * platform. Math.random is never used by this package.
 */
import { createHash } from 'node:crypto'

function rotl(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0
}

function seedState(seed) {
  const digest = createHash('sha256').update(String(seed ?? ''), 'utf8').digest()
  const s = [digest.readUInt32LE(0), digest.readUInt32LE(4), digest.readUInt32LE(8), digest.readUInt32LE(12)]
  if (s.every((v) => v === 0)) s[0] = 0x9e3779b9
  return s
}

export function createPrng(seed) {
  const s = seedState(seed)

  function nextUint32() {
    const result = (rotl((s[1] * 5) >>> 0, 7) * 9) >>> 0
    const t = (s[1] << 9) >>> 0
    s[2] ^= s[0]
    s[3] ^= s[1]
    s[1] ^= s[2]
    s[0] ^= s[3]
    s[2] ^= t
    s[3] = rotl(s[3], 11)
    return result
  }

  /** Float in [0, 1). */
  function next() {
    return nextUint32() / 4294967296
  }

  /** Integer in [min, max] inclusive. */
  function int(min, max) {
    const lo = Math.ceil(Math.min(min, max))
    const hi = Math.floor(Math.max(min, max))
    return lo + Math.floor(next() * (hi - lo + 1))
  }

  function pick(list) {
    if (!Array.isArray(list) || list.length === 0) return undefined
    return list[Math.floor(next() * list.length)]
  }

  /** Approximately normal value via Box-Muller, deterministic. */
  function gaussian() {
    let u = next()
    while (u === 0) u = next()
    const v = next()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }

  function shuffle(list) {
    const out = Array.isArray(list) ? list.slice() : []
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1))
      const tmp = out[i]
      out[i] = out[j]
      out[j] = tmp
    }
    return out
  }

  /** Hex string of `bytes` length, deterministic. */
  function hex(bytes = 8) {
    let out = ''
    while (out.length < bytes * 2) out += nextUint32().toString(16).padStart(8, '0')
    return out.slice(0, bytes * 2)
  }

  return Object.freeze({ next, nextUint32, int, pick, gaussian, shuffle, hex })
}

/** Derive a child seed so sub-components do not share a sequence. */
export function deriveSeed(seed, label) {
  return createHash('sha256').update(`${String(seed ?? '')}\u0000${String(label ?? '')}`, 'utf8').digest('hex').slice(0, 32)
}

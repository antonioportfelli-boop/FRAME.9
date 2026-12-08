/**
 * Deterministic seeded PRNG helpers (mulberry32 over an FNV-1a seed hash).
 * Used by fuzz tests and fixture builders so every run is reproducible from a seed.
 */

/** FNV-1a 32-bit hash of a string seed. */
export function hashSeed(seed) {
  const s = String(seed ?? '')
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** Returns a PRNG object with float/int/pick/bool/chars helpers. */
export function createPrng(seed) {
  let state = hashSeed(seed) || 0x9e3779b9
  function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  function int(min, max) {
    return min + Math.floor(next() * (max - min + 1))
  }
  function pick(list) {
    return list[int(0, list.length - 1)]
  }
  function bool(p = 0.5) {
    return next() < p
  }
  function chars(alphabet, length) {
    let out = ''
    for (let i = 0; i < length; i++) out += alphabet[int(0, alphabet.length - 1)]
    return out
  }
  return Object.freeze({ next, int, pick, bool, chars })
}

export const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
export const BASE64URL = `${ALNUM}-_`

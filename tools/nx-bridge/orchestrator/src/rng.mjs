/**
 * Seeded deterministic randomness.
 *
 * The orchestrator never calls Math.random or crypto.randomBytes on its hot
 * path. Every id, jitter value and tie-break comes from a stream derived from
 * the run seed, so two runs with the same seed and inputs are identical.
 */
import { sha256Hex } from '../_common/integration-api.mjs'

/** sfc32 generator seeded from four 32-bit words of sha256(seed). */
export function createRng(seed = '') {
  const h = sha256Hex(`nx-orchestrator:rng:${String(seed)}`)
  let a = parseInt(h.slice(0, 8), 16) >>> 0
  let b = parseInt(h.slice(8, 16), 16) >>> 0
  let c = parseInt(h.slice(16, 24), 16) >>> 0
  let d = parseInt(h.slice(24, 32), 16) >>> 0
  let draws = 0

  function nextU32() {
    a >>>= 0
    b >>>= 0
    c >>>= 0
    d >>>= 0
    const t = (((a + b) >>> 0) + d) >>> 0
    d = (d + 1) >>> 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) >>> 0
    c = ((c << 21) | (c >>> 11)) >>> 0
    c = (c + t) >>> 0
    draws += 1
    return t >>> 0
  }

  // Warm up so short seeds do not leak structure into the first draws.
  for (let i = 0; i < 12; i += 1) nextU32()
  draws = 0

  function float() {
    return nextU32() / 4294967296
  }

  function int(minInclusive, maxExclusive) {
    const lo = Math.floor(Number(minInclusive))
    const hi = Math.floor(Number(maxExclusive))
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return lo
    return lo + Math.floor(float() * (hi - lo))
  }

  function pick(list) {
    if (!Array.isArray(list) || list.length === 0) return undefined
    return list[int(0, list.length)]
  }

  function shuffle(list) {
    const out = Array.isArray(list) ? list.slice() : []
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = int(0, i + 1)
      const tmp = out[i]
      out[i] = out[j]
      out[j] = tmp
    }
    return out
  }

  function hex(bytes = 16) {
    let s = ''
    const n = Math.max(1, Math.floor(bytes))
    while (s.length < n * 2) s += nextU32().toString(16).padStart(8, '0')
    return s.slice(0, n * 2)
  }

  /** Weighted choice. weights[i] <= 0 is never chosen; all-zero returns -1. */
  function weighted(weights) {
    if (!Array.isArray(weights)) return -1
    let total = 0
    for (const w of weights) total += w > 0 ? w : 0
    if (total <= 0) return -1
    let r = float() * total
    for (let i = 0; i < weights.length; i += 1) {
      const w = weights[i] > 0 ? weights[i] : 0
      if (r < w) return i
      r -= w
    }
    for (let i = weights.length - 1; i >= 0; i -= 1) if (weights[i] > 0) return i
    return -1
  }

  function fork(label) {
    return createRng(`${String(seed)}/${String(label)}`)
  }

  return Object.freeze({
    seed: String(seed),
    nextU32,
    float,
    int,
    pick,
    shuffle,
    hex,
    weighted,
    fork,
    draws: () => draws,
  })
}

/** Deterministic id factory: `${prefix}_${hex}` with a per-prefix counter mixed in. */
export function createIdFactory(seed = '') {
  const rng = createRng(`ids:${seed}`)
  const counters = new Map()
  return function makeDeterministicId(prefix = 'nxr') {
    const p = String(prefix || 'id')
    const n = (counters.get(p) ?? 0) + 1
    counters.set(p, n)
    return `${p}_${sha256Hex(`${seed}:${p}:${n}:${rng.hex(8)}`).slice(0, 32)}`
  }
}

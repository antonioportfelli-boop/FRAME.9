/**
 * Seeded PRNG for the simulation engine: sfc32 (Small Fast Counting, 32-bit,
 * Chris Doty-Humphrey, PractRand). State is four uint32 words (a, b, c, counter).
 *
 * Seeding (explicit, documented): words = first 16 bytes of sha256(utf8(seed)) read
 * as four big-endian uint32 values (a, b, c, d). The generator is then advanced 12
 * times and discarded to mix the state. Same seed string => same stream on every
 * platform; only 32-bit integer ops (`| 0`, `>>> 0`, Math.imul) are used.
 *
 * `int(n)` returns an unbiased integer in [0, n) by rejection sampling.
 * The state is plain JSON (`getState`/`fromState`) so snapshots can carry it.
 */
import { createHash } from 'node:crypto'

export const RNG_ALGORITHM = 'sfc32/sha256-seed/warmup-12'

function step(s) {
  const t = (((s[0] + s[1]) | 0) + s[3]) | 0
  s[3] = (s[3] + 1) | 0
  s[0] = s[1] ^ (s[1] >>> 9)
  s[1] = (s[2] + (s[2] << 3)) | 0
  s[2] = (s[2] << 21) | (s[2] >>> 11)
  s[2] = (s[2] + t) | 0
  return t >>> 0
}

export class Rng {
  constructor(state) {
    this.s = Int32Array.from(state)
    this.draws = 0
  }

  static fromSeed(seed) {
    const h = createHash('sha256').update(String(seed), 'utf8').digest()
    const r = new Rng([h.readInt32BE(0), h.readInt32BE(4), h.readInt32BE(8), h.readInt32BE(12)])
    for (let i = 0; i < 12; i++) step(r.s)
    return r
  }

  static fromState(state) {
    if (!state || !Array.isArray(state.s) || state.s.length !== 4) throw new TypeError('bad rng state')
    if (!state.s.every((w) => Number.isInteger(w) && w >= -2147483648 && w <= 2147483647)) throw new TypeError('bad rng state')
    const r = new Rng(state.s)
    r.draws = Number.isSafeInteger(state.draws) && state.draws >= 0 ? state.draws : 0
    return r
  }

  getState() {
    return { s: Array.from(this.s), draws: this.draws }
  }

  u32() {
    this.draws++
    return step(this.s)
  }

  /** Unbiased integer in [0, n), 1 <= n <= 2^32. */
  int(n) {
    if (!Number.isInteger(n) || n < 1 || n > 4294967296) throw new RangeError('int(n) needs 1 <= n <= 2^32')
    if (n === 1) return 0
    const limit = 4294967296 - (4294967296 % n)
    for (;;) {
      const x = this.u32()
      if (x < limit) return x % n
    }
  }
}

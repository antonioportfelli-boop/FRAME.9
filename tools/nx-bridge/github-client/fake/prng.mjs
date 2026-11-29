/**
 * Deterministic helpers for fixture generation: a seeded PRNG and
 * content-addressed identifiers. No randomness from the platform is used.
 */

import { createHash } from 'node:crypto'

export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

/** A 40-hex identifier shaped like a git SHA, derived from `parts`. */
export function syntheticSha(...parts) {
  return sha256Hex(parts.map(String).join('|')).slice(0, 40)
}

/** Real git blob id: sha1("blob <len>\0<content>"). */
export function gitBlobSha(content) {
  const body = Buffer.from(String(content), 'utf8')
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`, 'utf8'), body])).digest('hex')
}

/** Stable positive 31-bit integer derived from `parts`. */
export function stableInt(...parts) {
  return Number.parseInt(sha256Hex(parts.map(String).join('|')).slice(0, 8), 16) & 0x7fffffff
}

/**
 * mulberry32 PRNG seeded from an arbitrary string.
 * @returns {{ next(): number, int(min: number, max: number): number, pick<T>(list: T[]): T, chance(p: number): boolean }}
 */
export function createRng(seedText) {
  let state = Number.parseInt(sha256Hex(seedText).slice(0, 8), 16) >>> 0
  function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1))
    },
    pick(list) {
      return list[Math.floor(next() * list.length)]
    },
    chance(p) {
      return next() < p
    },
  }
}

/** ISO timestamp `hours` before `iso`, truncated to whole seconds. */
export function hoursBefore(iso, hours) {
  const ms = Date.parse(iso) - Math.round(hours * 3_600_000)
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

export function minutesAfter(iso, minutes) {
  const ms = Date.parse(iso) + Math.round(minutes * 60_000)
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

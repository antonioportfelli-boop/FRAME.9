/** Local copy of the frozen BUILD-25K engine helpers (kratt-engine/v1). No network. */
import { createHash } from 'node:crypto'

export const ENGINE_API_VERSION = 'kratt-engine/v1'
export const ENGINE_NAMES = Object.freeze([
  'reasoning',
  'scientific',
  'mathematical',
  'simulation',
  'optimization',
  'adversarial',
  'evidence',
])
export const COMPETITION_PROFILES = Object.freeze([
  'musk_first_principles',
  'bezos_customer_scale',
  'kratt_hybrid',
])

export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const o = value
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalize(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

export function provenanceDigest({ requestId, engine, seed, input, output }) {
  return sha256Hex(canonicalize({ requestId, engine, seed, input, output }))
}

export function failClosed(reason, extra = {}) {
  return Object.freeze({
    operational: false,
    status: 'fail_closed',
    output: null,
    evidence: { kind: 'none', statements: [], digests: [], artifacts: [] },
    uncertainty: { kind: 'none', notes: [reason] },
    citations: [],
    provenanceDigest: sha256Hex(reason),
    computeUnitsUsed: 0,
    repro: { seed: '', apiVersion: ENGINE_API_VERSION },
    independentCriticism: ['not_run'],
    reason,
    ...extra,
  })
}

export const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)

export const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/** Deterministic PRNG (mulberry32) seeded from sha256(seed|label). */
export function seededRandom(seed, label) {
  let a = parseInt(sha256Hex(`${seed}|${label}`).slice(0, 8), 16) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Deep freeze plain data (objects/arrays only). */
export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

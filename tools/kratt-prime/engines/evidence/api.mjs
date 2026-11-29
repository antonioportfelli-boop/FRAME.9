/** Frozen KRATT_PRIME engine helpers for BUILD-25K. Copy into a lane tree if needed. No network. */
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

/** Local addition (L08): recursively freeze a plain data tree. */
export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

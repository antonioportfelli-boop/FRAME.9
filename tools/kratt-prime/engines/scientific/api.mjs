/** Frozen KRATT_PRIME engine helpers for BUILD-25K. Local copy. No network. */
import { createHash } from 'node:crypto'

export const ENGINE_API_VERSION = 'kratt-engine/v1'
export const ENGINE_NAME = 'scientific'
export const ENGINE_NAMES = Object.freeze([
  'reasoning',
  'scientific',
  'mathematical',
  'simulation',
  'optimization',
  'adversarial',
  'evidence',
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

export function emptyEvidence() {
  return { kind: 'none', statements: [], digests: [], artifacts: [] }
}

export function failClosed(reason, extra = {}) {
  return Object.freeze({
    operational: false,
    status: 'fail_closed',
    output: null,
    evidence: emptyEvidence(),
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

export function rejectResult(reason, extra = {}) {
  return Object.freeze({
    operational: false,
    status: 'reject',
    output: null,
    evidence: emptyEvidence(),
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

/** Reproducibility pack: seed, input digest, method id, output digest. verifyPack replays a registered pure method. */

import { canonicalize, sha256Hex } from './api.mjs'
import { isPlainObject, isHostileKey } from './plain.mjs'

const methods = new Map()

function scientificOutputDigest(input, seed) {
  const claims = Array.isArray(input?.claims)
    ? input.claims.map((c) => ({ id: c?.id, statement: c?.statement, citationIds: c?.citationIds }))
    : []
  claims.sort((a, b) => String(a.id).localeCompare(String(b.id)))
  return { digest: sha256Hex(canonicalize({ seed, claims })), claimCount: claims.length }
}

function intervalWidth(input, seed) {
  const bounds = input?.uncertainty?.bounds
  const lo = Number(bounds?.lo)
  const hi = Number(bounds?.hi)
  const width = Number.isFinite(lo) && Number.isFinite(hi) ? hi - lo : null
  return { seed, width, unit: bounds?.unit ?? null }
}

function citationCount(input, seed) {
  const n = Array.isArray(input?.citations) ? input.citations.length : 0
  return { seed, count: n }
}

methods.set('scientific-output-digest', scientificOutputDigest)
methods.set('interval-width', intervalWidth)
methods.set('citation-count', citationCount)

export function listMethods() {
  return [...methods.keys()].sort()
}

export function getMethod(id) {
  return methods.get(id)
}

export function createPack({ seed, input, methodId }) {
  if (typeof seed !== 'string') return { ok: false, reason: 'pack_seed_invalid' }
  if (typeof methodId !== 'string' || !methods.has(methodId)) {
    return { ok: false, reason: 'pack_method_unknown' }
  }
  const method = methods.get(methodId)
  const inputDigest = sha256Hex(canonicalize(input))
  const output = method(input, seed)
  const outputDigest = sha256Hex(canonicalize(output))
  const pack = { seed, inputDigest, methodId, outputDigest }
  return { ok: true, pack, output }
}

export function verifyPack(pack, input) {
  try {
    if (!isPlainObject(pack)) return { ok: false, reason: 'pack_not_object' }
    for (const key of Object.keys(pack)) {
      if (isHostileKey(key)) return { ok: false, reason: 'pack_hostile_key' }
    }
    const { seed, inputDigest, methodId, outputDigest } = pack
    if (typeof seed !== 'string') return { ok: false, reason: 'pack_seed_invalid' }
    if (typeof inputDigest !== 'string' || !/^[0-9a-f]{64}$/.test(inputDigest)) {
      return { ok: false, reason: 'pack_input_digest_invalid' }
    }
    if (typeof outputDigest !== 'string' || !/^[0-9a-f]{64}$/.test(outputDigest)) {
      return { ok: false, reason: 'pack_output_digest_invalid' }
    }
    if (typeof methodId !== 'string' || !methods.has(methodId)) {
      return { ok: false, reason: 'pack_method_unknown' }
    }
    const expectedInput = sha256Hex(canonicalize(input))
    if (expectedInput !== inputDigest) return { ok: false, reason: 'pack_input_digest_mismatch' }
    const replayed = methods.get(methodId)(input, seed)
    const expectedOutput = sha256Hex(canonicalize(replayed))
    if (expectedOutput !== outputDigest) return { ok: false, reason: 'pack_output_digest_mismatch' }
    return { ok: true, output: replayed }
  } catch {
    return { ok: false, reason: 'pack_verify_exception' }
  }
}

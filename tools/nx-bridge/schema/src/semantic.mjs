/**
 * Cross-field checks that JSON Schema cannot express: digests, hash chains and
 * HMAC signatures. All functions are pure, never throw, and return
 * `{ ok, errors }` where errors use codes from error-codes.mjs.
 *
 * Secrets passed in for signature checks are used only for the HMAC and are
 * never copied into results.
 */
import { canonicalize, hmacSha256Hex, safeEqualHex, sha256Hex } from '../_common/integration-api.mjs'
import { makeError } from './error-codes.mjs'
import { appendPointer } from './pointer.mjs'

const ZERO = '0'.repeat(64)

function done(errors) {
  return Object.freeze({ ok: errors.length === 0, errors: Object.freeze(errors) })
}

/** Digest an envelope the same way integration-api.mjs envelope() does. */
export function envelopeDigest(env, requestId = '') {
  return sha256Hex(
    canonicalize({
      requestId: requestId ?? '',
      action: env?.action,
      seed: env?.repro?.seed ?? '',
      output: env?.output ?? null,
      reason: env?.reason,
    }),
  )
}

/**
 * Verify `env.digest`. The requestId is not part of the envelope, so the
 * caller supplies the one it used; `''` matches calls made without one.
 */
export function verifyEnvelopeDigest(env, { requestId = '' } = {}) {
  try {
    if (!env || typeof env !== 'object') return done([makeError('type_mismatch', { params: { expected: ['object'] } })])
    if (typeof env.digest !== 'string') return done([makeError('required_missing', { instancePath: '/digest', params: { property: 'digest' } })])
    const expected = envelopeDigest(env, requestId)
    return done(safeEqualHex(expected, env.digest) ? [] : [makeError('digest_mismatch', { instancePath: '/digest', keyword: 'semantic' })])
  } catch {
    return done([makeError('digest_mismatch', { instancePath: '/digest', keyword: 'semantic' })])
  }
}

export function auditDigest(entry) {
  return sha256Hex(
    canonicalize({
      seq: entry.seq,
      prevDigest: entry.prevDigest,
      ts: entry.ts,
      actor: entry.actor,
      kind: entry.kind,
      payloadRedacted: entry.payloadRedacted,
    }),
  )
}

/**
 * Verify an audit chain: seq continuity from 1, prevDigest linkage and each
 * entry digest. Reports every break (up to `maxErrors`) with its array path,
 * unlike verifyChain() which stops at the first one.
 */
export function verifyAuditChain(entries, { maxErrors = 50 } = {}) {
  const errors = []
  const push = (code, path, params) => {
    if (errors.length < maxErrors) errors.push(makeError(code, { instancePath: path, keyword: 'semantic', params }))
  }
  try {
    if (!Array.isArray(entries)) return done([makeError('type_mismatch', { params: { expected: ['array'] } })])
    let prev = ZERO
    let expectSeq = 1
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]
      const base = appendPointer('', i)
      if (!e || typeof e !== 'object') {
        push('type_mismatch', base, { expected: ['object'] })
        continue
      }
      if (e.seq !== expectSeq) push('chain_seq_gap', appendPointer(base, 'seq'), { expected: expectSeq, found: e.seq })
      if (e.prevDigest !== prev) push('chain_prev_mismatch', appendPointer(base, 'prevDigest'), { seq: e.seq })
      const d = auditDigest(e)
      if (!safeEqualHex(d, String(e.digest ?? ''))) push('digest_mismatch', appendPointer(base, 'digest'), { seq: e.seq })
      prev = typeof e.digest === 'string' ? e.digest : ''
      expectSeq = (Number.isInteger(e.seq) ? e.seq : expectSeq) + 1
    }
  } catch {
    push('digest_mismatch', '', {})
  }
  return done(errors)
}

/** The fields the receipt HMAC covers (mirrors webhook-receipt.mjs). */
export function unsignedReceiptFields(receipt) {
  return {
    id: receipt?.id,
    ts: receipt?.ts,
    source: receipt?.source,
    type: receipt?.type,
    payloadRedacted: receipt?.payloadRedacted,
    nonce: receipt?.nonce,
  }
}

/** Verify a receipt signature against an injected secret. */
export function verifyReceiptSignature(receipt, secret) {
  try {
    if (!receipt || typeof receipt !== 'object') return done([makeError('type_mismatch', { params: { expected: ['object'] } })])
    const hex = receipt.signature?.hex
    if (typeof hex !== 'string' || hex === '') return done([makeError('signature_missing', { instancePath: '/signature/hex', keyword: 'semantic' })])
    if (typeof secret !== 'string' || secret === '') {
      return done([makeError('signature_mismatch', { instancePath: '/signature/hex', keyword: 'semantic', params: { detail: 'no secret supplied' } })])
    }
    const expected = hmacSha256Hex(secret, canonicalize(unsignedReceiptFields(receipt)))
    return done(safeEqualHex(expected, hex) ? [] : [makeError('signature_mismatch', { instancePath: '/signature/hex', keyword: 'semantic' })])
  } catch {
    return done([makeError('signature_mismatch', { instancePath: '/signature/hex', keyword: 'semantic' })])
  }
}

/** Check the declared apiVersion of an envelope-like or catalog-like object. */
export function verifyApiVersion(doc, pinned = 'nx-integration/v1') {
  const declared = doc?.repro?.apiVersion ?? doc?.apiVersion
  if (declared === undefined) {
    return done([makeError('required_missing', { instancePath: '/repro/apiVersion', params: { property: 'apiVersion' } })])
  }
  if (declared === pinned) return done([])
  return done([
    makeError('version_mismatch', {
      instancePath: doc?.repro ? '/repro/apiVersion' : '/apiVersion',
      keyword: 'semantic',
      params: { expected: pinned, found: declared },
    }),
  ])
}

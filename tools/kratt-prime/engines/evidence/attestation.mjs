/**
 * Attestation records over a verified bundle.
 * Default is an explicit UNSIGNED record. A signature is produced only when the caller injects an
 * ephemeral Ed25519 test key object ({ ephemeral: true, privateKey, publicKey } as node:crypto
 * KeyObjects). No key material lives in this repository and absence of a key never signs.
 * Never throws.
 */
import { KeyObject, createPublicKey, sign, verify } from 'node:crypto'
import { canonicalize, sha256Hex } from './api.mjs'

export const ATTESTATION_SCHEMA = 'kratt-evidence-attestation/v1'
export const UNSIGNED = 'UNSIGNED'
export const SIGNED_EPHEMERAL = 'SIGNED_EPHEMERAL_TEST'

function payloadOf({ bundleDigest, rootDigest, seed }) {
  return canonicalize({
    schema: ATTESTATION_SCHEMA,
    bundleDigest,
    rootDigest,
    nonce: sha256Hex(`${seed}:${bundleDigest}`),
  })
}

function spkiSha256(publicKey) {
  return sha256Hex(publicKey.export({ type: 'spki', format: 'der' }).toString('hex'))
}

function isEd25519(key, type) {
  return key instanceof KeyObject && key.type === type && key.asymmetricKeyType === 'ed25519'
}

/** True only for an explicitly ephemeral, internally consistent Ed25519 key pair. */
export function isEphemeralTestKey(key) {
  try {
    if (key === null || typeof key !== 'object' || key.ephemeral !== true) return false
    if (!isEd25519(key.privateKey, 'private') || !isEd25519(key.publicKey, 'public')) return false
    return spkiSha256(createPublicKey(key.privateKey)) === spkiSha256(key.publicKey)
  } catch {
    return false
  }
}

/**
 * subject: { bundleDigest, rootDigest, seed }. key: undefined/null => UNSIGNED.
 * Returns { ok:true, record } or { ok:false, reason } for an invalid injected key (fail closed, never
 * silently downgraded or upgraded).
 */
export function createAttestation(subject, key) {
  try {
    const payload = payloadOf(subject)
    const base = { schema: ATTESTATION_SCHEMA, payloadDigest: sha256Hex(payload) }
    if (key === undefined || key === null) {
      return {
        ok: true,
        record: {
          ...base,
          status: UNSIGNED,
          algorithm: null,
          signature: null,
          publicKeySha256: null,
          note: 'no ephemeral test key injected; this record is not a signature',
        },
      }
    }
    if (!isEphemeralTestKey(key)) return { ok: false, reason: 'attestation_key_invalid' }
    const signature = sign(null, Buffer.from(payload, 'utf8'), key.privateKey).toString('base64')
    return {
      ok: true,
      record: {
        ...base,
        status: SIGNED_EPHEMERAL,
        algorithm: 'ed25519',
        signature,
        publicKeySha256: spkiSha256(key.publicKey),
        note: 'ephemeral test key; not production key material',
      },
    }
  } catch {
    return { ok: false, reason: 'attestation_internal_error' }
  }
}

/** UNSIGNED records never verify. Returns { ok, status, reason }. */
export function verifyAttestation(record, subject, publicKey) {
  try {
    if (record === null || typeof record !== 'object') return { ok: false, status: null, reason: 'malformed' }
    if (record.schema !== ATTESTATION_SCHEMA) return { ok: false, status: record.status ?? null, reason: 'schema' }
    if (record.status === UNSIGNED) return { ok: false, status: UNSIGNED, reason: 'unsigned_record' }
    if (record.status !== SIGNED_EPHEMERAL || record.algorithm !== 'ed25519') {
      return { ok: false, status: record.status ?? null, reason: 'unknown_status' }
    }
    const payload = payloadOf(subject)
    if (record.payloadDigest !== sha256Hex(payload)) return { ok: false, status: record.status, reason: 'payload_mismatch' }
    if (!isEd25519(publicKey, 'public')) return { ok: false, status: record.status, reason: 'no_public_key' }
    if (record.publicKeySha256 !== spkiSha256(publicKey)) return { ok: false, status: record.status, reason: 'key_mismatch' }
    if (typeof record.signature !== 'string') return { ok: false, status: record.status, reason: 'no_signature' }
    const good = verify(null, Buffer.from(payload, 'utf8'), publicKey, Buffer.from(record.signature, 'base64'))
    return good ? { ok: true, status: record.status, reason: 'verified' } : { ok: false, status: record.status, reason: 'bad_signature' }
  } catch {
    return { ok: false, status: null, reason: 'verify_internal_error' }
  }
}

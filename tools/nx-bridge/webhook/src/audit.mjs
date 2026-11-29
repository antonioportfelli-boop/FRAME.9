/**
 * Audit integration over the copied hash-chained audit log.
 *
 * Every handled delivery (accepted, rejected or failed) appends one entry.
 * Entries store only lowercase-hex digests of raw material: sha256 of the
 * body, of the presented signature header and of the nonce. Raw bodies,
 * signature values, secrets and header values are never written.
 */
import { createAuditLog } from '../_common/audit-log.mjs'
import { sha256Hex } from '../_common/integration-api.mjs'
import { sha256HexBytes } from './verify/crypto.mjs'
import { isoAt, readClock } from './clock.mjs'

const HEX64 = /^[0-9a-f]{64}$/

export function hexDigest(value) {
  if (value === null || value === undefined) return null
  if (Buffer.isBuffer(value)) return sha256HexBytes(value)
  return sha256Hex(String(value))
}

export function kindFor(status, reason) {
  if (status === 'ok') return 'webhook'
  if (reason === 'internal_error') return 'error'
  return 'deny'
}

/** Strip anything from a detail string that is not a plain diagnostic token. */
export function sanitizeDetail(detail) {
  if (typeof detail !== 'string') return null
  return detail.replace(/[^A-Za-z0-9 _.,:!=<>/-]/g, '?').slice(0, 160)
}

export function createWebhookAudit({ sink, clock, actor = 'nx-webhook' } = {}) {
  const log = createAuditLog({ sink })

  function record({ status, reason, source = null, type = null, requestId = '', receiptId = null, bodySha256 = null, signatureSha256 = null, nonceSha256 = null, bytes = null, detail = null, seed = '' }) {
    const nowMs = readClock(clock)
    const payload = {
      status,
      reason,
      source,
      type,
      receiptId,
      bodySha256: HEX64.test(bodySha256 ?? '') ? bodySha256 : null,
      signatureSha256: HEX64.test(signatureSha256 ?? '') ? signatureSha256 : null,
      nonceSha256: HEX64.test(nonceSha256 ?? '') ? nonceSha256 : null,
      bytes: Number.isSafeInteger(bytes) ? bytes : null,
      detail: sanitizeDetail(detail),
    }
    return log.append({
      ts: isoAt(nowMs ?? 0),
      actor,
      kind: kindFor(status, reason),
      payload,
      requestId: typeof requestId === 'string' ? requestId.slice(0, 128) : '',
      seed,
    })
  }

  return Object.freeze({
    record,
    verifyChain: () => log.verifyChain(),
    list: () => log.list(),
    length: () => log.length(),
  })
}

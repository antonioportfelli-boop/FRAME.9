/**
 * Canonical receipts for client calls.
 *
 * Receipts follow the `NxReceipt` shape from INTEGRATION-API.md and are built
 * with the shared `buildReceipt` kernel. The id, nonce and timestamp are
 * derived from the client seed, a per-client sequence number and the injected
 * clock, so a run with the same seed, clock and inputs produces byte-identical
 * receipts.
 */

import { canonicalize, redactValue, sha256Hex } from '../_common/integration-api.mjs'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { RECEIPT_TYPE } from './constants.mjs'

/** Maps a resource namespace to the contract receipt type. */
export function receiptTypeFor(resource, action) {
  if (action === 'deny') return RECEIPT_TYPE.deny
  if (resource === 'pulls') return RECEIPT_TYPE.pullRequest
  if (resource === 'actions') return RECEIPT_TYPE.workflowRun
  return RECEIPT_TYPE.read
}

/**
 * @param {object} options
 * @param {string} options.seed
 * @param {() => number} options.clock milliseconds since epoch
 * @param {string|null} [options.secret] optional HMAC secret for signing receipts
 */
export function createReceiptFactory({ seed, clock, secret = null }) {
  let sequence = 0

  function nextIds(requestId) {
    sequence += 1
    const basis = canonicalize({ seed, requestId, sequence })
    const hash = sha256Hex(basis)
    return { id: `nxr_${hash.slice(0, 32)}`, nonce: `nxn_${hash.slice(32, 64)}`, sequence }
  }

  /**
   * @param {object} input
   * @param {string} input.requestId
   * @param {string} input.endpoint e.g. `repos.get`
   * @param {string} input.resource e.g. `repos`
   * @param {'read'|'deny'} input.action
   * @param {'ok'|'reject'|'fail_closed'} input.status
   * @param {string} input.reason
   * @param {string|null} [input.repo] `owner/name`
   * @param {string|null} [input.ref]
   * @param {object} [input.payload] extra receipt payload (redacted before storage)
   */
  function build({ requestId, endpoint, resource, action, status, reason, repo = null, ref = null, payload = {} }) {
    const ids = nextIds(requestId)
    let ts
    try {
      ts = new Date(clock()).toISOString()
    } catch {
      ts = new Date(0).toISOString()
    }
    const body = redactValue({ endpoint, reason, sequence: ids.sequence, ...payload })
    return buildReceipt({
      id: ids.id,
      ts,
      source: action === 'deny' ? 'nx' : 'github',
      type: receiptTypeFor(resource, action),
      action,
      status,
      repo,
      ref: normaliseRef(ref),
      requestId,
      seed,
      payload: body,
      secret: secret || undefined,
      nonce: ids.nonce,
    })
  }

  return Object.freeze({ build, sequence: () => sequence })
}

/** Expands a branch name to `refs/heads/...`; leaves SHAs and full refs alone. */
export function normaliseRef(ref) {
  if (typeof ref !== 'string' || !ref) return null
  if (ref.startsWith('refs/')) return ref
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref
  return `refs/heads/${ref}`
}

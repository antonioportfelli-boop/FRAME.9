/** Reason taxonomy tables used by recorders and docs. */
import { allReasonDocs, classifyReason, isReasonCode, normalizeReason, REASON_CODES, REASON_DOCS } from '../reason-codes.mjs'

export { allReasonDocs, classifyReason, isReasonCode, normalizeReason, REASON_CODES, REASON_DOCS }

export function reasonsByClass() {
  const out = { success: [], mock: [], denied: [], fail_closed: [], timeout: [], client_error: [] }
  for (const code of REASON_CODES) {
    const cls = classifyReason(code)
    if (!out[cls]) out[cls] = []
    out[cls].push(code)
  }
  for (const k of Object.keys(out)) out[k] = Object.freeze(out[k].slice())
  return Object.freeze(out)
}

export function isFailClosedReason(reason) {
  return classifyReason(reason) === 'fail_closed'
}

export function isDeniedReason(reason) {
  return classifyReason(reason) === 'denied'
}

export function isMockReason(reason) {
  return classifyReason(reason) === 'mock' || reason === 'mock'
}

/** Classify a recorded call into mode, result class, and error class. */
import { pickMode, pickSource, pickAction, pickStatus } from '../guards.mjs'
import { classifyReason, defaultStatusForReason, normalizeReason } from '../reason-codes.mjs'
import { errorClassForReason } from './errors.mjs'

export function inferMode({ mode, reason, status, source: _source } = {}) {
  const given = pickMode(mode, null)
  if (given) return given
  const r = normalizeReason(reason)
  if (r === 'mock') return 'mock'
  if (r === 'denied_side_effect' || r === 'live_export_denied') return 'denied'
  if (status === 'fail_closed' || classifyReason(r) === 'fail_closed') return 'fail_closed'
  return 'injected'
}

export function classifyCall(input = {}) {
  const source = pickSource(input.source, null)
  const action = pickAction(input.action, null)
  const reason = normalizeReason(input.reason ?? (input.status === 'ok' ? 'ok' : 'malformed_input'))
  const status = pickStatus(input.status, defaultStatusForReason(reason))
  const mode = inferMode({ mode: input.mode, reason, status })
  const resultClass = classifyReason(reason)
  const errorClass = errorClassForReason(reason)
  return Object.freeze({
    source,
    action,
    status,
    reason,
    mode,
    resultClass,
    errorClass,
    valid: Boolean(source && action && status),
  })
}

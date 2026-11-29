/** Error taxonomy for integration failures, independent of metric labels. */
import { classifyReason, normalizeReason, reasonFromHttpStatus } from '../reason-codes.mjs'
import { asInteger, asObject, asString } from '../guards.mjs'

export const ERROR_CLASSES = Object.freeze([
  'auth',
  'permission',
  'not_found',
  'conflict',
  'validation',
  'rate_limit',
  'timeout',
  'transport',
  'policy',
  'integrity',
  'unknown',
])

const REASON_CLASS = Object.freeze({
  missing_token: 'auth',
  http_401: 'auth',
  http_403: 'permission',
  http_404: 'not_found',
  http_409: 'conflict',
  http_422: 'validation',
  malformed_input: 'validation',
  label_rejected: 'validation',
  unknown_source: 'validation',
  unknown_action: 'validation',
  unknown_status: 'validation',
  http_429: 'rate_limit',
  timeout: 'timeout',
  timestamp_window: 'timeout',
  transport_forbidden: 'transport',
  transport_error: 'transport',
  http_unknown: 'transport',
  denied_side_effect: 'policy',
  live_export_denied: 'policy',
  secret_in_prompt: 'policy',
  signature_invalid: 'integrity',
  replay: 'integrity',
  sanitizer_hit: 'integrity',
  sink_error: 'transport',
  clock_error: 'transport',
  cardinality_overflow: 'validation',
  budget_exceeded: 'rate_limit',
})

export function errorClassForReason(reason) {
  const r = normalizeReason(reason)
  return REASON_CLASS[r] ?? (r === 'ok' || r === 'mock' ? null : 'unknown')
}

export function classifyError(input) {
  const src = asObject(input) || {}
  const http = asInteger(src.httpStatus ?? src.statusCode, null)
  const reason = src.reason ? normalizeReason(src.reason) : http ? reasonFromHttpStatus(http) : 'http_unknown'
  const cls = errorClassForReason(reason) ?? 'unknown'
  return Object.freeze({
    class: ERROR_CLASSES.includes(cls) ? cls : 'unknown',
    reason,
    httpStatus: http,
    message: asString(src.message, ''),
    retryable: cls === 'rate_limit' || cls === 'timeout' || reason === 'transport_error',
  })
}

export function isRetryable(error) {
  return Boolean(classifyError(error).retryable)
}

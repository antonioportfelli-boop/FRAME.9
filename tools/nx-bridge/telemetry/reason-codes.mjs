/** Canonical reason codes and classifications used by telemetry and SLO helpers. */
import { OTHER_LABEL } from './constants.mjs'

/**
 * Contract reasons from INTEGRATION-API.md plus telemetry-local codes.
 * This list is the allow-list for the `reason` metric label.
 */
export const REASON_CODES = Object.freeze([
  'ok',
  'mock',
  'missing_token',
  'denied_side_effect',
  'malformed_input',
  'transport_forbidden',
  'transport_error',
  'http_401',
  'http_403',
  'http_404',
  'http_409',
  'http_422',
  'http_429',
  'http_unknown',
  'signature_invalid',
  'replay',
  'timeout',
  'timestamp_window',
  'secret_in_prompt',
  'cardinality_overflow',
  'unknown_source',
  'unknown_action',
  'unknown_status',
  'live_export_denied',
  'sink_error',
  'clock_error',
  'label_rejected',
  'sanitizer_hit',
  'budget_exceeded',
])

export const REASON_DOCS = Object.freeze({
  ok: 'The call completed and produced a usable, redacted payload.',
  mock: 'Served by the deterministic mock; no live provider was contacted.',
  missing_token: 'A required token was not present on the injected env object.',
  denied_side_effect: 'A live or mutating method was requested and is denied this wave.',
  malformed_input: 'The request was missing required fields or had an invalid shape.',
  transport_forbidden: 'No injected transport was supplied; the network is never used as a fallback.',
  transport_error: 'The injected transport threw or returned an unusable result.',
  http_401: 'Injected transport reported HTTP 401.',
  http_403: 'Injected transport reported HTTP 403. One attempt, then fail-closed, no retry.',
  http_404: 'Injected transport reported HTTP 404.',
  http_409: 'Injected transport reported HTTP 409.',
  http_422: 'Injected transport reported HTTP 422.',
  http_429: 'Injected transport reported HTTP 429 (Retry-After may be recorded as metadata).',
  http_unknown: 'Injected transport reported an HTTP status outside the typed map.',
  signature_invalid: 'Webhook HMAC comparison failed or the signature header was missing.',
  replay: 'A webhook nonce was seen again inside the verify window.',
  timeout: 'The injected clock or timeout budget elapsed before a result arrived.',
  timestamp_window: 'Webhook timestamp was outside the allowed skew window.',
  secret_in_prompt: 'A prompt or payload contained a secret-shaped value and was rejected.',
  cardinality_overflow: 'A series was collapsed because the metric exceeded its series budget.',
  unknown_source: 'The source label was not in the allow-list.',
  unknown_action: 'The action label was not in the allow-list.',
  unknown_status: 'The status label was not in the allow-list.',
  live_export_denied: 'A live / OTLP / HTTP exporter was requested and denied.',
  sink_error: 'The injected export sink failed to accept a record.',
  clock_error: 'The injected clock returned a non-finite time.',
  label_rejected: 'A label key or value was dropped by the allow-list or length guard.',
  sanitizer_hit: 'A would-be export still contained a secret shape and was scrubbed.',
  budget_exceeded: 'A token or tick budget was exceeded in mock accounting.',
})

const HTTP_STATUS_TO_REASON = Object.freeze({
  401: 'http_401',
  403: 'http_403',
  404: 'http_404',
  409: 'http_409',
  422: 'http_422',
  429: 'http_429',
})

const FAIL_CLOSED_REASONS = new Set([
  'missing_token',
  'denied_side_effect',
  'transport_forbidden',
  'transport_error',
  'http_403',
  'signature_invalid',
  'replay',
  'timeout',
  'secret_in_prompt',
  'live_export_denied',
  'sink_error',
  'clock_error',
  'budget_exceeded',
])

const DENIED_REASONS = new Set(['denied_side_effect', 'live_export_denied'])
const MOCK_REASONS = new Set(['mock'])
const TIMEOUT_REASONS = new Set(['timeout', 'timestamp_window'])

export function isReasonCode(value) {
  return typeof value === 'string' && REASON_CODES.includes(value)
}

export function normalizeReason(value) {
  if (isReasonCode(value)) return value
  if (typeof value === 'string' && /^http_\d{3}$/.test(value)) {
    const code = Number(value.slice(5))
    return HTTP_STATUS_TO_REASON[code] ?? 'http_unknown'
  }
  return OTHER_LABEL
}

export function reasonFromHttpStatus(status) {
  const n = Number(status)
  if (!Number.isInteger(n) || n < 100 || n > 599) return 'http_unknown'
  return HTTP_STATUS_TO_REASON[n] ?? 'http_unknown'
}

export function classifyReason(reason) {
  const r = normalizeReason(reason)
  if (r === 'ok') return 'success'
  if (MOCK_REASONS.has(r)) return 'mock'
  if (DENIED_REASONS.has(r)) return 'denied'
  if (TIMEOUT_REASONS.has(r)) return 'timeout'
  if (FAIL_CLOSED_REASONS.has(r) || r.startsWith('http_')) {
    if (r === 'http_403') return 'fail_closed'
    if (r.startsWith('http_') && r !== 'http_403') return 'client_error'
    return 'fail_closed'
  }
  if (r === 'malformed_input' || r === 'label_rejected' || r === 'unknown_source' || r === 'unknown_action' || r === 'unknown_status') {
    return 'client_error'
  }
  return 'fail_closed'
}

export function defaultStatusForReason(reason) {
  const r = normalizeReason(reason)
  if (r === 'ok' || r === 'mock') return 'ok'
  if (classifyReason(r) === 'client_error' && r !== 'http_403') return 'reject'
  return 'fail_closed'
}

export function documentReason(reason) {
  const r = normalizeReason(reason)
  return REASON_DOCS[r] ?? 'Unlisted reason; exported as other.'
}

export function allReasonDocs() {
  return REASON_CODES.map((code) => Object.freeze({ code, class: classifyReason(code), doc: REASON_DOCS[code] }))
}

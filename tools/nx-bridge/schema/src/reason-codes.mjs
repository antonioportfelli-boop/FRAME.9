/**
 * Normative catalogue of `reason` codes that may appear in an nx-integration/v1
 * result envelope. README.md renders the same table; a test asserts that the
 * two never drift.
 *
 * Fields:
 *   code      machine code (snake_case)
 *   statuses  envelope `status` values the code may accompany
 *   retry     whether a caller may retry without human input
 *   origin    'contract' (INTEGRATION-API.md), 'kernel' (shared/*.mjs) or 'schema' (this lane)
 *   meaning   one-sentence normative meaning
 */

const R = (code, statuses, retry, origin, meaning) => Object.freeze({ code, statuses: Object.freeze(statuses), retry, origin, meaning })

export const REASON_CODES = Object.freeze([
  R('ok', ['ok'], false, 'kernel', 'The read or validation completed and output is authoritative for this call.'),
  R('mock', ['ok'], false, 'contract', 'Output came from the deterministic seeded mock, not a live provider.'),
  R('reject', ['reject'], false, 'kernel', 'Generic rejection emitted when no more specific reason was supplied.'),
  R('missing_token', ['fail_closed', 'reject'], false, 'contract', 'A credential needed for the step is absent; the call fails closed without retry.'),
  R('denied_side_effect', ['fail_closed'], false, 'contract', 'A side-effecting operation (deploy, merge, push, write, live call) was requested and is always denied this wave.'),
  R('malformed_input', ['fail_closed', 'reject'], false, 'contract', 'Input failed shape or schema validation; output carries the validator errors when available.'),
  R('transport_forbidden', ['fail_closed'], false, 'contract', 'No transport was injected, so the client refused to reach the network.'),
  R('transport_error', ['fail_closed'], true, 'kernel', 'The injected transport threw; nothing is known about remote state.'),
  R('http_401', ['reject'], false, 'kernel', 'Upstream answered 401 Unauthorized.'),
  R('http_403', ['fail_closed'], false, 'contract', 'Upstream answered 403 Forbidden; exactly one attempt is made and auth is not retried.'),
  R('http_404', ['reject'], false, 'kernel', 'Upstream answered 404 Not Found.'),
  R('http_409', ['reject'], false, 'kernel', 'Upstream answered 409 Conflict.'),
  R('http_422', ['reject'], false, 'kernel', 'Upstream answered 422 Unprocessable Entity.'),
  R('http_429', ['reject'], true, 'kernel', 'Upstream rate-limited the call; honour Retry-After before any retry.'),
  R('http_unknown', ['reject'], false, 'kernel', 'Upstream returned no parseable status code.'),
  R('signature_invalid', ['fail_closed'], false, 'contract', 'Webhook signature is missing, malformed or does not match the HMAC-SHA256 of the canonical receipt.'),
  R('replay', ['fail_closed'], false, 'contract', 'Webhook nonce was already seen inside the verify window.'),
  R('timestamp_window', ['reject'], false, 'kernel', 'Webhook timestamp is outside the verify window (default 5 minutes).'),
  R('timeout', ['fail_closed'], true, 'contract', 'The step exceeded its time budget.'),
  R('secret_in_prompt', ['fail_closed'], false, 'kernel', 'An OpenAI message contained a secret-shaped value; it was rejected and not echoed.'),
  R('schema_unknown', ['reject'], false, 'schema', 'The requested schema name or $id is not in the pinned registry.'),
  R('version_unpinned', ['reject'], false, 'schema', 'The artefact declares an apiVersion other than nx-integration/v1.'),
  R('hostile_input', ['fail_closed'], false, 'schema', 'Input carried prototype keys, lone surrogates, cycles, non-JSON values or exceeded resource limits.'),
])

const BY_CODE = new Map(REASON_CODES.map((r) => [r.code, r]))

/** Generic `http_<3 digits>` codes are produced for statuses not in the table. */
export const HTTP_REASON_RE = /^http_[1-5][0-9]{2}$/

export const REASON_CODE_LIST = Object.freeze(REASON_CODES.map((r) => r.code))

export function isReasonCode(code) {
  return typeof code === 'string' && (BY_CODE.has(code) || HTTP_REASON_RE.test(code))
}

export function describeReason(code) {
  if (typeof code !== 'string') return null
  const hit = BY_CODE.get(code)
  if (hit) return hit
  if (HTTP_REASON_RE.test(code)) {
    return Object.freeze({ code, statuses: Object.freeze(['reject']), retry: false, origin: 'kernel', meaning: `Upstream answered HTTP ${code.slice(5)}.` })
  }
  return null
}

/** True when `reason` may legitimately accompany `status`. */
export function reasonAllowsStatus(reason, status) {
  const d = describeReason(reason)
  return Boolean(d) && d.statuses.includes(status)
}

/** Render the normative markdown table (used by README and its drift test). */
export function renderReasonTable() {
  const lines = ['| code | statuses | retry | origin | meaning |', '|------|----------|-------|--------|---------|']
  for (const r of REASON_CODES) {
    lines.push(`| \`${r.code}\` | ${r.statuses.map((s) => `\`${s}\``).join(', ')} | ${r.retry ? 'yes' : 'no'} | ${r.origin} | ${r.meaning} |`)
  }
  return lines.join('\n')
}

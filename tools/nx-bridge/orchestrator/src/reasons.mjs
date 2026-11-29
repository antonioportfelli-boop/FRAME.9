/**
 * Reason-code registry for the NX orchestrator.
 *
 * Every non-ok outcome the orchestrator produces carries exactly one machine
 * reason code from this table. The table also decides retry eligibility:
 * `retryable: false` codes are never retried by the retry policy, no matter
 * how the policy is configured. `http_403` and `denied_side_effect` are pinned
 * non-retryable and cannot be overridden.
 */

export const REASON_CLASSES = Object.freeze(['ok', 'policy', 'input', 'auth', 'transport', 'budget', 'replay', 'internal'])

const TABLE = [
  ['ok', 'ok', false, 'Step or event completed.'],
  ['mock', 'ok', false, 'Completed by the deterministic mock (no live call).'],
  ['duplicate', 'replay', false, 'Idempotency key already processed; result served from the store.'],
  ['denied_side_effect', 'policy', false, 'A live side effect (deploy, merge, publish, write, enable) was requested and denied.'],
  ['policy_denied', 'policy', false, 'The policy table has no allow rule for this capability.'],
  ['human_approval_insufficient', 'policy', false, 'humanApproved=true was supplied for a capability that is denied regardless of approval.'],
  ['malformed_input', 'input', false, 'Event or step input failed validation.'],
  ['unknown_event_type', 'input', false, 'Event type is not in the frozen NX receipt type list.'],
  ['unknown_workflow', 'input', false, 'A route referenced a workflow that is not registered.'],
  ['unrouted', 'input', false, 'No route matched the event; it was recorded and dropped.'],
  ['catalog_miss', 'input', false, 'Repo, site or model is not in the local catalog.'],
  ['mock_source_mismatch', 'policy', false, 'A completion claimed to be mock but did not carry the mock markers.'],
  ['secret_in_payload', 'input', false, 'Secret-shaped material was found in an inbound payload; the event was refused.'],
  ['secret_in_prompt', 'input', false, 'Secret-shaped material was found in a prompt for the OpenAI adapter.'],
  ['signature_invalid', 'auth', false, 'Webhook HMAC signature missing or wrong.'],
  ['missing_token', 'auth', false, 'A credential was required but none was resolved; live path fails closed.'],
  ['timestamp_window', 'auth', false, 'Webhook timestamp outside the verification window.'],
  ['http_401', 'auth', false, 'Upstream returned 401.'],
  ['http_403', 'auth', false, 'Upstream returned 403. One attempt only, never retried.'],
  ['http_404', 'transport', false, 'Upstream returned 404.'],
  ['http_409', 'transport', false, 'Upstream returned 409.'],
  ['http_422', 'input', false, 'Upstream returned 422.'],
  ['http_429', 'transport', true, 'Upstream rate limited the call; eligible for bounded retry.'],
  ['http_500', 'transport', true, 'Upstream server error; eligible for bounded retry.'],
  ['http_502', 'transport', true, 'Upstream bad gateway; eligible for bounded retry.'],
  ['http_503', 'transport', true, 'Upstream unavailable; eligible for bounded retry.'],
  ['transport_error', 'transport', true, 'The injected transport threw; eligible for bounded retry.'],
  ['transport_forbidden', 'transport', false, 'No transport was injected; the client refused to reach the network.'],
  ['timeout', 'transport', true, 'Step exceeded its logical time allowance.'],
  ['replay', 'replay', false, 'Webhook nonce already seen.'],
  ['budget_compute', 'budget', false, 'Compute-unit budget exhausted.'],
  ['budget_wall_clock', 'budget', false, 'Logical wall-clock budget exhausted.'],
  ['budget_max_events', 'budget', false, 'Max-events budget exhausted; further events are refused.'],
  ['queue_full', 'budget', false, 'Priority lane is at capacity.'],
  ['retries_exhausted', 'transport', false, 'Retryable failure persisted after the max attempts.'],
  ['compensated', 'internal', false, 'Saga failed and compensations ran.'],
  ['step_threw', 'internal', false, 'A step handler threw; caught and converted to a fail-closed result.'],
  ['busy', 'internal', false, 'run() was called while a run was already in progress.'],
  ['internal_error', 'internal', false, 'Unexpected orchestrator error; caught and converted.'],
]

export const REASONS = Object.freeze(
  Object.fromEntries(
    TABLE.map(([code, klass, retryable, description]) => [code, Object.freeze({ code, class: klass, retryable, description })]),
  ),
)

/** Codes that can never be retried, regardless of retry-policy overrides. */
export const NEVER_RETRY = Object.freeze(['http_403', 'denied_side_effect', 'policy_denied', 'human_approval_insufficient', 'signature_invalid', 'replay', 'secret_in_payload', 'secret_in_prompt'])

export function reasonInfo(code) {
  if (typeof code !== 'string') return REASONS.internal_error
  if (REASONS[code]) return REASONS[code]
  const m = /^http_(\d{3})$/.exec(code)
  if (m) {
    const n = Number(m[1])
    return Object.freeze({ code, class: 'transport', retryable: n >= 500 && n <= 599, description: `Upstream returned ${n}.` })
  }
  return Object.freeze({ code, class: 'internal', retryable: false, description: 'Unregistered reason code.' })
}

export function isKnownReason(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(REASONS, code)
}

export function isRetryableReason(code) {
  if (NEVER_RETRY.includes(code)) return false
  return reasonInfo(code).retryable === true
}

export function listReasons() {
  return Object.values(REASONS).map((r) => ({ ...r }))
}

/**
 * Reason-code catalogue for the nx-bridge webhook verifier.
 *
 * Every envelope returned by the handler carries exactly one `reason` from
 * this table. The table is the single source of truth for: which status a
 * reason maps to, which HTTP status the optional adapter answers with, and
 * the human-readable meaning documented in docs/REASON-CODES.md.
 */

export const REASONS = Object.freeze({
  ok: Object.freeze({ status: 'ok', http: 200, summary: 'Delivery verified, normalised and receipted.' }),
  malformed_input: Object.freeze({ status: 'fail_closed', http: 400, summary: 'Raw body or headers were not of an accepted shape.' }),
  missing_token: Object.freeze({ status: 'fail_closed', http: 503, summary: 'No verification secret (or receipt secret) is configured for the source.' }),
  signature_invalid: Object.freeze({ status: 'fail_closed', http: 401, summary: 'Signature header missing, malformed or not matching the raw body.' }),
  signature_downgrade: Object.freeze({ status: 'fail_closed', http: 401, summary: 'Only a weaker legacy signature (e.g. X-Hub-Signature sha1) or a non-HS256 JWS was offered.' }),
  header_duplicate: Object.freeze({ status: 'fail_closed', http: 400, summary: 'A security-relevant header was supplied more than once.' }),
  header_invalid: Object.freeze({ status: 'reject', http: 400, summary: 'A header value was too long or contained control characters.' }),
  unknown_source: Object.freeze({ status: 'reject', http: 400, summary: 'No provider header family could be identified.' }),
  ambiguous_source: Object.freeze({ status: 'fail_closed', http: 400, summary: 'Signature headers of more than one provider were present.' }),
  source_mismatch: Object.freeze({ status: 'fail_closed', http: 400, summary: 'Headers identify a different provider than the route expects.' }),
  rate_limited: Object.freeze({ status: 'reject', http: 429, summary: 'Per-source token bucket is empty.' }),
  body_too_large: Object.freeze({ status: 'reject', http: 413, summary: 'Raw body exceeds the per-source byte cap.' }),
  body_empty: Object.freeze({ status: 'reject', http: 400, summary: 'Raw body was empty.' }),
  invalid_utf8: Object.freeze({ status: 'reject', http: 400, summary: 'Raw body is not well-formed UTF-8 (or starts with a BOM).' }),
  unsupported_media_type: Object.freeze({ status: 'reject', http: 415, summary: 'Content-Type missing, not allowed for the source, or non-UTF-8 charset.' }),
  json_invalid: Object.freeze({ status: 'reject', http: 400, summary: 'Body is not strict RFC 8259 JSON.' }),
  duplicate_key: Object.freeze({ status: 'fail_closed', http: 400, summary: 'JSON object (or form body) repeats a key; parser-differential confusion.' }),
  prototype_key: Object.freeze({ status: 'fail_closed', http: 400, summary: 'JSON uses __proto__, constructor or prototype as a key.' }),
  json_too_deep: Object.freeze({ status: 'reject', http: 400, summary: 'JSON nesting depth or node count exceeds the limit.' }),
  number_unsafe: Object.freeze({ status: 'reject', http: 400, summary: 'JSON integer outside the IEEE-754 safe range.' }),
  timestamp_missing: Object.freeze({ status: 'reject', http: 400, summary: 'Source requires a timestamp and none was supplied.' }),
  timestamp_window: Object.freeze({ status: 'reject', http: 400, summary: 'Timestamp outside the allowed past window or future skew.' }),
  replay: Object.freeze({ status: 'fail_closed', http: 409, summary: 'Nonce / delivery id already seen inside its retention period.' }),
  nonce_missing: Object.freeze({ status: 'fail_closed', http: 400, summary: 'Source requires a nonce / delivery id and none was supplied.' }),
  nonce_store_full: Object.freeze({ status: 'fail_closed', http: 503, summary: 'Nonce store is at capacity with no expired entries; refusing rather than evicting live nonces.' }),
  unsupported_event: Object.freeze({ status: 'reject', http: 422, summary: 'Verified delivery has an event type outside the receipt type list.' }),
  schema_invalid: Object.freeze({ status: 'reject', http: 422, summary: 'Verified payload lacks fields required by its normaliser.' }),
  denied_side_effect: Object.freeze({ status: 'reject', http: 403, summary: 'Delivery asked for a side effect; always denied this wave (receipt type nx.deny).' }),
  internal_error: Object.freeze({ status: 'fail_closed', http: 500, summary: 'Unexpected exception caught inside the handler; nothing was accepted.' }),
})

export const REASON_CODES = Object.freeze(Object.keys(REASONS))

export function statusFor(reason) {
  return REASONS[reason]?.status ?? 'fail_closed'
}

export function httpStatusFor(reason) {
  return REASONS[reason]?.http ?? 500
}

export function isKnownReason(reason) {
  return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(REASONS, reason)
}

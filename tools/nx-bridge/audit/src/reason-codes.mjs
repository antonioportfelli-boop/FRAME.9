/**
 * Reason codes emitted by the nx-bridge audit service.
 *
 * Envelope-level `reason` values follow INTEGRATION-API.md (`malformed_input`,
 * `denied_side_effect`, ...). Detailed validator / verifier codes are returned in
 * `output.reasons` (validation) or `output.reason` (chain verification) so callers
 * can tell exactly why an input was refused without parsing prose.
 */

/** Envelope-level reasons (the short machine code on every result). */
export const ENVELOPE_REASONS = Object.freeze({
  ok: 'ok',
  malformedInput: 'malformed_input',
  deniedSideEffect: 'denied_side_effect',
  clockRegression: 'clock_regression',
  clockInvalid: 'clock_invalid',
  sinkError: 'sink_error',
  notFound: 'not_found',
  chainBroken: 'chain_broken',
  secretDetected: 'secret_detected',
  internalError: 'internal_error',
})

/** Validation reasons (taxonomy + input checks), returned in `output.reasons`. */
export const VALIDATION_REASONS = Object.freeze({
  inputNotObject: 'input_not_object',
  kindInvalid: 'kind_invalid',
  actorInvalid: 'actor_invalid',
  requestIdInvalid: 'request_id_invalid',
  repoInvalid: 'repo_invalid',
  siteIdInvalid: 'site_id_invalid',
  payloadNotObject: 'payload_not_object',
  payloadTooLarge: 'payload_too_large',
  payloadTooDeep: 'payload_too_deep',
  sourceInvalid: 'source_invalid',
  operationMissing: 'operation_missing',
  methodInvalid: 'method_invalid',
  httpStatusInvalid: 'http_status_invalid',
  durationInvalid: 'duration_invalid',
  receiptIdMissing: 'receipt_id_missing',
  receiptTypeInvalid: 'receipt_type_invalid',
  receiptDigestInvalid: 'receipt_digest_invalid',
  receiptInvalid: 'receipt_invalid',
  envelopeInvalid: 'envelope_invalid',
  sideEffectNameInvalid: 'side_effect_name_invalid',
  sideEffectMissing: 'side_effect_missing',
  denyReasonMissing: 'deny_reason_missing',
  seedInvalid: 'seed_invalid',
  errorCodeMissing: 'error_code_missing',
  errorMessageTooLong: 'error_message_too_long',
  unknownField: 'unknown_field',
})

/** Chain verification reasons, returned as `reason` by verifyChain. */
export const CHAIN_REASONS = Object.freeze({
  ok: 'ok',
  malformedEntry: 'malformed_entry',
  seqGap: 'seq_gap',
  seqDuplicate: 'seq_duplicate',
  prevLinkMismatch: 'prev_link_mismatch',
  digestMismatch: 'digest_mismatch',
  mirrorMismatch: 'mirror_mismatch',
  kindInvalid: 'kind_invalid',
  anchorInvalid: 'anchor_invalid',
  notArray: 'not_array',
})

/** Query-language reasons, returned in `output.reasons` when a query is refused. */
export const QUERY_REASONS = Object.freeze({
  notString: 'query_not_string',
  tooLong: 'query_too_long',
  unexpectedToken: 'query_unexpected_token',
  unterminatedString: 'query_unterminated_string',
  unbalancedParens: 'query_unbalanced_parens',
  unknownField: 'query_unknown_field',
  invalidValue: 'query_invalid_value',
  tooDeep: 'query_too_deep',
  tooManyTerms: 'query_too_many_terms',
  empty: 'query_empty',
})

/** Filter / pagination reasons. */
export const FILTER_REASONS = Object.freeze({
  timeInvalid: 'filter_time_invalid',
  rangeInverted: 'filter_range_inverted',
  actorInvalid: 'filter_actor_invalid',
  limitInvalid: 'filter_limit_invalid',
  orderInvalid: 'filter_order_invalid',
  cursorInvalid: 'cursor_invalid',
  cursorMismatch: 'cursor_mismatch',
})

/** Snapshot reasons. */
export const SNAPSHOT_REASONS = Object.freeze({
  formatInvalid: 'snapshot_format_invalid',
  digestMismatch: 'snapshot_digest_mismatch',
  chainInvalid: 'snapshot_chain_invalid',
  anchorMismatch: 'snapshot_anchor_mismatch',
  containsSecret: 'snapshot_contains_secret',
  rangeInvalid: 'snapshot_range_invalid',
  countMismatch: 'snapshot_count_mismatch',
  headMismatch: 'snapshot_head_mismatch',
  rootMismatch: 'snapshot_root_mismatch',
})

/** Proof reasons. */
export const PROOF_REASONS = Object.freeze({
  receiptInvalid: 'proof_receipt_invalid',
  receiptNotLogged: 'proof_receipt_not_logged',
  entryMismatch: 'proof_entry_mismatch',
  pathInvalid: 'proof_path_invalid',
  rootMismatch: 'proof_root_mismatch',
  indexOutOfRange: 'proof_index_out_of_range',
})

/** Sink reasons. */
export const SINK_REASONS = Object.freeze({
  fsMissing: 'sink_fs_missing',
  dirInvalid: 'sink_dir_invalid',
  writeFailed: 'sink_write_failed',
  readFailed: 'sink_read_failed',
  lineCorrupt: 'sink_line_corrupt',
  manifestCorrupt: 'sink_manifest_corrupt',
  notOpen: 'sink_not_open',
  policyInvalid: 'sink_policy_invalid',
})

/** Flat, frozen, de-duplicated list of every code this package can emit. */
export const ALL_REASON_CODES = Object.freeze(
  [
    ...new Set([
      ...Object.values(ENVELOPE_REASONS),
      ...Object.values(VALIDATION_REASONS),
      ...Object.values(CHAIN_REASONS),
      ...Object.values(QUERY_REASONS),
      ...Object.values(FILTER_REASONS),
      ...Object.values(SNAPSHOT_REASONS),
      ...Object.values(PROOF_REASONS),
      ...Object.values(SINK_REASONS),
    ]),
  ].sort(),
)

/** True when `code` is a reason this package documents. */
export function isKnownReason(code) {
  return typeof code === 'string' && ALL_REASON_CODES.includes(code)
}

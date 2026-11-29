/**
 * Reason codes emitted by the catalog lane. Every envelope `reason` produced by
 * a catalog module is either one of these codes or one inherited from the
 * frozen nx-integration/v1 kernel (listed with `inherited: true`).
 *
 * `severity` tells callers how to treat the code:
 * - `info`:  normal outcome (`ok`, `mock`).
 * - `warn`:  the call succeeded but the caller should look (conflicts).
 * - `reject`: the input was understood and refused.
 * - `fail_closed`: the call was refused for safety; never retry automatically.
 */
import { deepFreeze } from './util.mjs'

const CODES = [
  ['ok', 'info', 'Call succeeded.', true],
  ['mock', 'info', 'Result came from a deterministic mock, not a live service.', true],
  ['missing_token', 'fail_closed', 'A live path needed a credential that is not configured.', true],
  ['denied_side_effect', 'fail_closed', 'A side-effecting operation was requested; every side effect is denied this wave.', true],
  ['malformed_input', 'fail_closed', 'Input was missing, of the wrong type, or structurally invalid.', true],
  ['transport_forbidden', 'fail_closed', 'No transport was injected, so no network call was attempted.', true],
  ['transport_error', 'fail_closed', 'The injected transport threw; the error was swallowed.', true],
  ['http_403', 'fail_closed', 'Upstream answered 403. One attempt only; no credential retry.', true],
  ['signature_invalid', 'fail_closed', 'Webhook signature missing or wrong.', true],
  ['replay', 'fail_closed', 'Webhook nonce was already seen.', true],
  ['timeout', 'fail_closed', 'The injected transport timed out.', true],
  ['http_401', 'reject', 'Upstream answered 401 (credential missing or not accepted).', true],
  ['http_404', 'reject', 'Upstream answered 404.', true],
  ['http_409', 'reject', 'Upstream answered 409.', true],
  ['http_422', 'reject', 'Upstream answered 422.', true],
  ['http_429', 'reject', 'Upstream answered 429 (rate limited).', true],
  ['secret_in_prompt', 'fail_closed', 'Prompt contained a secret-shaped value; it was not echoed.', true],
  ['timestamp_window', 'reject', 'Webhook timestamp is outside the verify window.', true],
  ['not_found', 'reject', 'No record with that id exists in the catalog version queried.', false],
  ['unknown_kind', 'reject', 'Record kind is not one of repo, site, model, binding.', false],
  ['invalid_record', 'reject', 'A record failed field validation; see output.errors.', false],
  ['invalid_snapshot', 'reject', 'A snapshot failed validation; nothing was applied.', false],
  ['duplicate_id', 'reject', 'Two records in the same snapshot share an id.', false],
  ['dangling_reference', 'reject', 'A binding references a repo, site or model that is not in the catalog.', false],
  ['policy_locked', 'reject', 'A snapshot tried to relax a locked target policy (e.g. KRATT-PRIME).', false],
  ['auto_deploy_denied', 'fail_closed', 'A binding tried to enable auto-deploy; auto-deploy is off this wave.', false],
  ['operational_denied', 'fail_closed', 'A caller tried to flip operational to true.', false],
  ['do_not_target', 'reject', 'The repository is on the do-not-target list this wave.', false],
  ['out_of_wave', 'reject', 'The repository is recorded but has no lane this wave.', false],
  ['catalog_only', 'reject', 'The repository is recorded for reference only and is not a work target.', false],
  ['unknown_repo', 'reject', 'The repository is not in the catalog.', false],
  ['main_target_denied', 'reject', 'Work must not target the default branch for this repository.', false],
  ['base_mismatch', 'reject', 'Requested base branch or SHA differs from the catalog work target.', false],
  ['sha_format', 'reject', 'A commit SHA is not 40 lowercase hex characters.', false],
  ['version_not_found', 'reject', 'Requested catalog version is not in history.', false],
  ['digest_mismatch', 'fail_closed', 'Exported document digest does not match its records.', false],
  ['unsupported_format', 'reject', 'Export document format or apiVersion is not supported.', false],
  ['query_invalid', 'reject', 'Query string or filter object could not be parsed.', false],
  ['production_target_conflict', 'warn', 'Two sites bind the same production deploy target. Warning only.', false],
  ['sso_required', 'warn', 'Site requires SSO; preview URLs are not publicly reachable.', false],
  ['stale_snapshot', 'reject', 'Snapshot surveyedAt is older than the current catalog.', false],
  ['no_change', 'info', 'Snapshot produced a catalog identical to the current one; version not bumped.', false],
  ['refresh_partial', 'warn', 'A refresh read some sources but not all; see output.failures.', false],
  ['refresh_failed', 'reject', 'A refresh read nothing usable; see output.failures.', false],
  ['no_deploy_target', 'reject', 'The repository has no Netlify site binding this wave.', false],
  ['over_budget', 'reject', 'Prompt token estimate exceeds the model mock budget.', false],
  ['drift', 'warn', 'Observed branch head differs from the pinned work target; the pin was not moved.', false],
  ['ignored', 'info', 'Verified webhook event is not catalog-relevant.', false],
]

export const REASON_CODES = deepFreeze(
  Object.fromEntries(
    CODES.map(([code, severity, description, inherited]) => [code, { code, severity, description, inherited }]),
  ),
)

export const REASON_CODE_LIST = Object.freeze(CODES.map(([code]) => code))

export function isKnownReason(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(REASON_CODES, code)
}

export function describeReason(code) {
  return isKnownReason(code) ? REASON_CODES[code] : null
}

export function reasonSeverity(code) {
  return describeReason(code)?.severity ?? null
}

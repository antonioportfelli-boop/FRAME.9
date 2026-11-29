/**
 * Constants for the nx-bridge GitHub read client.
 *
 * Everything here is frozen so that callers and tests can rely on the exact
 * values without fear of mutation at runtime.
 */

export const CLIENT_NAME = 'nx-bridge-github-client'
export const CLIENT_VERSION = '1.0.0'
export const USER_AGENT = `${CLIENT_NAME}/${CLIENT_VERSION}`

export const GITHUB_API_ORIGIN = 'https://api.github.com'
export const DEFAULT_ACCEPT = 'application/vnd.github+json'
export const DEFAULT_API_VERSION = '2022-11-28'

/** Media types a caller may request through the `accept` option. */
export const ACCEPT_MEDIA_TYPES = Object.freeze({
  json: 'application/vnd.github+json',
  raw: 'application/vnd.github.raw+json',
  html: 'application/vnd.github.html+json',
  object: 'application/vnd.github.object+json',
  diff: 'application/vnd.github.diff',
  patch: 'application/vnd.github.patch',
  sha: 'application/vnd.github.sha',
  text: 'application/vnd.github.text+json',
})

/** API versions that the client is allowed to announce. */
export const SUPPORTED_API_VERSIONS = Object.freeze(['2022-11-28'])

export const DEFAULTS = Object.freeze({
  timeoutMs: 10_000,
  maxRetries: 2,
  maxRetryAfterMs: 60_000,
  backoffBaseMs: 250,
  backoffMaxMs: 8_000,
  perPage: 30,
  maxPages: 10,
  maxItems: 1_000,
  etagCacheSize: 256,
})

/** Hard ceilings that configuration cannot exceed. */
export const LIMITS = Object.freeze({
  timeoutMs: 120_000,
  maxRetries: 5,
  maxRetryAfterMs: 15 * 60_000,
  perPage: 100,
  maxPages: 100,
  maxItems: 10_000,
  etagCacheSize: 10_000,
  requestIdLength: 128,
  seedLength: 256,
})

/** Result statuses used by the nx-integration/v1 envelope. */
export const STATUS = Object.freeze({
  ok: 'ok',
  reject: 'reject',
  failClosed: 'fail_closed',
})

/** Envelope actions used by this client. */
export const ACTION = Object.freeze({
  read: 'read',
  deny: 'deny',
})

/**
 * Every machine-readable reason code the client can return.
 * The README documents each one; tests assert that the list stays in sync.
 */
export const REASON = Object.freeze({
  ok: 'ok',
  notModified: 'not_modified',
  paginationTruncated: 'pagination_truncated',
  malformedInput: 'malformed_input',
  missingToken: 'missing_token',
  transportForbidden: 'transport_forbidden',
  transportError: 'transport_error',
  timeout: 'timeout',
  malformedResponse: 'malformed_response',
  deniedSideEffect: 'denied_side_effect',
  http401: 'http_401',
  http403: 'http_403',
  http404: 'http_404',
  http409: 'http_409',
  http422: 'http_422',
  http429: 'http_429',
  http5xx: 'http_5xx',
  httpRedirect: 'http_redirect',
  httpUnexpected: 'http_unexpected',
  internalError: 'internal_error',
})

export const ALL_REASONS = Object.freeze(Object.values(REASON))

/** Receipt types from the nx-integration/v1 contract that this client emits. */
export const RECEIPT_TYPE = Object.freeze({
  read: 'nx.heartbeat',
  pullRequest: 'github.pull_request',
  workflowRun: 'github.workflow_run',
  push: 'github.push',
  deny: 'nx.deny',
})

/** Response headers that may be surfaced to callers and receipts. */
export const PUBLIC_RESPONSE_HEADERS = Object.freeze([
  'etag',
  'last-modified',
  'link',
  'retry-after',
  'x-github-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-resource',
  'x-ratelimit-used',
  'x-github-api-version-selected',
  'content-type',
  'location',
])

/** HTTP statuses that may be retried with bounded attempts. */
export const RETRYABLE_STATUSES = Object.freeze([429, 502, 503, 504])

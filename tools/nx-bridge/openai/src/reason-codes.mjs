/**
 * Reason codes emitted by the OpenAI adapter.
 *
 * Every envelope returned by this package carries one of these codes in
 * `reason`. The frozen BUILD-NX contract codes come first; adapter-specific
 * codes follow. Codes are short, stable, snake_case machine identifiers.
 */

export const REASONS = Object.freeze({
  OK: 'ok',
  MOCK: 'mock',
  MISSING_TOKEN: 'missing_token',
  DENIED_SIDE_EFFECT: 'denied_side_effect',
  MALFORMED_INPUT: 'malformed_input',
  TRANSPORT_FORBIDDEN: 'transport_forbidden',
  HTTP_403: 'http_403',
  SIGNATURE_INVALID: 'signature_invalid',
  REPLAY: 'replay',
  TIMEOUT: 'timeout',
  SECRET_IN_PROMPT: 'secret_in_prompt',
  UNKNOWN_ROLE: 'unknown_role',
  EMPTY_MESSAGES: 'empty_messages',
  SYSTEM_PROMPT_TOO_LARGE: 'system_prompt_too_large',
  MESSAGE_TOO_LARGE: 'message_too_large',
  TOO_MANY_MESSAGES: 'too_many_messages',
  OVER_BUDGET: 'over_budget',
  CONTEXT_OVERFLOW: 'context_overflow',
  UNKNOWN_MODEL: 'unknown_model',
  MODEL_CAPABILITY: 'model_capability',
  INVALID_TOOLS: 'invalid_tools',
  INVALID_TOOL_SCHEMA: 'invalid_tool_schema',
  INVALID_TOOL_CHOICE: 'invalid_tool_choice',
  TOOL_CALL_MISMATCH: 'tool_call_mismatch',
  INVALID_PARAMETER: 'invalid_parameter',
  TRANSPORT_ERROR: 'transport_error',
  HTTP_401: 'http_401',
  HTTP_404: 'http_404',
  HTTP_429: 'http_429',
  HTTP_5XX: 'http_5xx',
  HTTP_UNEXPECTED: 'http_unexpected',
  BAD_RESPONSE: 'bad_response',
  CONVERSATION_NOT_FOUND: 'conversation_not_found',
  CONVERSATION_LIMIT: 'conversation_limit',
  STREAM_ABORTED: 'stream_aborted',
})

/** Human description of each code. Used by the README table and by `describeReason`. */
export const REASON_DESCRIPTIONS = Object.freeze({
  ok: 'Call succeeded.',
  mock: 'Call succeeded using the deterministic seeded mock; no network was used.',
  missing_token: 'A live path was requested but no OPENAI_API_KEY is present.',
  denied_side_effect: 'The requested action is a side effect (live call, send, enable) and is always denied this wave.',
  malformed_input: 'The request is not a valid object or has the wrong shape.',
  transport_forbidden: 'A transport call was requested but no transport was injected; the adapter never falls back to fetch.',
  http_403: 'The injected transport answered 403. One attempt only; no retry.',
  signature_invalid: 'A receipt or webhook signature did not verify.',
  replay: 'A nonce was seen before.',
  timeout: 'The injected transport did not answer within timeoutMs.',
  secret_in_prompt: 'A message, tool definition or tool argument contains secret-shaped content. It is rejected and never echoed.',
  unknown_role: 'A message role is not one of system, developer, user, assistant, tool.',
  empty_messages: 'The messages array is missing or empty.',
  system_prompt_too_large: 'The combined system/developer prompt exceeds the configured limit.',
  message_too_large: 'A single message exceeds the configured per-message character limit.',
  too_many_messages: 'The request has more messages than the configured limit.',
  over_budget: 'Estimated prompt plus requested completion tokens exceed the request budget.',
  context_overflow: 'Estimated tokens exceed the model context window.',
  unknown_model: 'The model id is not in the catalog and strictModels is enabled.',
  model_capability: 'The model does not support the requested feature (tools, embeddings, streaming).',
  invalid_tools: 'The tools array is not an array of function tool objects.',
  invalid_tool_schema: 'A tool parameters schema is not a supported JSON Schema object.',
  invalid_tool_choice: 'tool_choice refers to an unknown tool or has an invalid shape.',
  tool_call_mismatch: 'A tool message does not answer a preceding assistant tool call.',
  invalid_parameter: 'A numeric or enumerated request parameter is out of range.',
  transport_error: 'The injected transport threw or returned a non-object.',
  http_401: 'The injected transport answered 401.',
  http_404: 'The injected transport answered 404.',
  http_429: 'The injected transport answered 429; Retry-After is reported when present.',
  http_5xx: 'The injected transport answered a 5xx status.',
  http_unexpected: 'The injected transport answered an unexpected status code.',
  bad_response: 'The transport answered 2xx but the body is not a valid OpenAI-shaped response.',
  conversation_not_found: 'The conversation id does not exist in the store.',
  conversation_limit: 'The conversation store reached its configured capacity.',
  stream_aborted: 'The stream consumer aborted via the injected AbortSignal.',
})

const KNOWN = new Set(Object.values(REASONS))

export function isReason(code) {
  return typeof code === 'string' && KNOWN.has(code)
}

export function describeReason(code) {
  return isReason(code) ? REASON_DESCRIPTIONS[code] : 'Unknown reason code.'
}

/** Map an HTTP status from an injected transport to a reason code. */
export function reasonForStatus(status) {
  const s = Number(status)
  if (!Number.isInteger(s)) return REASONS.BAD_RESPONSE
  if (s >= 200 && s < 300) return REASONS.OK
  if (s === 401) return REASONS.HTTP_401
  if (s === 403) return REASONS.HTTP_403
  if (s === 404) return REASONS.HTTP_404
  if (s === 408) return REASONS.TIMEOUT
  if (s === 429) return REASONS.HTTP_429
  if (s >= 500 && s < 600) return REASONS.HTTP_5XX
  return REASONS.HTTP_UNEXPECTED
}

/** Statuses that may be retried by the transport wrapper. 403 is never retried. */
export function isRetryableStatus(status) {
  const s = Number(status)
  return s === 429 || s === 408 || (s >= 500 && s < 600 && s !== 501)
}

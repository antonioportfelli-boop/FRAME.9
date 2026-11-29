/**
 * Builds HTTP request descriptors that match the public OpenAI REST API
 * (`https://api.openai.com/v1/...`). Descriptors are data only. They carry a
 * redacted Authorization header; the raw key never enters a descriptor.
 *
 * `planDispatch` decides what may happen to a descriptor:
 * - mode 'live'      -> always denied (`denied_side_effect`) this wave
 * - mode 'transport' -> allowed only when a transport was injected
 * - mode 'mock'      -> served by the deterministic mock
 */
import { REASONS } from './reason-codes.mjs'

export const OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const DISPATCH_MODES = Object.freeze(['mock', 'transport', 'live'])
export const DEFAULT_TIMEOUT_MS = 30000

export const ENDPOINTS = Object.freeze({
  chat: Object.freeze({ method: 'POST', path: '/chat/completions' }),
  embeddings: Object.freeze({ method: 'POST', path: '/embeddings' }),
  models: Object.freeze({ method: 'GET', path: '/models' }),
  model: Object.freeze({ method: 'GET', path: '/models/{id}' }),
})

const CHAT_FIELDS = [
  'model', 'messages', 'tools', 'tool_choice', 'temperature', 'top_p', 'n', 'stop', 'presence_penalty',
  'frequency_penalty', 'response_format', 'seed', 'user', 'stream', 'stream_options',
]

function headers({ tokenPresent, requestId, idempotencyKey, json }) {
  const h = {
    accept: 'application/json',
    authorization: tokenPresent ? 'Bearer [REDACTED]' : '[ABSENT]',
    'x-request-id': requestId || '',
  }
  if (json) h['content-type'] = 'application/json'
  if (idempotencyKey) h['idempotency-key'] = idempotencyKey
  return h
}

function seedToInt(seed) {
  if (Number.isInteger(seed)) return seed
  const s = String(seed ?? '')
  let h = 0
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** Chat completions request body in the public API field names. */
export function chatBody(request) {
  const body = {}
  for (const f of CHAT_FIELDS) if (request[f] !== undefined) body[f] = request[f]
  if (request.budget?.maxTokens !== undefined && body.max_completion_tokens === undefined) body.max_completion_tokens = request.budget.maxTokens
  if (request.seed !== undefined) body.seed = seedToInt(request.seed)
  if (body.stream === true && body.stream_options === undefined) body.stream_options = { include_usage: true }
  return body
}

export function buildChatRequest(request, { tokenPresent = false, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return Object.freeze({
    method: ENDPOINTS.chat.method,
    url: `${OPENAI_BASE_URL}${ENDPOINTS.chat.path}`,
    path: ENDPOINTS.chat.path,
    query: {},
    headers: headers({ tokenPresent, requestId: request.requestId, idempotencyKey: request.idempotencyKey, json: true }),
    body: chatBody(request),
    timeoutMs,
  })
}

export function buildEmbeddingsRequest(request, { tokenPresent = false, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const body = { model: request.model, input: request.input }
  if (request.dimensions !== undefined) body.dimensions = request.dimensions
  if (request.encoding_format !== undefined) body.encoding_format = request.encoding_format
  return Object.freeze({
    method: ENDPOINTS.embeddings.method,
    url: `${OPENAI_BASE_URL}${ENDPOINTS.embeddings.path}`,
    path: ENDPOINTS.embeddings.path,
    query: {},
    headers: headers({ tokenPresent, requestId: request.requestId, json: true }),
    body,
    timeoutMs,
  })
}

export function buildModelsRequest({ id, requestId } = {}, { tokenPresent = false, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const path = id ? ENDPOINTS.model.path.replace('{id}', encodeURIComponent(id)) : ENDPOINTS.models.path
  return Object.freeze({
    method: 'GET',
    url: `${OPENAI_BASE_URL}${path}`,
    path,
    query: {},
    headers: headers({ tokenPresent, requestId, json: false }),
    body: null,
    timeoutMs,
  })
}

/** Decide whether a descriptor may be dispatched. Returns { allowed, route, reason }. */
export function planDispatch({ mode = 'mock', transport = null } = {}) {
  if (!DISPATCH_MODES.includes(mode)) return { allowed: false, route: 'none', reason: REASONS.INVALID_PARAMETER }
  if (mode === 'live') return { allowed: false, route: 'none', reason: REASONS.DENIED_SIDE_EFFECT }
  if (mode === 'transport') {
    if (!transport || typeof transport.request !== 'function') return { allowed: false, route: 'none', reason: REASONS.TRANSPORT_FORBIDDEN }
    return { allowed: true, route: 'transport', reason: REASONS.OK }
  }
  return { allowed: true, route: 'mock', reason: REASONS.MOCK }
}

/** True when the descriptor contains no raw credential material. Used as a final guard. */
export function descriptorIsRedacted(descriptor) {
  const auth = descriptor?.headers?.authorization
  return auth === 'Bearer [REDACTED]' || auth === '[ABSENT]'
}

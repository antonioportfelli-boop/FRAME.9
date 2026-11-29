/** OpenAI / ChatGPT adapter. Default is a deterministic mock. Live HTTP is denied this wave. */
// Local copy (BUILD-NX L02): env defaults to {} so the client never reads process.env unless a caller injects it.
import {
  ENV_NAMES,
  containsSecretShape,
  failClosed,
  ok,
  publicTokenState,
  redactValue,
  resolveToken,
  sha256Hex,
} from './integration-api.mjs'

export const OPENAI_MOCK_MODELS = Object.freeze(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'])
export const OPENAI_ROLES = Object.freeze(['system', 'user', 'assistant', 'tool'])

export function mockComplete({ requestId, model, messages, seed, budget }) {
  const mid = OPENAI_MOCK_MODELS.includes(model) ? model : 'gpt-4o-mini'
  const canonical = JSON.stringify({ model: mid, messages: redactValue(messages), seed: seed ?? '' })
  const digest = sha256Hex(canonical)
  const maxTokens = Number(budget?.maxTokens ?? 256)
  const text = `mock:${mid}:${digest.slice(0, 24)}`
  return ok(
    'complete',
    {
      source: 'mock',
      model: mid,
      text,
      usage: { prompt: messages.length, completion: 1, total: messages.length + 1, maxTokens },
      digest,
    },
    { seed, requestId, reason: 'mock' },
  )
}

export function createOpenaiAdapter({ env = {}, transport = null, seed = '' } = {}) {
  const resolved = resolveToken(env, ENV_NAMES.openai)

  async function complete(request = {}) {
    const requestId = request.requestId ?? ''
    const model = request.model ?? 'gpt-4o-mini'
    const messages = request.messages
    const mode = request.mode ?? 'mock'
    if (!Array.isArray(messages) || messages.length === 0) {
      return failClosed('malformed_input', { seed: request.seed ?? seed, requestId })
    }
    if (messages.some((m) => !m || !OPENAI_ROLES.includes(m.role) || typeof m.content !== 'string')) {
      return failClosed('malformed_input', { seed: request.seed ?? seed, requestId })
    }
    if (containsSecretShape(messages)) {
      return failClosed('secret_in_prompt', { seed: request.seed ?? seed, requestId })
    }
    if (mode === 'live') {
      return failClosed('denied_side_effect', { seed: request.seed ?? seed, requestId, action: 'deny' })
    }
    if (transport && mode === 'transport') {
      try {
        const res = await transport.request({ model, messages, requestId })
        return ok('complete', redactValue({ source: 'transport', body: res?.body ?? null }), {
          seed: request.seed ?? seed,
          requestId,
        })
      } catch {
        return failClosed('transport_error', { seed: request.seed ?? seed, requestId })
      }
    }
    return mockComplete({
      requestId,
      model,
      messages,
      seed: request.seed ?? seed,
      budget: request.budget,
    })
  }

  return Object.freeze({
    apiVersion: 'nx-integration/v1',
    token: publicTokenState(resolved),
    models: OPENAI_MOCK_MODELS,
    complete,
    liveComplete: async (args = {}) => failClosed('denied_side_effect', { seed, requestId: args.requestId, action: 'deny' }),
  })
}

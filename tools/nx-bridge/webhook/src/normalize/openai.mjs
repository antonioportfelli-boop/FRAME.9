/**
 * OpenAI (mock) completion-event normaliser: openai.completion.
 *
 * Accepts Standard-Webhooks-shaped events (`object: "event"`) whose type is a
 * response lifecycle event. Generated text is never copied: only its length
 * and sha256 are recorded. The receipt always states `source: 'mock'` because
 * this wave never calls the live API.
 */
import { containsSecretShape, sha256Hex } from '../../_common/integration-api.mjs'
import { fail, int, isObject, oneOf, str } from './util.mjs'

export const OPENAI_EVENT_TYPES = Object.freeze([
  'response.completed',
  'response.failed',
  'response.cancelled',
  'response.incomplete',
])
export const OPENAI_MOCK_MODELS = Object.freeze(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'])
const EVENT_ID_RE = /^evt_[A-Za-z0-9]{8,64}$/
const RESPONSE_ID_RE = /^resp_[A-Za-z0-9]{8,64}$/

function outputText(data) {
  if (typeof data.output_text === 'string') return data.output_text
  if (!Array.isArray(data.output)) return null
  const parts = []
  for (const item of data.output) {
    if (!isObject(item) || !Array.isArray(item.content)) continue
    for (const c of item.content) if (isObject(c) && typeof c.text === 'string') parts.push(c.text)
  }
  return parts.length ? parts.join('') : null
}

export function normalizeOpenai(_event, payload) {
  if (!isObject(payload)) return fail('schema_invalid', 'openai payload not an object')
  if (payload.object !== 'event') return fail('schema_invalid', 'openai: object')
  const eventId = typeof payload.id === 'string' && EVENT_ID_RE.test(payload.id) ? payload.id : null
  if (!eventId) return fail('schema_invalid', 'openai: id')
  if (typeof payload.type !== 'string') return fail('schema_invalid', 'openai: type')
  const type = oneOf(payload.type, OPENAI_EVENT_TYPES)
  if (!type) return fail('unsupported_event', `openai event ${payload.type}`)
  const data = isObject(payload.data) ? payload.data : null
  if (!data) return fail('schema_invalid', 'openai: data')
  const responseId = typeof data.id === 'string' && RESPONSE_ID_RE.test(data.id) ? data.id : null
  if (!responseId) return fail('schema_invalid', 'openai: data.id')
  const usage = isObject(data.usage) ? data.usage : {}
  const text = outputText(data)
  const model = str(data.model, 64)
  const fields = {
    source: 'mock',
    eventId,
    eventType: type,
    outcome: type.slice('response.'.length),
    createdAt: int(payload.created_at, { min: 0 }),
    responseId,
    model,
    knownMockModel: model !== null && OPENAI_MOCK_MODELS.includes(model),
    status: str(data.status, 32),
    usage: {
      input: int(usage.input_tokens, { min: 0 }),
      output: int(usage.output_tokens, { min: 0 }),
      total: int(usage.total_tokens, { min: 0 }),
    },
    outputChars: text === null ? null : text.length,
    outputSha256: text === null ? null : sha256Hex(text),
    credentialShapeDetected: containsSecretShape(payload),
    errorCode: isObject(data.error) ? str(data.error.code, 64) : null,
  }
  return {
    ok: true,
    type: 'openai.completion',
    action: 'complete',
    fields,
    refs: { repo: null, ref: null, siteId: null, deployId: null, previewUrl: null },
  }
}

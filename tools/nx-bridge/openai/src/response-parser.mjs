/**
 * Validate and normalise OpenAI-shaped response bodies returned by an
 * injected transport. Anything that does not match the documented shape is
 * `bad_response`. Content is redacted before it leaves the parser.
 */
import { REASONS } from './reason-codes.mjs'
import { redactDeep } from './secrets.mjs'

const FINISH_REASONS = new Set(['stop', 'length', 'tool_calls', 'content_filter', 'function_call'])

function bad(problem) {
  return { ok: false, reason: REASONS.BAD_RESPONSE, detail: { problem }, value: null }
}

function parseBody(body) {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body)
    } catch {
      return undefined
    }
  }
  return body
}

function nonNegInt(v) {
  return Number.isInteger(v) && v >= 0
}

export function parseUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const p = usage.prompt_tokens
  const c = usage.completion_tokens ?? 0
  const t = usage.total_tokens ?? (nonNegInt(p) && nonNegInt(c) ? p + c : undefined)
  if (!nonNegInt(p) || !nonNegInt(c) || !nonNegInt(t)) return null
  return { prompt_tokens: p, completion_tokens: c, total_tokens: t }
}

export function parseChatCompletion(rawBody) {
  const body = parseBody(rawBody)
  if (!body || typeof body !== 'object') return bad('not_object')
  if (body.object !== 'chat.completion') return bad('object')
  if (typeof body.id !== 'string' || !body.id) return bad('id')
  if (typeof body.model !== 'string') return bad('model')
  if (!Array.isArray(body.choices) || body.choices.length === 0) return bad('choices')
  const choices = []
  for (const ch of body.choices) {
    if (!ch || !Number.isInteger(ch.index)) return bad('choice.index')
    const msg = ch.message
    if (!msg || msg.role !== 'assistant') return bad('choice.message')
    const hasCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
    if (!hasCalls && typeof msg.content !== 'string') return bad('choice.message.content')
    if (ch.finish_reason !== null && ch.finish_reason !== undefined && !FINISH_REASONS.has(ch.finish_reason)) return bad('choice.finish_reason')
    choices.push({ index: ch.index, message: redactDeep(msg), finish_reason: ch.finish_reason ?? null, logprobs: null })
  }
  const usage = parseUsage(body.usage)
  if (body.usage !== undefined && usage === null) return bad('usage')
  return {
    ok: true,
    reason: REASONS.OK,
    detail: null,
    value: {
      id: body.id,
      object: 'chat.completion',
      created: Number.isInteger(body.created) ? body.created : 0,
      model: body.model,
      system_fingerprint: typeof body.system_fingerprint === 'string' ? body.system_fingerprint : null,
      choices,
      usage,
    },
  }
}

export function parseEmbeddings(rawBody, { expectedCount } = {}) {
  const body = parseBody(rawBody)
  if (!body || typeof body !== 'object' || body.object !== 'list' || !Array.isArray(body.data)) return bad('shape')
  let dims = null
  for (const d of body.data) {
    if (!d || d.object !== 'embedding' || !Number.isInteger(d.index) || !Array.isArray(d.embedding)) return bad('item')
    if (!d.embedding.every((x) => typeof x === 'number' && Number.isFinite(x))) return bad('item.values')
    if (dims === null) dims = d.embedding.length
    else if (dims !== d.embedding.length) return bad('dimensions_mismatch')
  }
  if (expectedCount !== undefined && body.data.length !== expectedCount) return bad('count')
  return {
    ok: true,
    reason: REASONS.OK,
    detail: null,
    value: {
      object: 'list',
      model: typeof body.model === 'string' ? body.model : null,
      data: body.data.map((d) => ({ object: 'embedding', index: d.index, embedding: d.embedding.slice() })).sort((a, b) => a.index - b.index),
      usage: body.usage ? { prompt_tokens: body.usage.prompt_tokens ?? 0, total_tokens: body.usage.total_tokens ?? 0 } : null,
      dimensions: dims,
    },
  }
}

export function parseModelList(rawBody) {
  const body = parseBody(rawBody)
  if (!body || body.object !== 'list' || !Array.isArray(body.data)) return bad('shape')
  const data = []
  for (const m of body.data) {
    if (!m || typeof m.id !== 'string' || !m.id) return bad('item')
    data.push({ id: m.id, object: 'model', owned_by: typeof m.owned_by === 'string' ? m.owned_by : null, created: Number.isInteger(m.created) ? m.created : null })
  }
  data.sort((a, b) => a.id.localeCompare(b.id))
  return { ok: true, reason: REASONS.OK, detail: null, value: { object: 'list', data } }
}

/** Extract an OpenAI error object ({ error: { type, code, message } }) without echoing message text. */
export function parseErrorBody(rawBody) {
  const body = parseBody(rawBody)
  const e = body?.error
  if (!e || typeof e !== 'object') return null
  return {
    type: typeof e.type === 'string' ? e.type : null,
    code: typeof e.code === 'string' ? e.code : null,
    param: typeof e.param === 'string' ? e.param : null,
  }
}

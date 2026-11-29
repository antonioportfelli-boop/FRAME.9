/**
 * Tool / function-calling support for the mock: deterministic selection of a
 * tool, schema-valid argument fabrication, call id generation, and validation
 * of tool-call arguments returned by a transport.
 */
import { exampleFor, validate } from './json-schema.mjs'
import { createPrng, deriveSeed } from './prng.mjs'
import { REASONS } from './reason-codes.mjs'
import { hasSecret } from './secrets.mjs'

/** Normalise a tools list to the fields the adapter uses. Assumes validateTools passed. */
export function normalizeTools(tools) {
  if (!Array.isArray(tools)) return []
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.function.name,
      description: typeof t.function.description === 'string' ? t.function.description : '',
      parameters: t.function.parameters ?? { type: 'object', properties: {} },
      strict: t.function.strict === true,
    },
  }))
}

function words(text) {
  return new Set(String(text ?? '').toLowerCase().match(/[a-z0-9õäöüšž]+/g) ?? [])
}

/**
 * Score tools by word overlap between the last user message and the tool
 * name/description. Ties break by declaration order. Pure and deterministic.
 */
export function rankTools(tools, messages) {
  const lastUser = Array.isArray(messages) ? [...messages].reverse().find((m) => m?.role === 'user') : null
  const query = words(typeof lastUser?.content === 'string' ? lastUser.content : '')
  return normalizeTools(tools)
    .map((t, index) => {
      const nameParts = t.function.name.toLowerCase().split(/[_-]+/)
      const desc = words(t.function.description)
      let score = 0
      for (const w of query) {
        if (nameParts.includes(w)) score += 3
        if (desc.has(w)) score += 1
      }
      return { name: t.function.name, score, index, tool: t }
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
}

/**
 * Decide whether the mock should emit a tool call and which tool.
 * - tool_choice 'none' or no tools: no call
 * - specific function: that tool
 * - 'required': best-ranked tool
 * - 'auto': best-ranked tool only when it scored > 0 and the last message is from the user
 */
export function chooseTool({ tools, toolChoice, messages }) {
  if (!Array.isArray(tools) || tools.length === 0) return null
  if (toolChoice === 'none') return null
  const ranked = rankTools(tools, messages)
  if (toolChoice && typeof toolChoice === 'object') {
    return ranked.find((r) => r.name === toolChoice.function?.name)?.tool ?? null
  }
  if (toolChoice === 'required') return ranked[0].tool
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null
  if (last?.role !== 'user') return null
  return ranked[0].score > 0 ? ranked[0].tool : null
}

/** Deterministic tool call id in the OpenAI `call_` style. */
export function toolCallId(seed, index = 0) {
  return `call_${deriveSeed(seed, `tool_call:${index}`).slice(0, 24)}`
}

/** Build a schema-valid mock tool call for `tool`. */
export function mockToolCall(tool, { seed, index = 0 } = {}) {
  const prng = createPrng(deriveSeed(seed, `args:${tool.function.name}:${index}`))
  const args = exampleFor(tool.function.parameters, prng) ?? {}
  return {
    id: toolCallId(seed, index),
    type: 'function',
    function: { name: tool.function.name, arguments: JSON.stringify(args) },
  }
}

/**
 * Validate a tool call (from a transport response) against declared tools.
 * Returns { ok, reason, detail, args }.
 */
export function validateToolCall(call, tools) {
  if (!call || call.type !== 'function' || typeof call.function?.name !== 'string') {
    return { ok: false, reason: REASONS.BAD_RESPONSE, detail: { problem: 'shape' }, args: null }
  }
  const tool = normalizeTools(tools).find((t) => t.function.name === call.function.name)
  if (!tool) return { ok: false, reason: REASONS.TOOL_CALL_MISMATCH, detail: { problem: 'unknown_tool' }, args: null }
  let args
  try {
    args = JSON.parse(call.function.arguments ?? '')
  } catch {
    return { ok: false, reason: REASONS.BAD_RESPONSE, detail: { problem: 'arguments_not_json' }, args: null }
  }
  if (hasSecret(args)) return { ok: false, reason: REASONS.SECRET_IN_PROMPT, detail: { problem: 'secret_in_arguments' }, args: null }
  const errors = validate(tool.function.parameters, args)
  if (errors.length) return { ok: false, reason: REASONS.INVALID_TOOL_SCHEMA, detail: { errors: errors.slice(0, 5) }, args: null }
  return { ok: true, reason: REASONS.OK, detail: null, args }
}

/** Build the `tool` role message that answers a call. Output is JSON-serialised when not a string. */
export function toolResultMessage(callId, output) {
  return {
    role: 'tool',
    tool_call_id: String(callId ?? ''),
    content: typeof output === 'string' ? output : JSON.stringify(output ?? null),
  }
}

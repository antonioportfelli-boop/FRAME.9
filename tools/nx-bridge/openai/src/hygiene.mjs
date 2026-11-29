/**
 * Prompt hygiene: role validation, size limits, secret rejection, tool and
 * tool_choice checks, tool-call pairing. Every check returns a plain result
 * `{ ok, reason, detail }` and never throws. `detail` never contains message
 * text, only indexes, paths and kinds, so it is safe to log.
 */
import { checkSchema } from './json-schema.mjs'
import { REASONS } from './reason-codes.mjs'
import { scanValue } from './secrets.mjs'

export const MESSAGE_ROLES = Object.freeze(['system', 'developer', 'user', 'assistant', 'tool'])

export const DEFAULT_LIMITS = Object.freeze({
  maxMessages: 256,
  maxMessageChars: 64000,
  maxSystemPromptChars: 16000,
  maxTools: 64,
  maxToolNameLength: 64,
  maxToolDescriptionChars: 2048,
})

const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/

function pass() {
  return { ok: true, reason: REASONS.OK, detail: null }
}

function fail(reason, detail) {
  return { ok: false, reason, detail: detail ?? null }
}

export function resolveLimits(overrides) {
  const out = { ...DEFAULT_LIMITS }
  if (overrides && typeof overrides === 'object') {
    for (const key of Object.keys(DEFAULT_LIMITS)) {
      const v = overrides[key]
      if (Number.isInteger(v) && v > 0) out[key] = v
    }
  }
  return Object.freeze(out)
}

function contentLength(content) {
  if (typeof content === 'string') return content.length
  if (Array.isArray(content)) return content.reduce((a, p) => a + (typeof p?.text === 'string' ? p.text.length : 0), 0)
  return 0
}

function validContent(message) {
  const c = message.content
  if (typeof c === 'string') return true
  if (c === null && message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return true
  if (Array.isArray(c)) return c.length > 0 && c.every((p) => p && p.type === 'text' && typeof p.text === 'string')
  return false
}

/** Validate structure and roles of a messages array. */
export function validateMessages(messages, limits = DEFAULT_LIMITS) {
  if (!Array.isArray(messages) || messages.length === 0) return fail(REASONS.EMPTY_MESSAGES, { count: 0 })
  if (messages.length > limits.maxMessages) return fail(REASONS.TOO_MANY_MESSAGES, { count: messages.length, limit: limits.maxMessages })
  let systemChars = 0
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]
    if (!m || typeof m !== 'object' || Array.isArray(m)) return fail(REASONS.MALFORMED_INPUT, { index: i, problem: 'not_object' })
    if (!MESSAGE_ROLES.includes(m.role)) return fail(REASONS.UNKNOWN_ROLE, { index: i })
    if (!validContent(m)) return fail(REASONS.MALFORMED_INPUT, { index: i, problem: 'content' })
    if (m.name !== undefined && (typeof m.name !== 'string' || !TOOL_NAME_RE.test(m.name))) {
      return fail(REASONS.MALFORMED_INPUT, { index: i, problem: 'name' })
    }
    const len = contentLength(m.content)
    if (len > limits.maxMessageChars) return fail(REASONS.MESSAGE_TOO_LARGE, { index: i, chars: len, limit: limits.maxMessageChars })
    if (m.role === 'system' || m.role === 'developer') systemChars += len
    if (m.role === 'tool' && (typeof m.tool_call_id !== 'string' || !m.tool_call_id)) {
      return fail(REASONS.MALFORMED_INPUT, { index: i, problem: 'tool_call_id' })
    }
    if (m.tool_calls !== undefined) {
      if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) return fail(REASONS.MALFORMED_INPUT, { index: i, problem: 'tool_calls' })
      for (let j = 0; j < m.tool_calls.length; j += 1) {
        const c = m.tool_calls[j]
        if (!c || c.type !== 'function' || typeof c.id !== 'string' || !c.id || typeof c.function?.name !== 'string' || typeof c.function?.arguments !== 'string') {
          return fail(REASONS.MALFORMED_INPUT, { index: i, problem: `tool_calls[${j}]` })
        }
      }
    }
  }
  if (systemChars > limits.maxSystemPromptChars) {
    return fail(REASONS.SYSTEM_PROMPT_TOO_LARGE, { chars: systemChars, limit: limits.maxSystemPromptChars })
  }
  return pass()
}

/**
 * Every tool message must answer an id from the closest preceding assistant
 * tool_calls block, and each id may be answered once.
 */
export function validateToolPairing(messages) {
  if (!Array.isArray(messages)) return fail(REASONS.MALFORMED_INPUT, null)
  let open = new Set()
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]
    if (m?.role === 'assistant') {
      open = new Set(Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => c.id) : [])
    } else if (m?.role === 'tool') {
      if (!open.has(m.tool_call_id)) return fail(REASONS.TOOL_CALL_MISMATCH, { index: i })
      open.delete(m.tool_call_id)
    } else if (m?.role === 'user') {
      open = new Set()
    }
  }
  return pass()
}

/** Reject secret-shaped content anywhere in messages. Returns kinds and paths only. */
export function checkSecrets(value, root = '$') {
  const hits = scanValue(value, root)
  if (hits.length === 0) return pass()
  const kinds = [...new Set(hits.map((h) => h.kind))].sort()
  const paths = [...new Set(hits.map((h) => h.path))].slice(0, 8)
  return fail(REASONS.SECRET_IN_PROMPT, { kinds, paths, count: hits.length })
}

/** Validate a tools array (OpenAI function-tool shape). */
export function validateTools(tools, limits = DEFAULT_LIMITS) {
  if (tools === undefined || tools === null) return pass()
  if (!Array.isArray(tools)) return fail(REASONS.INVALID_TOOLS, { problem: 'not_array' })
  if (tools.length > limits.maxTools) return fail(REASONS.INVALID_TOOLS, { problem: 'too_many', count: tools.length, limit: limits.maxTools })
  const names = new Set()
  for (let i = 0; i < tools.length; i += 1) {
    const t = tools[i]
    if (!t || typeof t !== 'object' || Array.isArray(t)) return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'not_object' })
    if (t.type !== 'function') return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'type' })
    const fn = t.function
    if (!fn || typeof fn !== 'object') return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'function' })
    if (typeof fn.name !== 'string' || !TOOL_NAME_RE.test(fn.name) || fn.name.length > limits.maxToolNameLength) {
      return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'name' })
    }
    if (names.has(fn.name)) return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'duplicate_name' })
    names.add(fn.name)
    if (fn.description !== undefined && (typeof fn.description !== 'string' || fn.description.length > limits.maxToolDescriptionChars)) {
      return fail(REASONS.INVALID_TOOLS, { index: i, problem: 'description' })
    }
    if (fn.parameters !== undefined) {
      const problems = checkSchema(fn.parameters)
      if (problems.length) return fail(REASONS.INVALID_TOOL_SCHEMA, { index: i, problems: problems.slice(0, 5) })
      const top = fn.parameters.type
      if (top !== undefined && top !== 'object') return fail(REASONS.INVALID_TOOL_SCHEMA, { index: i, problems: [{ path: '#/type', message: 'top-level parameters must be an object schema' }] })
    }
  }
  return pass()
}

/** Validate tool_choice against the tools list. */
export function validateToolChoice(toolChoice, tools) {
  if (toolChoice === undefined || toolChoice === null) return pass()
  const hasTools = Array.isArray(tools) && tools.length > 0
  if (typeof toolChoice === 'string') {
    if (!['none', 'auto', 'required'].includes(toolChoice)) return fail(REASONS.INVALID_TOOL_CHOICE, { problem: 'value' })
    if (toolChoice === 'required' && !hasTools) return fail(REASONS.INVALID_TOOL_CHOICE, { problem: 'required_without_tools' })
    return pass()
  }
  if (typeof toolChoice === 'object' && toolChoice.type === 'function' && typeof toolChoice.function?.name === 'string') {
    if (!hasTools || !tools.some((t) => t?.function?.name === toolChoice.function.name)) {
      return fail(REASONS.INVALID_TOOL_CHOICE, { problem: 'unknown_tool' })
    }
    return pass()
  }
  return fail(REASONS.INVALID_TOOL_CHOICE, { problem: 'shape' })
}

const NUMERIC_PARAMS = Object.freeze({
  temperature: [0, 2],
  top_p: [0, 1],
  presence_penalty: [-2, 2],
  frequency_penalty: [-2, 2],
  n: [1, 8],
})

/** Validate optional sampling parameters. */
export function validateSampling(request) {
  for (const [key, [lo, hi]] of Object.entries(NUMERIC_PARAMS)) {
    const v = request?.[key]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return fail(REASONS.INVALID_PARAMETER, { field: key })
    if (key === 'n' && !Number.isInteger(v)) return fail(REASONS.INVALID_PARAMETER, { field: key })
  }
  if (request?.stop !== undefined) {
    const stop = request.stop
    const ok = typeof stop === 'string' || (Array.isArray(stop) && stop.length <= 4 && stop.every((s) => typeof s === 'string' && s.length > 0))
    if (!ok) return fail(REASONS.INVALID_PARAMETER, { field: 'stop' })
  }
  if (request?.response_format !== undefined) {
    const t = request.response_format?.type
    if (!['text', 'json_object'].includes(t)) return fail(REASONS.INVALID_PARAMETER, { field: 'response_format' })
  }
  return pass()
}

/**
 * Run the full hygiene pipeline over a chat request in a fixed order:
 * structure -> roles -> sizes -> pairing -> tools -> tool_choice -> sampling -> secrets.
 */
export function checkChatRequest(request, limits = DEFAULT_LIMITS) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return fail(REASONS.MALFORMED_INPUT, { problem: 'request' })
  const steps = [
    () => validateMessages(request.messages, limits),
    () => validateToolPairing(request.messages),
    () => validateTools(request.tools, limits),
    () => validateToolChoice(request.tool_choice, request.tools),
    () => validateSampling(request),
    () => checkSecrets(request.messages, '$.messages'),
    () => checkSecrets(request.tools ?? [], '$.tools'),
  ]
  for (const step of steps) {
    const r = step()
    if (!r.ok) return r
  }
  return pass()
}

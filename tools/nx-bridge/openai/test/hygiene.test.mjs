import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkChatRequest,
  checkSecrets,
  DEFAULT_LIMITS,
  resolveLimits,
  validateMessages,
  validateSampling,
  validateToolChoice,
  validateToolPairing,
  validateTools,
} from '../src/hygiene.mjs'
import { REASONS } from '../src/reason-codes.mjs'
import { enPrompt, EN_PROMPTS } from '../fixtures/prompts.en.mjs'
import { ET_PROMPTS } from '../fixtures/prompts.et.mjs'
import { ALL_TOOLS, tools, WEATHER_TOOL } from '../fixtures/tools.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

test('all bilingual fixtures pass the hygiene pipeline', () => {
  for (const p of [...EN_PROMPTS, ...ET_PROMPTS]) {
    const r = checkChatRequest({ messages: p.messages })
    assert.equal(r.ok, true, `${p.id}: ${r.reason}`)
  }
})

test('empty or missing messages fail with empty_messages', () => {
  assert.equal(validateMessages([]).reason, REASONS.EMPTY_MESSAGES)
  assert.equal(validateMessages(undefined).reason, REASONS.EMPTY_MESSAGES)
  assert.equal(validateMessages('hi').reason, REASONS.EMPTY_MESSAGES)
})

test('unknown roles are rejected with the message index only', () => {
  const r = validateMessages([{ role: 'user', content: 'a' }, { role: 'root', content: 'b' }])
  assert.equal(r.reason, REASONS.UNKNOWN_ROLE)
  assert.deepEqual(r.detail, { index: 1 })
})

test('developer role is accepted and counts toward the system prompt limit', () => {
  const limits = resolveLimits({ maxSystemPromptChars: 10 })
  const r = validateMessages([{ role: 'developer', content: 'x'.repeat(11) }, { role: 'user', content: 'hi' }], limits)
  assert.equal(r.reason, REASONS.SYSTEM_PROMPT_TOO_LARGE)
})

test('system prompt limit sums all system messages', () => {
  const limits = resolveLimits({ maxSystemPromptChars: 20 })
  const msgs = [{ role: 'system', content: 'a'.repeat(12) }, { role: 'system', content: 'b'.repeat(12) }, { role: 'user', content: 'q' }]
  const r = validateMessages(msgs, limits)
  assert.equal(r.reason, REASONS.SYSTEM_PROMPT_TOO_LARGE)
  assert.deepEqual(r.detail, { chars: 24, limit: 20 })
})

test('per-message and message-count limits apply', () => {
  const limits = resolveLimits({ maxMessageChars: 5, maxMessages: 2 })
  assert.equal(validateMessages([{ role: 'user', content: 'abcdef' }], limits).reason, REASONS.MESSAGE_TOO_LARGE)
  assert.equal(validateMessages([1, 2, 3].map(() => ({ role: 'user', content: 'a' })), limits).reason, REASONS.TOO_MANY_MESSAGES)
})

test('resolveLimits ignores invalid overrides', () => {
  const l = resolveLimits({ maxMessages: -1, maxTools: 'x', maxMessageChars: 10 })
  assert.equal(l.maxMessages, DEFAULT_LIMITS.maxMessages)
  assert.equal(l.maxTools, DEFAULT_LIMITS.maxTools)
  assert.equal(l.maxMessageChars, 10)
  assert.ok(Object.isFrozen(l))
})

test('content must be a string, text parts, or null with tool calls', () => {
  assert.equal(validateMessages([{ role: 'user', content: 5 }]).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages([{ role: 'user', content: [] }]).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages([{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }]).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages([{ role: 'assistant', content: null }]).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages(enPrompt('en.parts')).ok, true)
})

test('names must match the tool-name pattern', () => {
  assert.equal(validateMessages([{ role: 'user', content: 'a', name: 'bad name' }]).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages([{ role: 'user', content: 'a', name: 'theo_1' }]).ok, true)
})

test('tool messages need a tool_call_id and must answer an open call', () => {
  const call = { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{}' } }
  assert.equal(validateMessages([{ role: 'tool', content: 'x' }]).reason, REASONS.MALFORMED_INPUT)
  const good = [{ role: 'user', content: 'q' }, { role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'call_1', content: '{}' }]
  assert.equal(validateToolPairing(good).ok, true)
  const orphan = [{ role: 'user', content: 'q' }, { role: 'tool', tool_call_id: 'call_1', content: '{}' }]
  assert.equal(validateToolPairing(orphan).reason, REASONS.TOOL_CALL_MISMATCH)
  const twice = [...good, { role: 'tool', tool_call_id: 'call_1', content: '{}' }]
  assert.equal(validateToolPairing(twice).reason, REASONS.TOOL_CALL_MISMATCH)
  assert.equal(validateToolPairing('x').reason, REASONS.MALFORMED_INPUT)
})

test('malformed tool_calls entries are rejected', () => {
  const bad = [{ role: 'assistant', content: null, tool_calls: [{ id: '', type: 'function', function: { name: 'x', arguments: '{}' } }] }]
  assert.equal(validateMessages(bad).reason, REASONS.MALFORMED_INPUT)
  assert.equal(validateMessages([{ role: 'user', content: 'a', tool_calls: [] }]).reason, REASONS.MALFORMED_INPUT)
})

test('validateTools accepts fixtures and rejects bad shapes', () => {
  assert.equal(validateTools(tools(...ALL_TOOLS)).ok, true)
  assert.equal(validateTools(undefined).ok, true)
  assert.equal(validateTools({}).reason, REASONS.INVALID_TOOLS)
  assert.equal(validateTools(['x']).reason, REASONS.INVALID_TOOLS)
  assert.equal(validateTools([{ type: 'retrieval' }]).reason, REASONS.INVALID_TOOLS)
  assert.equal(validateTools([{ type: 'function', function: { name: 'has space' } }]).reason, REASONS.INVALID_TOOLS)
  assert.equal(validateTools(tools(WEATHER_TOOL, WEATHER_TOOL)).detail.problem, 'duplicate_name')
})

test('validateTools checks parameter schemas and top-level object type', () => {
  const badSchema = [{ type: 'function', function: { name: 'x', parameters: { type: 'object', $ref: '#/x' } } }]
  assert.equal(validateTools(badSchema).reason, REASONS.INVALID_TOOL_SCHEMA)
  const notObject = [{ type: 'function', function: { name: 'x', parameters: { type: 'string' } } }]
  assert.equal(validateTools(notObject).reason, REASONS.INVALID_TOOL_SCHEMA)
})

test('validateTools enforces tool count and description limits', () => {
  const many = Array.from({ length: 3 }, (_, i) => ({ type: 'function', function: { name: `t${i}` } }))
  assert.equal(validateTools(many, resolveLimits({ maxTools: 2 })).detail.problem, 'too_many')
  const longDesc = [{ type: 'function', function: { name: 't', description: 'x'.repeat(3000) } }]
  assert.equal(validateTools(longDesc).detail.problem, 'description')
})

test('validateToolChoice handles strings, named functions and bad shapes', () => {
  const ts = tools(WEATHER_TOOL)
  assert.equal(validateToolChoice('auto', ts).ok, true)
  assert.equal(validateToolChoice('none', []).ok, true)
  assert.equal(validateToolChoice('required', []).reason, REASONS.INVALID_TOOL_CHOICE)
  assert.equal(validateToolChoice('sometimes', ts).reason, REASONS.INVALID_TOOL_CHOICE)
  assert.equal(validateToolChoice({ type: 'function', function: { name: 'get_weather' } }, ts).ok, true)
  assert.equal(validateToolChoice({ type: 'function', function: { name: 'nope' } }, ts).reason, REASONS.INVALID_TOOL_CHOICE)
  assert.equal(validateToolChoice(42, ts).reason, REASONS.INVALID_TOOL_CHOICE)
})

test('validateSampling range checks', () => {
  assert.equal(validateSampling({ temperature: 0.7, top_p: 1, n: 2 }).ok, true)
  assert.equal(validateSampling({ temperature: 3 }).detail.field, 'temperature')
  assert.equal(validateSampling({ n: 1.5 }).detail.field, 'n')
  assert.equal(validateSampling({ n: 9 }).detail.field, 'n')
  assert.equal(validateSampling({ presence_penalty: NaN }).detail.field, 'presence_penalty')
  assert.equal(validateSampling({ stop: ['a', 'b', 'c', 'd', 'e'] }).detail.field, 'stop')
  assert.equal(validateSampling({ stop: '\n' }).ok, true)
  assert.equal(validateSampling({ response_format: { type: 'json_object' } }).ok, true)
  assert.equal(validateSampling({ response_format: { type: 'xml' } }).detail.field, 'response_format')
})

test('secret-shaped content anywhere is rejected and never echoed', () => {
  for (const value of Object.values(FAKE)) {
    const r = checkChatRequest({ messages: [{ role: 'user', content: `here: ${value}` }] })
    assert.equal(r.reason, REASONS.SECRET_IN_PROMPT)
    assert.ok(!JSON.stringify(r).includes(value))
  }
})

test('secrets in tool definitions are rejected', () => {
  const t = [{ type: 'function', function: { name: 'x', description: `uses ${FAKE.github}` } }]
  const r = checkChatRequest({ messages: [{ role: 'user', content: 'hi' }], tools: t })
  assert.equal(r.reason, REASONS.SECRET_IN_PROMPT)
  assert.deepEqual(r.detail.kinds, ['github_token'])
})

test('checkSecrets detail lists kinds, paths and count only', () => {
  const r = checkSecrets([{ role: 'user', content: `${FAKE.openai} ${FAKE.netlify}` }], '$.m')
  assert.deepEqual(Object.keys(r.detail).sort(), ['count', 'kinds', 'paths'])
  assert.deepEqual(r.detail.paths, ['$.m[0].content'])
})

test('checkChatRequest rejects non-object requests', () => {
  for (const v of [null, 1, 'x', []]) assert.equal(checkChatRequest(v).reason, REASONS.MALFORMED_INPUT)
})

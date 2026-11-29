import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseTool, mockToolCall, normalizeTools, rankTools, toolCallId, toolResultMessage, validateToolCall } from '../src/tools.mjs'
import { ALL_TOOLS, CALENDAR_TOOL, TASKS_TOOL, tools, WEATHER_TOOL } from '../fixtures/tools.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

const user = (content) => [{ role: 'user', content }]

test('normalizeTools fills defaults', () => {
  const n = normalizeTools([{ type: 'function', function: { name: 'x' } }])
  assert.deepEqual(n[0].function, { name: 'x', description: '', parameters: { type: 'object', properties: {} }, strict: false })
  assert.deepEqual(normalizeTools(null), [])
})

test('rankTools scores name parts above description words', () => {
  const r = rankTools(tools(...ALL_TOOLS), user('list meetings for tomorrow'))
  assert.equal(r[0].name, 'list_meetings')
  assert.ok(r[0].score > r[1].score)
})

test('rankTools breaks ties by declaration order', () => {
  const r = rankTools(tools(...ALL_TOOLS), user('zzz'))
  assert.deepEqual(r.map((x) => x.name), ['get_weather', 'list_meetings', 'create_task_preview'])
})

test('chooseTool honours none, named, required and auto', () => {
  const ts = tools(...ALL_TOOLS)
  assert.equal(chooseTool({ tools: ts, toolChoice: 'none', messages: user('weather') }), null)
  assert.equal(chooseTool({ tools: [], messages: user('weather') }), null)
  assert.equal(chooseTool({ tools: ts, toolChoice: { type: 'function', function: { name: 'create_task_preview' } }, messages: user('x') }).function.name, 'create_task_preview')
  assert.equal(chooseTool({ tools: ts, toolChoice: 'required', messages: user('zzz') }).function.name, 'get_weather')
  assert.equal(chooseTool({ tools: ts, messages: user('weather today') }).function.name, 'get_weather')
  assert.equal(chooseTool({ tools: ts, messages: user('zzz') }), null)
})

test('auto does not call a tool when the last message is not from the user', () => {
  const msgs = [{ role: 'user', content: 'weather' }, { role: 'assistant', content: 'done' }]
  assert.equal(chooseTool({ tools: tools(WEATHER_TOOL), messages: msgs }), null)
})

test('toolCallId is deterministic and call_-prefixed', () => {
  assert.equal(toolCallId('s', 0), toolCallId('s', 0))
  assert.notEqual(toolCallId('s', 0), toolCallId('s', 1))
  assert.match(toolCallId('s'), /^call_[0-9a-f]{24}$/)
})

test('mockToolCall emits JSON arguments that validate', () => {
  for (const t of [WEATHER_TOOL, CALENDAR_TOOL, TASKS_TOOL]) {
    const call = mockToolCall(normalizeTools([t])[0], { seed: 'm' })
    const v = validateToolCall(call, [t])
    assert.equal(v.ok, true, `${t.function.name}: ${JSON.stringify(v.detail)}`)
  }
})

test('validateToolCall rejects unknown tools, bad JSON, schema errors and secrets', () => {
  const ts = tools(WEATHER_TOOL)
  const mk = (name, args) => ({ id: 'c', type: 'function', function: { name, arguments: args } })
  assert.equal(validateToolCall(mk('nope', '{}'), ts).reason, 'tool_call_mismatch')
  assert.equal(validateToolCall(mk('get_weather', '{bad'), ts).detail.problem, 'arguments_not_json')
  assert.equal(validateToolCall(mk('get_weather', '{"city":"Tartu"}'), ts).reason, 'invalid_tool_schema')
  assert.equal(validateToolCall(mk('get_weather', JSON.stringify({ city: FAKE.github, unit: 'celsius' })), ts).reason, 'secret_in_prompt')
  assert.equal(validateToolCall(null, ts).reason, 'bad_response')
  assert.equal(validateToolCall(mk('get_weather', '{"city":"Tartu","unit":"celsius"}'), ts).args.city, 'Tartu')
})

test('toolResultMessage serialises objects and keeps strings', () => {
  assert.deepEqual(toolResultMessage('c1', { t: 1 }), { role: 'tool', tool_call_id: 'c1', content: '{"t":1}' })
  assert.equal(toolResultMessage('c1', 'plain').content, 'plain')
  assert.equal(toolResultMessage(undefined, undefined).content, 'null')
})

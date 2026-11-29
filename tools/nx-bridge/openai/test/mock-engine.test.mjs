import test from 'node:test'
import assert from 'node:assert/strict'
import { generateText, mockChatCompletion, requestDigest, topicWords } from '../src/mock-engine.mjs'
import { createPrng } from '../src/prng.mjs'
import { estimateTextTokens } from '../src/tokenizer.mjs'
import { validate } from '../src/json-schema.mjs'
import { enPrompt } from '../fixtures/prompts.en.mjs'
import { etPrompt } from '../fixtures/prompts.et.mjs'
import { ALL_TOOLS, CALENDAR_TOOL, tools, WEATHER_TOOL } from '../fixtures/tools.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

const base = (over = {}) => ({ seed: 's', model: 'gpt-4o-mini', messages: enPrompt('en.summary'), ...over })

test('completion has the chat.completion shape', () => {
  const c = mockChatCompletion(base())
  assert.equal(c.object, 'chat.completion')
  assert.match(c.id, /^chatcmpl-mock-[0-9a-f]{24}$/)
  assert.match(c.system_fingerprint, /^fp_mock_[0-9a-f]{10}$/)
  assert.equal(c.created, 0)
  assert.equal(c.choices.length, 1)
  assert.equal(c.choices[0].message.role, 'assistant')
  assert.equal(typeof c.choices[0].message.content, 'string')
  assert.equal(c.usage.total_tokens, c.usage.prompt_tokens + c.usage.completion_tokens)
})

test('same inputs give byte-identical output; seed changes it', () => {
  assert.equal(JSON.stringify(mockChatCompletion(base())), JSON.stringify(mockChatCompletion(base())))
  assert.notEqual(mockChatCompletion(base()).choices[0].message.content, mockChatCompletion(base({ seed: 't' })).choices[0].message.content)
})

test('model and messages are part of the digest', () => {
  const d1 = requestDigest({ seed: 's', model: 'gpt-4o', messages: [{ role: 'user', content: 'a' }] })
  const d2 = requestDigest({ seed: 's', model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'a' }] })
  const d3 = requestDigest({ seed: 's', model: 'gpt-4o', messages: [{ role: 'user', content: 'b' }] })
  assert.notEqual(d1, d2)
  assert.notEqual(d1, d3)
})

test('Estonian conversations get Estonian prose; English get English', () => {
  const et = mockChatCompletion(base({ messages: etPrompt('et.summary') }))
  assert.equal(et.language, 'et')
  assert.match(et.choices[0].message.content, /[õäöüšž]|Selge|Plaan|Päring|Kava|Mustand/)
  const en = mockChatCompletion(base())
  assert.equal(en.language, 'en')
})

test('topicWords picks salient words and never secrets', () => {
  const msgs = [{ role: 'user', content: `please summarise deployment checklist ${FAKE.openai}` }]
  const words = topicWords(msgs)
  assert.ok(words.includes('deployment'))
  assert.ok(!words.join(' ').includes('xxxx'))
  assert.deepEqual(topicWords([]), [])
})

test('maxTokens truncates and reports finish_reason length', () => {
  const c = mockChatCompletion(base({ maxTokens: 5 }))
  assert.equal(c.choices[0].finish_reason, 'length')
  assert.ok(estimateTextTokens(c.choices[0].message.content) <= 5)
})

test('stop sequences cut the text and finish with stop', () => {
  const full = mockChatCompletion(base()).choices[0].message.content
  const marker = full.split(' ')[2]
  const c = mockChatCompletion(base({ stop: [marker] }))
  assert.equal(c.choices[0].finish_reason, 'stop')
  assert.ok(!c.choices[0].message.content.includes(marker) || c.choices[0].message.content.indexOf(marker) < 0)
})

test('n produces independent, deterministic choices', () => {
  const c = mockChatCompletion(base({ n: 3 }))
  assert.equal(c.choices.length, 3)
  assert.deepEqual(c.choices.map((x) => x.index), [0, 1, 2])
  const texts = new Set(c.choices.map((x) => x.message.content))
  assert.ok(texts.size >= 2)
})

test('json_object response format yields parseable JSON', () => {
  const c = mockChatCompletion(base({ responseFormat: { type: 'json_object' }, maxTokens: 400 }))
  const parsed = JSON.parse(c.choices[0].message.content)
  assert.equal(parsed.language, 'en')
  assert.equal(typeof parsed.answer, 'string')
})

test('tool call is emitted when a tool matches the user request', () => {
  const messages = [{ role: 'user', content: 'What is the weather in Tartu today?' }]
  const c = mockChatCompletion(base({ messages, tools: tools(...ALL_TOOLS) }))
  const ch = c.choices[0]
  assert.equal(ch.finish_reason, 'tool_calls')
  assert.equal(ch.message.content, null)
  assert.equal(ch.message.tool_calls[0].function.name, 'get_weather')
  const args = JSON.parse(ch.message.tool_calls[0].function.arguments)
  assert.deepEqual(validate(WEATHER_TOOL.function.parameters, args), [])
})

test('tool_choice none suppresses calls; named choice forces one', () => {
  const messages = [{ role: 'user', content: 'weather please' }]
  assert.equal(mockChatCompletion(base({ messages, tools: tools(WEATHER_TOOL), toolChoice: 'none' })).choices[0].finish_reason, 'stop')
  const forced = mockChatCompletion(base({ messages, tools: tools(WEATHER_TOOL, CALENDAR_TOOL), toolChoice: { type: 'function', function: { name: 'list_meetings' } } }))
  assert.equal(forced.choices[0].message.tool_calls[0].function.name, 'list_meetings')
})

test('auto with no matching tool answers in text; required always calls', () => {
  const messages = [{ role: 'user', content: 'zzz qqq' }]
  assert.equal(mockChatCompletion(base({ messages, tools: tools(WEATHER_TOOL) })).choices[0].finish_reason, 'stop')
  assert.equal(mockChatCompletion(base({ messages, tools: tools(WEATHER_TOOL), toolChoice: 'required' })).choices[0].finish_reason, 'tool_calls')
})

test('after a tool result the mock summarises instead of calling again', () => {
  const call = { id: 'call_x', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tartu","unit":"celsius"}' } }
  const messages = [
    { role: 'user', content: 'weather in Tartu' },
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'call_x', content: '{"temp":-3}' },
  ]
  const c = mockChatCompletion(base({ messages, tools: tools(WEATHER_TOOL) }))
  assert.equal(c.choices[0].finish_reason, 'stop')
  assert.match(c.choices[0].message.content, /tool returned a result/)
})

test('generateText reaches the target token count', () => {
  const t = generateText({ lang: 'en', prng: createPrng('g'), targetTokens: 60, topics: [] })
  assert.ok(estimateTextTokens(t) >= 60)
  const et = generateText({ lang: 'et', prng: createPrng('g'), targetTokens: 10, topics: ['projekt'] })
  assert.match(et, /Teema: projekt\./)
})

test('injected created timestamp is passed through', () => {
  assert.equal(mockChatCompletion(base({ created: 1764374400 })).created, 1764374400)
})

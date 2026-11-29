import test from 'node:test'
import assert from 'node:assert/strict'
import { createConversationStore, createMemorySink } from '../src/conversation-store.mjs'
import { redactMessages, renderTranscript, transcriptStats } from '../src/transcript.mjs'
import { createUsageLedger } from '../src/usage-ledger.mjs'
import { resolveLimits } from '../src/hygiene.mjs'
import { etPrompt } from '../fixtures/prompts.et.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

test('create assigns deterministic ids per seed', () => {
  const a = createConversationStore({ seed: 'x' })
  const b = createConversationStore({ seed: 'x' })
  assert.equal(a.create().value.id, b.create().value.id)
  assert.notEqual(a.create().value.id, createConversationStore({ seed: 'y' }).create().value.id)
})

test('create with system prompt and meta; explicit id; duplicate id rejected', () => {
  const s = createConversationStore()
  const r = s.create({ system: 'Ole lühike.', meta: { project: 'frame9' }, id: 'conv_test' })
  assert.equal(r.ok, true)
  assert.equal(r.value.messages[0].role, 'system')
  assert.equal(s.create({ id: 'conv_test' }).reason, 'invalid_parameter')
  assert.equal(s.create({ id: 'bad id!' }).reason, 'invalid_parameter')
  assert.equal(s.create({ meta: [] }).reason, 'invalid_parameter')
})

test('secrets are never stored: system, meta and appended messages', () => {
  const sink = createMemorySink()
  const s = createConversationStore({ sink })
  assert.equal(s.create({ system: `use ${FAKE.openai}` }).reason, 'secret_in_prompt')
  assert.equal(s.create({ meta: { note: FAKE.github } }).reason, 'secret_in_prompt')
  const id = s.create().value.id
  const r = s.append(id, { role: 'user', content: `key ${FAKE.netlify}` })
  assert.equal(r.reason, 'secret_in_prompt')
  assert.equal(s.get(id).value.messages.length, 0)
  for (const k of sink.keys()) assert.ok(!JSON.stringify(sink.get(k)).includes(FAKE.netlify))
})

test('append validates roles and bumps revision; get returns copies', () => {
  const s = createConversationStore()
  const id = s.create().value.id
  assert.equal(s.append(id, { role: 'root', content: 'x' }).reason, 'unknown_role')
  const r = s.append(id, etPrompt('et.greeting'))
  assert.equal(r.value.revision, 1)
  const got = s.get(id).value
  got.messages.push({ role: 'user', content: 'mutation' })
  assert.equal(s.get(id).value.messages.length, 1)
  assert.equal(s.append(id, []).reason, 'empty_messages')
  assert.equal(s.append('missing', { role: 'user', content: 'x' }).reason, 'conversation_not_found')
})

test('limits: conversations and messages per conversation', () => {
  const s = createConversationStore({ limits: { maxConversations: 1, maxMessagesPerConversation: 1 } })
  const id = s.create().value.id
  assert.equal(s.create().reason, 'conversation_limit')
  assert.equal(s.append(id, { role: 'user', content: 'a' }).ok, true)
  assert.equal(s.append(id, { role: 'user', content: 'b' }).reason, 'conversation_limit')
  assert.equal(s.fork(id).reason, 'conversation_limit')
})

test('message limits from hygiene apply to stored conversations', () => {
  const s = createConversationStore({ messageLimits: resolveLimits({ maxMessageChars: 3 }) })
  const id = s.create().value.id
  assert.equal(s.append(id, { role: 'user', content: 'abcd' }).reason, 'message_too_large')
})

test('fork copies a prefix and records the parent', () => {
  const s = createConversationStore()
  const id = s.create({ system: 'S' }).value.id
  s.append(id, [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }])
  const f = s.fork(id, { upTo: 2 }).value
  assert.equal(f.messages.length, 2)
  assert.equal(f.meta.forkedFrom, id)
  assert.notEqual(f.id, id)
  assert.equal(s.fork('nope').reason, 'conversation_not_found')
})

test('list is sorted; remove deletes', () => {
  const s = createConversationStore({ seed: 'list' })
  const a = s.create().value.id
  const b = s.create().value.id
  assert.deepEqual(s.list().value.map((x) => x.id), [a, b].sort())
  assert.equal(s.remove(a).ok, true)
  assert.equal(s.size(), 1)
  assert.equal(s.remove(a).reason, 'conversation_not_found')
})

test('window fits history into a prompt budget', () => {
  const s = createConversationStore()
  const id = s.create({ system: 'rules' }).value.id
  for (let i = 0; i < 10; i += 1) s.append(id, { role: i % 2 ? 'assistant' : 'user', content: `turn ${i} with some extra words` })
  const w = s.window(id, 40).value
  assert.equal(w.messages[0].role, 'system')
  assert.ok(w.dropped > 0)
  assert.ok(w.tokens <= 40)
  assert.equal(s.window('x', 10).reason, 'conversation_not_found')
})

test('injected clock stamps createdAt/updatedAt', () => {
  let t = 1000
  const s = createConversationStore({ clock: () => t })
  const id = s.create().value.id
  t = 2000
  const r = s.append(id, { role: 'user', content: 'x' })
  assert.equal(r.value.createdAt, 1000)
  assert.equal(r.value.updatedAt, 2000)
})

const convo = [
  { role: 'system', content: 'Rules' },
  { role: 'user', content: 'weather in Tartu' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tartu","apiKey":"abc"}' } }] },
  { role: 'tool', tool_call_id: 'call_1', content: '{"temp":-3}' },
  { role: 'assistant', content: 'It is -3 in Tartu.' },
]

test('text transcript renders roles and tool calls, redacting secret keys', () => {
  const t = renderTranscript(convo, { title: 'Weather' })
  assert.match(t, /^Weather\n\nSystem: Rules\nUser: weather in Tartu\nAssistant:\n {2}-> get_weather\(/)
  assert.ok(t.includes('"apiKey":"[REDACTED]"'))
  assert.ok(t.endsWith('Assistant: It is -3 in Tartu.\n'))
})

test('markdown transcript has numbered headings and tool answers', () => {
  const md = renderTranscript(convo, { format: 'markdown', title: 'W' })
  assert.match(md, /^# W\n/)
  assert.match(md, /### 4\. Tool \(answers `call_1`\)/)
  assert.match(md, /- tool call: `get_weather\(/)
})

test('jsonl transcript is one redacted JSON object per line', () => {
  const lines = renderTranscript([...convo, { role: 'user', content: `oops ${FAKE.bearer}` }], { format: 'jsonl' }).trim().split('\n')
  assert.equal(lines.length, 6)
  for (const l of lines) JSON.parse(l)
  assert.ok(!lines.join('\n').includes(FAKE.bearer))
})

test('maxChars truncates long content with a marker', () => {
  const t = renderTranscript([{ role: 'user', content: 'x'.repeat(50) }], { maxChars: 10 })
  assert.match(t, /x{10}… \[\+40 chars\]/)
})

test('transcript helpers tolerate bad input', () => {
  assert.equal(renderTranscript(null), '')
  assert.deepEqual(redactMessages('x'), [])
  assert.deepEqual(transcriptStats(convo), { total: 5, system: 1, developer: 0, user: 1, assistant: 2, tool: 1, toolCalls: 1 })
})

test('ledger records usage, totals by bucket, and verifies its chain', () => {
  const l = createUsageLedger()
  l.record({ requestId: 'a', model: 'gpt-4o-mini', source: 'mock', reason: 'mock', usage: { prompt_tokens: 1000, completion_tokens: 1000 } })
  l.record({ requestId: 'b', model: 'gpt-4o', source: 'transport', reason: 'ok', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  const t = l.totals()
  assert.equal(t.calls, 2)
  assert.equal(t.totalTokens, 2015)
  assert.equal(t.byModel['gpt-4o-mini'].calls, 1)
  assert.equal(t.bySource.transport.totalTokens, 15)
  assert.equal(t.byReason.mock.calls, 1)
  assert.ok(t.costUnits > 8)
  assert.deepEqual(l.verify(), { ok: true, breakAt: 0, length: 2 })
})

test('ledger detects tampering in an injected sink', () => {
  const sink = []
  const l = createUsageLedger({ sink })
  l.record({ model: 'gpt-4o', usage: { prompt_tokens: 1 } })
  l.record({ model: 'gpt-4o', usage: { prompt_tokens: 2 } })
  sink[0] = { ...sink[0], promptTokens: 999 }
  assert.deepEqual(l.verify(), { ok: false, breakAt: 1 })
})

test('ledger clamps bad numbers and computes remaining against a cap', () => {
  const l = createUsageLedger()
  const e = l.record({ usage: { prompt_tokens: -5, completion_tokens: 'x' } })
  assert.equal(e.totalTokens, 0)
  l.record({ usage: { prompt_tokens: 30, completion_tokens: 10 } })
  assert.equal(l.remaining(100), 60)
  assert.equal(l.remaining(10), 0)
  assert.equal(l.length(), 2)
  assert.ok(Object.isFrozen(l.entries()[0]))
})

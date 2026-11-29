import test from 'node:test'
import assert from 'node:assert/strict'
import { createOpenaiAdapter, DENIED_METHODS } from '../src/adapter.mjs'
import { verifyWebhook } from '../_common/webhook-receipt.mjs'
import { enPrompt } from '../fixtures/prompts.en.mjs'
import { etPrompt } from '../fixtures/prompts.et.mjs'
import { ALL_TOOLS, tools, WEATHER_TOOL } from '../fixtures/tools.fixtures.mjs'
import { chatBody, embeddingsBody, ok200, scriptedTransport, status } from '../fixtures/transport.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

const make = (over = {}) => createOpenaiAdapter({ env: {}, seed: 'adapter', sleep: async () => {}, ...over })
const ENVELOPE_KEYS = ['action', 'digest', 'operational', 'output', 'reason', 'receipt', 'repro', 'status']

test('adapter surface: apiVersion, operational false, token state public only', () => {
  const a = make()
  assert.equal(a.apiVersion, 'nx-integration/v1')
  assert.equal(a.operational, false)
  assert.deepEqual(a.token, { present: false, name: null, fingerprint: null })
  assert.ok(Object.isFrozen(a))
  for (const m of DENIED_METHODS) assert.equal(typeof a[m], 'function', m)
})

test('missing key -> mock completion, not a throw', async () => {
  const r = await make().complete({ messages: enPrompt('en.summary') })
  assert.deepEqual(Object.keys(r).sort(), ENVELOPE_KEYS)
  assert.equal(r.status, 'ok')
  assert.equal(r.reason, 'mock')
  assert.equal(r.output.source, 'mock')
  assert.equal(r.operational, false)
  assert.ok(Object.isFrozen(r))
  assert.equal(typeof r.output.text, 'string')
})

test('key present still defaults to the mock and never exposes the key', async () => {
  const a = make({ env: { OPENAI_API_KEY: FAKE.openai } })
  assert.equal(a.token.present, true)
  const r = await a.complete({ messages: enPrompt('en.plan') })
  assert.equal(r.output.source, 'mock')
  const all = JSON.stringify({ r, audit: a.audit.list(), ledger: a.ledger.entries(), token: a.token })
  assert.ok(!all.includes(FAKE.openai))
})

test('mode live is denied with denied_side_effect and a nx.deny receipt', async () => {
  const transport = scriptedTransport([ok200(chatBody())])
  const a = make({ env: { OPENAI_API_KEY: FAKE.openai }, transport })
  const r = await a.complete({ mode: 'live', messages: enPrompt('en.plan') })
  assert.equal(r.status, 'fail_closed')
  assert.equal(r.reason, 'denied_side_effect')
  assert.equal(r.action, 'deny')
  assert.equal(r.receipt.type, 'nx.deny')
  assert.equal(transport.calls.length, 0)
})

test('every named side-effect method denies, even with key and transport', async () => {
  const transport = scriptedTransport([ok200(chatBody())])
  const a = make({ env: { OPENAI_API_KEY: FAKE.openai }, transport })
  for (const m of DENIED_METHODS) {
    const r = await a[m]({ requestId: 'r', humanApproved: true })
    assert.equal(r.reason, 'denied_side_effect', m)
    assert.equal(r.operational, false)
  }
  assert.equal(transport.calls.length, 0)
  assert.equal(a.audit.list().filter((e) => e.kind === 'deny').length, DENIED_METHODS.length)
})

test('hygiene failures fail closed with specific reasons', async () => {
  const a = make()
  const cases = [
    [{ messages: [] }, 'empty_messages'],
    [{ messages: [{ role: 'wizard', content: 'x' }] }, 'unknown_role'],
    [{ messages: [{ role: 'user', content: `k ${FAKE.github}` }] }, 'secret_in_prompt'],
    [{ messages: enPrompt('en.plan'), tools: {} }, 'invalid_tools'],
    [{ messages: enPrompt('en.plan'), budget: { maxPromptTokens: 3 } }, 'over_budget'],
    [{ messages: enPrompt('en.plan'), temperature: 9 }, 'invalid_parameter'],
    [{ messages: enPrompt('en.plan'), mode: 'transport' }, 'transport_forbidden'],
    ['not an object', 'malformed_input'],
  ]
  for (const [req, reason] of cases) {
    const r = await a.complete(req)
    assert.equal(r.status, 'fail_closed', reason)
    assert.equal(r.reason, reason)
    assert.equal(r.output, null)
  }
})

test('secret rejection does not echo the secret in envelope, receipt or audit', async () => {
  const a = make()
  const r = await a.complete({ messages: [{ role: 'user', content: `token ${FAKE.openaiProject}` }] })
  const blob = JSON.stringify({ r, audit: a.audit.list() })
  assert.ok(!blob.includes(FAKE.openaiProject))
})

test('strictModels rejects unknown models; default falls back', async () => {
  assert.equal((await make({ strictModels: true }).complete({ model: 'gpt-x', messages: enPrompt('en.plan') })).reason, 'unknown_model')
  const r = await make().complete({ model: 'gpt-x', messages: enPrompt('en.plan') })
  assert.equal(r.output.model, 'gpt-4o-mini')
  assert.equal(r.output.modelFallback, true)
})

test('Estonian prompt yields Estonian mock output', async () => {
  const r = await make().complete({ messages: etPrompt('et.followup') })
  assert.equal(r.output.language, 'et')
})

test('tool call mock through the adapter', async () => {
  const r = await make().complete({ messages: [{ role: 'user', content: 'weather in Tartu' }], tools: tools(...ALL_TOOLS) })
  assert.equal(r.output.finishReason, 'tool_calls')
  assert.equal(r.output.toolCalls[0].function.name, 'get_weather')
  assert.equal(r.output.text, null)
})

test('transport mode uses the injected transport with a redacted descriptor', async () => {
  const transport = scriptedTransport([ok200(chatBody({ content: 'From transport.' }))])
  const a = make({ env: { OPENAI_API_KEY: FAKE.openai }, transport })
  const r = await a.complete({ mode: 'transport', model: 'gpt-4o', messages: enPrompt('en.plan'), requestId: 'req_t1' })
  assert.equal(r.status, 'ok')
  assert.equal(r.reason, 'ok')
  assert.equal(r.output.source, 'transport')
  assert.equal(r.output.text, 'From transport.')
  const call = transport.calls[0]
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions')
  assert.equal(call.headers.authorization, 'Bearer [REDACTED]')
  assert.ok(!JSON.stringify(call).includes(FAKE.openai))
  assert.equal(call.body.model, 'gpt-4o')
})

test('transport 403 fails closed after one attempt and is audited', async () => {
  const transport = scriptedTransport([status(403), ok200(chatBody())])
  const a = make({ transport })
  const r = await a.complete({ mode: 'transport', messages: enPrompt('en.plan') })
  assert.equal(r.reason, 'http_403')
  assert.equal(transport.calls.length, 1)
  const err = a.audit.list().find((e) => e.kind === 'error')
  assert.equal(err.payloadRedacted.status, 403)
  assert.equal(err.payloadRedacted.attempts, 1)
})

test('transport bad body -> bad_response; unknown tool in reply -> tool_call_mismatch', async () => {
  const a = make({ transport: scriptedTransport([ok200({ nope: true })]) })
  assert.equal((await a.complete({ mode: 'transport', messages: enPrompt('en.plan') })).reason, 'bad_response')
  const call = { id: 'c1', type: 'function', function: { name: 'drop_database', arguments: '{}' } }
  const b = make({ transport: scriptedTransport([ok200(chatBody({ toolCalls: [call] }))]) })
  const r = await b.complete({ mode: 'transport', messages: [{ role: 'user', content: 'weather' }], tools: tools(WEATHER_TOOL) })
  assert.equal(r.reason, 'tool_call_mismatch')
})

test('transport reply with schema-invalid tool args is rejected', async () => {
  const call = { id: 'c1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"T"}' } }
  const a = make({ transport: scriptedTransport([ok200(chatBody({ toolCalls: [call] }))]) })
  const r = await a.complete({ mode: 'transport', messages: [{ role: 'user', content: 'weather' }], tools: tools(WEATHER_TOOL) })
  assert.equal(r.reason, 'invalid_tool_schema')
})

test('stream returns chunks that assemble to the same text, plus SSE', async () => {
  const a = make()
  const s = await a.chat.stream({ messages: enPrompt('en.summary') })
  assert.equal(s.status, 'ok')
  assert.ok(s.output.chunkCount > 3)
  assert.ok(s.output.sse.includes('data: [DONE]'))
  let text = ''
  for await (const c of a.chat.iterate(s)) for (const ch of c.choices ?? []) text += ch.delta?.content ?? ''
  assert.equal(text, s.output.text)
})

test('stream and complete agree for the same seed and messages', async () => {
  const req = { messages: etPrompt('et.plan'), seed: 'agree' }
  const c = await make().complete(req)
  const s = await make().chat.stream(req)
  assert.equal(s.output.text, c.output.text)
  assert.equal(s.output.completionDigest, c.output.completionDigest)
})

test('iterate on a failed envelope yields nothing', async () => {
  const a = make()
  const bad = await a.chat.stream({ messages: [] })
  assert.deepEqual([...a.chat.iterate(bad)], [])
})

test('stream via transport assembles SSE text', async () => {
  const src = await make().chat.stream({ messages: enPrompt('en.plan') })
  const a = make({ transport: scriptedTransport([ok200(src.output.sse)]) })
  const s = await a.chat.stream({ mode: 'transport', messages: enPrompt('en.plan') })
  assert.equal(s.output.source, 'transport')
  assert.equal(s.output.text, src.output.text)
  const broken = make({ transport: scriptedTransport([ok200('data: {"x":1}\n')]) })
  assert.equal((await broken.chat.stream({ mode: 'transport', messages: enPrompt('en.plan') })).reason, 'bad_response')
})

test('embeddings: mock default, dimension checks, secrets rejected', async () => {
  const a = make()
  const r = await a.embeddings.create({ input: ['tere', 'hello'], dimensions: 32 })
  assert.equal(r.status, 'ok')
  assert.equal(r.reason, 'mock')
  assert.equal(r.output.dimensions, 32)
  assert.equal(r.output.data.length, 2)
  assert.equal((await a.embeddings.create({ input: [] })).reason, 'malformed_input')
  assert.equal((await a.embeddings.create({ input: [''] })).reason, 'malformed_input')
  assert.equal((await a.embeddings.create({ input: 'x', dimensions: 99999 })).reason, 'invalid_parameter')
  assert.equal((await a.embeddings.create({ input: FAKE.slack })).reason, 'secret_in_prompt')
  assert.equal((await a.embeddings.create({ input: 'x', mode: 'live' })).reason, 'denied_side_effect')
  assert.equal((await make({ strictModels: true }).embeddings.create({ input: 'x', model: 'gpt-4o' })).reason, 'unknown_model')
})

test('embeddings via transport validate count', async () => {
  const a = make({ transport: scriptedTransport([ok200(embeddingsBody(2))]) })
  const r = await a.embeddings.create({ mode: 'transport', input: ['a', 'b'], dimensions: 8 })
  assert.equal(r.output.source, 'transport')
  const b = make({ transport: scriptedTransport([ok200(embeddingsBody(1))]) })
  assert.equal((await b.embeddings.create({ mode: 'transport', input: ['a', 'b'] })).reason, 'bad_response')
})

test('models list (catalog and transport) and get', async () => {
  const a = make()
  const l = await a.models.list()
  assert.equal(l.output.source, 'catalog')
  assert.ok(l.output.data.length >= 6)
  assert.equal((await a.models.list({ kind: 'embedding' })).output.data.length, 2)
  assert.equal(a.models.get('gpt-4o').output.model.contextWindow, 128000)
  assert.equal(a.models.get('nope').reason, 'unknown_model')
  const t = make({ transport: scriptedTransport([ok200({ object: 'list', data: [{ id: 'gpt-4o' }] })]) })
  assert.equal((await t.models.list({ mode: 'transport' })).output.source, 'transport')
  assert.equal((await a.models.list({ mode: 'live' })).reason, 'denied_side_effect')
})

test('tokens.estimate reports budget status without calling anything', () => {
  const a = make()
  const r = a.tokens.estimate({ messages: enPrompt('en.plan'), budget: { maxPromptTokens: 2 } })
  assert.equal(r.status, 'ok')
  assert.equal(r.output.withinBudget, false)
  assert.equal(r.output.budgetReason, 'over_budget')
  assert.equal(a.tokens.estimate(null).reason, 'malformed_input')
})

test('previewRequest shows the live descriptor but reports live dispatch denied', () => {
  const a = make({ env: { OPENAI_API_KEY: FAKE.openai } })
  const p = a.previewRequest('chat', { model: 'gpt-4o', messages: enPrompt('en.plan') })
  assert.equal(p.action, 'preview_meta')
  assert.equal(p.output.descriptor.headers.authorization, 'Bearer [REDACTED]')
  assert.deepEqual(p.output.liveDispatch, { allowed: false, reason: 'denied_side_effect' })
  assert.equal(a.previewRequest('files', {}).reason, 'invalid_parameter')
  assert.equal(a.previewRequest('chat', { messages: [{ role: 'user', content: FAKE.aws }] }).reason, 'secret_in_prompt')
  assert.equal(a.previewRequest('embeddings', { model: 'text-embedding-3-small', input: 'x' }).output.descriptor.path, '/embeddings')
  assert.equal(a.previewRequest('models', {}).output.descriptor.method, 'GET')
})

test('conversations: create, complete, transcript, fork, list, remove', async () => {
  const a = make()
  const conv = a.conversations.create({ system: 'Vasta lühidalt.' })
  assert.equal(conv.status, 'ok')
  const id = conv.output.id
  const r1 = await a.conversations.complete(id, { user: 'Palun tee projekti kokkuvõte.' })
  assert.equal(r1.status, 'ok')
  assert.equal(r1.output.conversationId, id)
  assert.equal(r1.output.revision, 1)
  const r2 = await a.conversations.complete(id, { user: 'Ja järgmised sammud?' })
  assert.equal(r2.output.revision, 2)
  const stored = a.conversations.get(id).output.messages
  assert.deepEqual(stored.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant'])
  const md = a.conversations.transcript(id, { format: 'markdown' })
  assert.match(md.output.text, /### 2\. User/)
  assert.equal(a.conversations.transcript(id, { format: 'pdf' }).reason, 'invalid_parameter')
  const f = a.conversations.fork(id, { upTo: 3 })
  assert.equal(f.output.messages.length, 3)
  assert.equal(a.conversations.list().output.length, 2)
  assert.equal(a.conversations.remove(f.output.id).status, 'ok')
})

test('conversations: secrets rejected before storage; missing conversation rejected', async () => {
  const a = make()
  const id = a.conversations.create().output.id
  const r = await a.conversations.complete(id, { user: `my key ${FAKE.openai}` })
  assert.equal(r.reason, 'secret_in_prompt')
  assert.equal(a.conversations.get(id).output.messages.length, 0)
  assert.equal((await a.conversations.complete('nope', { user: 'x' })).reason, 'conversation_not_found')
  assert.equal((await a.conversations.complete(id, {})).reason, 'empty_messages')
  assert.equal(a.conversations.append(id, { role: 'user', content: FAKE.jwt }).status, 'fail_closed')
  assert.equal(a.conversations.get('nope').status, 'reject')
})

test('conversations: maxPromptTokens trims history before completion', async () => {
  const a = make()
  const id = a.conversations.create({ system: 'S' }).output.id
  for (let i = 0; i < 6; i += 1) await a.conversations.complete(id, { user: `question number ${i} about the release plan` })
  const r = await a.conversations.complete(id, { user: 'final', maxPromptTokens: 60 })
  assert.equal(r.status, 'ok')
  assert.ok(r.output.usage.prompt_tokens <= 60)
})

test('ledger and audit chains stay valid across mixed calls', async () => {
  const a = make()
  await a.complete({ messages: enPrompt('en.plan') })
  await a.complete({ mode: 'live', messages: enPrompt('en.plan') })
  await a.embeddings.create({ input: 'x', dimensions: 8 })
  await a.chat.stream({ messages: etPrompt('et.plan') })
  assert.equal(a.audit.verifyChain().ok, true)
  assert.equal(a.ledger.verify().ok, true)
  const t = a.ledger.totals()
  assert.equal(t.calls, 3)
  assert.equal(t.byKind['embeddings'].calls, 1)
  assert.ok(a.ledger.remaining(1e9) > 0)
})

test('receipts are signed when receiptSecret is injected and verify with the kernel', async () => {
  const secret = 'test-only-receipt-key'
  const now = Date.parse('2026-11-29T04:30:00Z')
  const a = make({ receiptSecret: secret, clock: () => now })
  const r = await a.complete({ messages: enPrompt('en.plan') })
  assert.equal(r.receipt.type, 'openai.completion')
  assert.equal(r.receipt.source, 'openai')
  assert.match(r.receipt.signature.hex, /^[0-9a-f]{64}$/)
  const v = verifyWebhook(JSON.stringify(r.receipt), {}, { secret, now, seenNonces: new Set() })
  assert.equal(v.status, 'ok')
})

test('injected clock sets created on mock completions', async () => {
  const ms = Date.parse('2026-11-29T02:30:00.000Z')
  const r = await make({ clock: () => ms }).complete({ messages: enPrompt('en.plan') })
  assert.equal(r.output.created, Math.floor(ms / 1000))
  assert.equal(r.receipt.ts, '2026-11-29T02:30:00.000Z')
  assert.equal((await make().complete({ messages: enPrompt('en.plan') })).output.created, 0)
})

test('requestId is honoured or derived deterministically', async () => {
  const a = make()
  const r1 = await a.complete({ messages: enPrompt('en.plan'), requestId: 'mine' })
  assert.equal(r1.receipt.requestId, 'mine')
  const b1 = await make().complete({ messages: enPrompt('en.plan') })
  const b2 = await make().complete({ messages: enPrompt('en.plan') })
  assert.equal(b1.receipt.requestId, b2.receipt.requestId)
  assert.match(b1.receipt.requestId, /^req_[0-9a-f]{20}$/)
})

test('createOpenaiAdapter tolerates junk options', async () => {
  const a = createOpenaiAdapter('junk')
  assert.equal(a.operational, false)
  const r = await createOpenaiAdapter({ env: {}, transport: { notRequest: true }, limits: 'x' }).complete({ mode: 'transport', messages: enPrompt('en.plan') })
  assert.equal(r.reason, 'transport_forbidden')
})

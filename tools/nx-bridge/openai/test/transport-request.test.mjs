import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildChatRequest,
  buildEmbeddingsRequest,
  buildModelsRequest,
  chatBody,
  descriptorIsRedacted,
  OPENAI_BASE_URL,
  planDispatch,
} from '../src/request-builder.mjs'
import { backoffDelay, callTransport, parseRetryAfter } from '../src/transport.mjs'
import { parseChatCompletion, parseEmbeddings, parseErrorBody, parseModelList, parseUsage } from '../src/response-parser.mjs'
import { resolveOpenaiToken } from '../src/token-resolver.mjs'
import { chatBody as fixtureChat, embeddingsBody, hangingTransport, ok200, scriptedTransport, status } from '../fixtures/transport.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

const noSleep = async () => {}

test('chat descriptor targets the public endpoint with a redacted auth header', () => {
  const d = buildChatRequest({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }], requestId: 'r1' }, { tokenPresent: true })
  assert.equal(d.method, 'POST')
  assert.equal(d.url, `${OPENAI_BASE_URL}/chat/completions`)
  assert.equal(d.headers.authorization, 'Bearer [REDACTED]')
  assert.equal(d.headers['x-request-id'], 'r1')
  assert.ok(Object.isFrozen(d))
  assert.equal(descriptorIsRedacted(d), true)
})

test('absent token is marked [ABSENT], never empty Bearer', () => {
  const d = buildChatRequest({ model: 'gpt-4o', messages: [] })
  assert.equal(d.headers.authorization, '[ABSENT]')
})

test('chatBody maps budget, seed and stream options to API fields', () => {
  const b = chatBody({ model: 'gpt-4o', messages: [], budget: { maxTokens: 50 }, seed: 'abc', stream: true, mode: 'mock', requestId: 'x' })
  assert.equal(b.max_completion_tokens, 50)
  assert.equal(Number.isInteger(b.seed), true)
  assert.deepEqual(b.stream_options, { include_usage: true })
  assert.equal(b.mode, undefined)
  assert.equal(b.requestId, undefined)
  assert.equal(chatBody({ seed: 7 }).seed, 7)
})

test('embeddings and models descriptors', () => {
  const e = buildEmbeddingsRequest({ model: 'text-embedding-3-small', input: ['a'], dimensions: 8 })
  assert.equal(e.path, '/embeddings')
  assert.deepEqual(e.body, { model: 'text-embedding-3-small', input: ['a'], dimensions: 8 })
  assert.equal(buildModelsRequest().path, '/models')
  assert.equal(buildModelsRequest({ id: 'gpt-4o' }).path, '/models/gpt-4o')
  assert.equal(buildModelsRequest({ id: 'a/b' }).path, '/models/a%2Fb')
  assert.equal(buildModelsRequest().body, null)
})

test('planDispatch: live denied, transport needs injection, mock default', () => {
  assert.deepEqual(planDispatch({ mode: 'live', transport: { request() {} } }), { allowed: false, route: 'none', reason: 'denied_side_effect' })
  assert.equal(planDispatch({ mode: 'transport' }).reason, 'transport_forbidden')
  assert.equal(planDispatch({ mode: 'transport', transport: { request() {} } }).route, 'transport')
  assert.equal(planDispatch({}).route, 'mock')
  assert.equal(planDispatch({ mode: 'turbo' }).reason, 'invalid_parameter')
})

test('descriptorIsRedacted rejects raw credentials', () => {
  assert.equal(descriptorIsRedacted({ headers: { authorization: `Bearer ${FAKE.openai}` } }), false)
  assert.equal(descriptorIsRedacted(null), false)
})

test('callTransport: no transport -> transport_forbidden', async () => {
  const r = await callTransport(null, buildModelsRequest())
  assert.equal(r.reason, 'transport_forbidden')
  assert.equal(r.attempts, 0)
})

test('callTransport refuses unredacted descriptors before calling', async () => {
  const t = scriptedTransport([ok200({})])
  const r = await callTransport(t, { headers: { authorization: 'Bearer raw' } })
  assert.equal(r.reason, 'malformed_input')
  assert.equal(t.calls.length, 0)
})

test('callTransport: 200 ok in one attempt; descriptor copy passed', async () => {
  const t = scriptedTransport([ok200(fixtureChat())])
  const r = await callTransport(t, buildModelsRequest(), { sleep: noSleep })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 1)
  assert.equal(t.calls[0].path, '/models')
})

test('callTransport: 403 is one attempt, no retry', async () => {
  const t = scriptedTransport([status(403), ok200({})])
  const r = await callTransport(t, buildModelsRequest(), { sleep: noSleep })
  assert.equal(r.reason, 'http_403')
  assert.equal(r.attempts, 1)
  assert.equal(t.calls.length, 1)
})

test('callTransport: 429 retries with Retry-After then succeeds', async () => {
  const slept = []
  const t = scriptedTransport([status(429, { 'Retry-After': '1' }), ok200({})])
  const r = await callTransport(t, buildModelsRequest(), { sleep: async (ms) => slept.push(ms) })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 2)
  assert.deepEqual(slept, [1000])
})

test('callTransport: 5xx uses exponential backoff and gives up after maxRetries', async () => {
  const slept = []
  const t = scriptedTransport([status(503)])
  const r = await callTransport(t, buildModelsRequest(), { sleep: async (ms) => slept.push(ms), retry: { maxRetries: 3 } })
  assert.equal(r.reason, 'http_5xx')
  assert.equal(r.attempts, 4)
  assert.deepEqual(slept, [250, 500, 1000])
})

test('callTransport: Retry-After above maxDelay stops retrying', async () => {
  const t = scriptedTransport([status(429, { 'retry-after': '60' })])
  const r = await callTransport(t, buildModelsRequest(), { sleep: noSleep })
  assert.equal(r.reason, 'http_429')
  assert.equal(r.attempts, 1)
  assert.equal(r.retryAfterMs, 60000)
})

test('callTransport: 401/404 are not retried', async () => {
  for (const code of [401, 404]) {
    const t = scriptedTransport([status(code)])
    const r = await callTransport(t, buildModelsRequest(), { sleep: noSleep })
    assert.equal(r.reason, `http_${code}`)
    assert.equal(r.attempts, 1)
  }
})

test('callTransport: thrown errors and non-object answers become transport_error', async () => {
  assert.equal((await callTransport(scriptedTransport([new Error('boom')]), buildModelsRequest())).reason, 'transport_error')
  assert.equal((await callTransport(scriptedTransport(['nope']), buildModelsRequest())).reason, 'transport_error')
  assert.equal((await callTransport(scriptedTransport([{ status: 'x' }]), buildModelsRequest())).reason, 'transport_error')
})

test('callTransport: hanging transport times out', async () => {
  const t = hangingTransport()
  const d = { ...buildModelsRequest(), timeoutMs: 20 }
  const r = await callTransport(t, d)
  assert.equal(r.reason, 'timeout')
  assert.equal(t.calls, 1)
})

test('backoffDelay and parseRetryAfter', () => {
  assert.deepEqual([0, 1, 2, 3, 10].map((a) => backoffDelay(a)), [250, 500, 1000, 2000, 4000])
  assert.equal(parseRetryAfter('2'), 2000)
  assert.equal(parseRetryAfter('0.5'), 500)
  assert.equal(parseRetryAfter(''), null)
  assert.equal(parseRetryAfter('soon'), null)
  assert.equal(parseRetryAfter('Sun, 29 Nov 2026 04:00:10 GMT', Date.parse('Sun, 29 Nov 2026 04:00:00 GMT')), 10000)
})

test('parseChatCompletion accepts valid bodies and JSON strings', () => {
  const r = parseChatCompletion(fixtureChat())
  assert.equal(r.ok, true)
  assert.equal(r.value.choices[0].message.content, 'Fixture reply.')
  assert.equal(parseChatCompletion(JSON.stringify(fixtureChat())).ok, true)
})

test('parseChatCompletion rejects malformed bodies with a problem tag', () => {
  const cases = [
    [null, 'not_object'],
    ['{bad', 'not_object'],
    [{ ...fixtureChat(), object: 'x' }, 'object'],
    [{ ...fixtureChat(), id: '' }, 'id'],
    [{ ...fixtureChat(), choices: [] }, 'choices'],
    [{ ...fixtureChat(), choices: [{ index: 0, message: { role: 'user', content: 'x' } }] }, 'choice.message'],
    [{ ...fixtureChat(), choices: [{ index: 0, message: { role: 'assistant' } }] }, 'choice.message.content'],
    [{ ...fixtureChat(), choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'weird' }] }, 'choice.finish_reason'],
    [{ ...fixtureChat(), usage: { prompt_tokens: -1 } }, 'usage'],
  ]
  for (const [body, problem] of cases) {
    const r = parseChatCompletion(body)
    assert.equal(r.ok, false)
    assert.equal(r.detail.problem, problem)
  }
})

test('parseChatCompletion redacts secrets that a transport might echo', () => {
  const r = parseChatCompletion(fixtureChat({ content: `echo ${FAKE.openai}` }))
  assert.equal(r.ok, true)
  assert.ok(!JSON.stringify(r.value).includes(FAKE.openai))
})

test('parseUsage computes total when missing and rejects negatives', () => {
  assert.deepEqual(parseUsage({ prompt_tokens: 2, completion_tokens: 3 }), { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 })
  assert.equal(parseUsage({ prompt_tokens: -2 }), null)
  assert.equal(parseUsage(null), null)
})

test('parseEmbeddings validates shape, values, dimensions and count', () => {
  assert.equal(parseEmbeddings(embeddingsBody(2)).value.dimensions, 8)
  assert.equal(parseEmbeddings(embeddingsBody(2), { expectedCount: 3 }).detail.problem, 'count')
  const mismatch = embeddingsBody(2)
  mismatch.data[1].embedding = [1, 2]
  assert.equal(parseEmbeddings(mismatch).detail.problem, 'dimensions_mismatch')
  const nan = embeddingsBody(1)
  nan.data[0].embedding[0] = Number.NaN
  assert.equal(parseEmbeddings(nan).detail.problem, 'item.values')
  assert.equal(parseEmbeddings({}).detail.problem, 'shape')
})

test('parseModelList sorts ids and rejects bad items', () => {
  const r = parseModelList({ object: 'list', data: [{ id: 'b' }, { id: 'a', owned_by: 'x' }] })
  assert.deepEqual(r.value.data.map((m) => m.id), ['a', 'b'])
  assert.equal(parseModelList({ object: 'list', data: [{}] }).ok, false)
})

test('parseErrorBody extracts type/code/param but never the message', () => {
  const e = parseErrorBody({ error: { type: 'invalid_request_error', code: 'bad', param: 'model', message: 'secret text' } })
  assert.deepEqual(e, { type: 'invalid_request_error', code: 'bad', param: 'model' })
  assert.equal(parseErrorBody('nope'), null)
})

test('token resolver reports presence and fingerprint only', () => {
  const absent = resolveOpenaiToken({ env: {} })
  assert.deepEqual(absent.public, { present: false, name: null, fingerprint: null })
  const present = resolveOpenaiToken({ env: { OPENAI_API_KEY: FAKE.openai } })
  assert.equal(present.present, true)
  assert.equal(present.public.name, 'OPENAI_API_KEY')
  assert.match(present.public.fingerprint, /^[0-9a-f]{12}$/)
  assert.ok(!JSON.stringify(present).includes(FAKE.openai))
})

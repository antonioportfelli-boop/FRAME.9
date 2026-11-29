import test from 'node:test'
import assert from 'node:assert/strict'
import { assembleChunks, buildChunks, parseSse, splitForStream, streamChunks, toSse } from '../src/streaming.mjs'
import { cosineSimilarity, embedText, features, l2norm, mockEmbeddings, normalize, rankBySimilarity } from '../src/embeddings.mjs'
import { mockChatCompletion } from '../src/mock-engine.mjs'
import { enPrompt } from '../fixtures/prompts.en.mjs'
import { etPrompt } from '../fixtures/prompts.et.mjs'
import { tools, WEATHER_TOOL } from '../fixtures/tools.fixtures.mjs'

const completion = (over = {}) => mockChatCompletion({ seed: 'st', model: 'gpt-4o', messages: enPrompt('en.plan'), ...over })

test('splitForStream re-joins to the original text', () => {
  const t = 'Siin on lühike vastus. Plaan hõlmab järgmised sammud.'
  assert.equal(splitForStream(t, 2).join(''), t)
  assert.deepEqual(splitForStream('', 3), [])
  assert.ok(splitForStream(t, 1).length > splitForStream(t, 5).length)
})

test('chunks start with a role delta and end with a finish_reason', () => {
  const chunks = buildChunks(completion())
  assert.deepEqual(chunks[0].choices[0].delta, { role: 'assistant', content: '' })
  assert.equal(chunks[chunks.length - 1].choices[0].finish_reason, 'stop')
  assert.ok(chunks.every((c) => c.object === 'chat.completion.chunk'))
  assert.ok(chunks.slice(0, -1).every((c) => c.choices[0].finish_reason === null))
})

test('assembled stream equals the non-stream completion (text)', () => {
  const c = completion()
  const a = assembleChunks(buildChunks(c, { includeUsage: true }))
  assert.equal(a.choices[0].message.content, c.choices[0].message.content)
  assert.deepEqual(a.usage, c.usage)
  assert.equal(a.id, c.id)
})

test('assembled stream equals the non-stream completion (tool calls, n=2)', () => {
  const c = completion({ messages: [{ role: 'user', content: 'weather in Tallinn' }], tools: tools(WEATHER_TOOL), n: 2 })
  const a = assembleChunks(buildChunks(c, { piece: 1 }))
  assert.equal(a.choices.length, 2)
  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(a.choices[i].message.tool_calls, c.choices[i].message.tool_calls)
    assert.equal(a.choices[i].finish_reason, 'tool_calls')
  }
})

test('SSE round trip preserves chunks and ends with [DONE]', () => {
  const chunks = buildChunks(completion({ messages: etPrompt('et.plan') }))
  const sse = toSse(chunks)
  assert.ok(sse.trimEnd().endsWith('data: [DONE]'))
  const parsed = parseSse(sse)
  assert.equal(parsed.done, true)
  assert.equal(parsed.malformed, 0)
  assert.deepEqual(parsed.chunks, chunks)
})

test('parseSse skips malformed lines and reports missing [DONE]', () => {
  const r = parseSse('data: {bad json}\n\nevent: ping\ndata: {"a":1}\n')
  assert.equal(r.malformed, 1)
  assert.equal(r.done, false)
  assert.deepEqual(r.chunks, [{ a: 1 }])
  assert.deepEqual(parseSse(undefined), { chunks: [], malformed: 0, done: false })
})

test('assembleChunks rejects incoherent streams', () => {
  const chunks = buildChunks(completion())
  assert.equal(assembleChunks([]), null)
  assert.equal(assembleChunks([{ object: 'other' }]), null)
  const mixed = [...chunks, { ...chunks[1], id: 'different' }]
  assert.equal(assembleChunks(mixed), null)
})

test('sync and async iterators yield the same chunks', async () => {
  const chunks = buildChunks(completion())
  const syncOut = [...streamChunks(chunks)]
  const asyncOut = []
  for await (const c of streamChunks(chunks)) asyncOut.push(c)
  assert.deepEqual(syncOut, chunks)
  assert.deepEqual(asyncOut, chunks)
})

test('abort signal stops the stream with a stream_aborted marker', async () => {
  const chunks = buildChunks(completion())
  const signal = { aborted: false }
  const out = []
  for await (const c of streamChunks(chunks, { signal })) {
    out.push(c)
    if (out.length === 2) signal.aborted = true
  }
  assert.equal(out.length, 3)
  assert.deepEqual(out[2], { aborted: true, reason: 'stream_aborted' })
})

test('streamChunks tolerates non-array input', () => {
  assert.deepEqual([...streamChunks(null)], [])
})

test('embedText is unit length, deterministic and dimension-configurable', () => {
  const v = embedText('release checklist', { dimensions: 64 })
  assert.equal(v.length, 64)
  assert.ok(Math.abs(l2norm(v) - 1) < 1e-5)
  assert.deepEqual(v, embedText('release checklist', { dimensions: 64 }))
  assert.equal(embedText('x', { dimensions: 2 }).length, 8)
})

test('similar texts are closer than unrelated texts', () => {
  const a = embedText('deployment checklist for the release', { dimensions: 256 })
  const b = embedText('release deployment checklist', { dimensions: 256 })
  const c = embedText('koosoleku kokkuvõte homme', { dimensions: 256 })
  assert.ok(cosineSimilarity(a, b) > cosineSimilarity(a, c))
})

test('salt changes vectors; empty text still yields a unit vector', () => {
  assert.notDeepEqual(embedText('a b', { dimensions: 32, salt: '1' }), embedText('a b', { dimensions: 32, salt: '2' }))
  const e = embedText('!!!', { dimensions: 16 })
  assert.ok(Math.abs(l2norm(e) - 1) < 1e-9)
})

test('features include word and trigram features', () => {
  const f = features('Tere')
  assert.ok(f.includes('w:tere'))
  assert.ok(f.includes('c:^te'))
  assert.ok(f.includes('c:re$'))
})

test('normalize and cosine handle zero and mismatched vectors', () => {
  assert.deepEqual(normalize([0, 0]), [0, 0])
  assert.equal(cosineSimilarity([1, 0], [1]), 0)
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0)
  assert.equal(cosineSimilarity('x', [1]), 0)
})

test('mockEmbeddings returns an OpenAI-shaped list with usage', () => {
  const r = mockEmbeddings({ model: 'text-embedding-3-small', input: ['a', 'b c'], dimensions: 16 })
  assert.equal(r.object, 'list')
  assert.deepEqual(r.data.map((d) => d.index), [0, 1])
  assert.ok(r.usage.prompt_tokens > 0)
  assert.equal(mockEmbeddings({ model: 'm', input: 'single', dimensions: 8 }).data.length, 1)
})

test('rankBySimilarity orders by score and breaks ties by index', () => {
  const q = embedText('rollback drill', { dimensions: 128 })
  const docs = ['rollback drill steps', 'weather report', 'rollback drill steps'].map((t, i) => ({ id: `d${i}`, embedding: embedText(t, { dimensions: 128 }) }))
  const ranked = rankBySimilarity(q, docs)
  assert.deepEqual(ranked.map((r) => r.id), ['d0', 'd2', 'd1'])
  assert.deepEqual(rankBySimilarity(q, null), [])
})

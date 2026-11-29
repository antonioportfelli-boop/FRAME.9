/**
 * Property tests. Inputs are generated from a seeded PRNG so every run checks
 * the same cases; failures print the case seed for reproduction.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOpenaiAdapter, DENIED_METHODS } from '../src/adapter.mjs'
import { createPrng } from '../src/prng.mjs'
import { validate } from '../src/json-schema.mjs'
import { canonicalize } from '../_common/integration-api.mjs'
import { EN_PROMPTS } from '../fixtures/prompts.en.mjs'
import { ET_PROMPTS } from '../fixtures/prompts.et.mjs'
import { ALL_TOOLS, tools } from '../fixtures/tools.fixtures.mjs'
import { FAKE } from '../fixtures/secret-shapes.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'src')
const CASES = 40
const WORDS = ['release', 'plan', 'kokkuvõte', 'koosolek', 'checklist', 'owners', 'täna', 'risk', 'deploy', 'preview', 'ülesanne', 'review']

function randomMessages(prng) {
  const n = prng.int(1, 6)
  const msgs = []
  if (prng.next() < 0.5) msgs.push({ role: 'system', content: 'Be brief.' })
  for (let i = 0; i < n; i += 1) {
    const role = i % 2 === 0 ? 'user' : 'assistant'
    const len = prng.int(1, 12)
    msgs.push({ role, content: Array.from({ length: len }, () => prng.pick(WORDS)).join(' ') })
  }
  if (msgs[msgs.length - 1].role !== 'user') msgs.push({ role: 'user', content: prng.pick(WORDS) })
  return msgs
}

function fixturePool() {
  return [...EN_PROMPTS, ...ET_PROMPTS].map((p) => p.messages.map((m) => ({ ...m })))
}

const adapter = (over = {}) => createOpenaiAdapter({ env: {}, sleep: async () => {}, ...over })

test('property: same seed + same messages => identical digest and output bytes', async () => {
  const gen = createPrng('prop-digest')
  const pool = fixturePool()
  for (let i = 0; i < CASES; i += 1) {
    const seed = `case-${gen.hex(4)}`
    const messages = i % 3 === 0 ? pool[i % pool.length] : randomMessages(gen)
    const req = { seed, messages, model: gen.pick(['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o4-mini']) }
    const a = await adapter().complete(req)
    const b = await adapter().complete(structuredClone(req))
    assert.equal(a.status, 'ok', seed)
    assert.equal(a.digest, b.digest, seed)
    assert.equal(canonicalize(a.output), canonicalize(b.output), seed)
  }
})

test('property: adapter-level seed and request-level seed are equivalent', async () => {
  const gen = createPrng('prop-seed-level')
  for (let i = 0; i < 10; i += 1) {
    const seed = gen.hex(6)
    const messages = randomMessages(gen)
    const a = await adapter({ seed }).complete({ messages })
    const b = await adapter().complete({ messages, seed })
    assert.equal(a.output.completionDigest, b.output.completionDigest)
  }
})

test('property: different seeds almost always change the completion', async () => {
  const gen = createPrng('prop-diff')
  let same = 0
  for (let i = 0; i < CASES; i += 1) {
    const messages = randomMessages(gen)
    const a = await adapter().complete({ messages, seed: `a${i}` })
    const b = await adapter().complete({ messages, seed: `b${i}` })
    if (a.output.completionDigest === b.output.completionDigest) same += 1
  }
  assert.ok(same <= 1, `collisions: ${same}`)
})

test('property: stream text equals complete text for the same input', async () => {
  const gen = createPrng('prop-stream')
  for (let i = 0; i < 15; i += 1) {
    const req = { seed: gen.hex(4), messages: randomMessages(gen), chunkRuns: gen.int(1, 6) }
    const c = await adapter().complete(req)
    const s = await adapter().chat.stream(req)
    assert.equal(s.output.text, c.output.text)
  }
})

test('property: no env key value ever appears in envelopes, receipts, audit or ledger', async () => {
  const key = FAKE.openaiProject
  const a = adapter({ env: { OPENAI_API_KEY: key }, receiptSecret: 'receipt-test-secret' })
  const gen = createPrng('prop-noleak')
  const outputs = []
  for (let i = 0; i < 20; i += 1) {
    outputs.push(await a.complete({ messages: randomMessages(gen), seed: String(i) }))
    outputs.push(await a.complete({ mode: 'live', messages: randomMessages(gen) }))
    outputs.push(await a.embeddings.create({ input: gen.pick(WORDS), dimensions: 8 }))
  }
  for (const m of DENIED_METHODS) outputs.push(await a[m]({}))
  outputs.push(a.previewRequest('chat', { model: 'gpt-4o', messages: randomMessages(gen) }))
  const blob = JSON.stringify({ outputs, audit: a.audit.list(), ledger: a.ledger.entries(), token: a.token })
  assert.ok(!blob.includes(key))
  assert.ok(!blob.includes('receipt-test-secret'))
})

test('property: missing key => mock, never throws, for every fixture and model', async () => {
  for (const env of [{}, { OPENAI_API_KEY: '' }, { OPENAI_API_KEY: '   ' }, { OTHER: 'x' }]) {
    const a = adapter({ env })
    assert.equal(a.token.present, false)
    for (const messages of fixturePool()) {
      const r = await a.complete({ messages })
      assert.equal(r.status, 'ok')
      assert.equal(r.output.source, 'mock')
      assert.equal(r.reason, 'mock')
    }
  }
})

test('property: random junk input never throws and always returns a frozen envelope', async () => {
  const gen = createPrng('prop-fuzz')
  const junk = () => {
    const kinds = [
      () => null,
      () => undefined,
      () => gen.int(-5, 5),
      () => gen.hex(3),
      () => [],
      () => ({}),
      () => ({ role: gen.pick(['user', 'x', 7]), content: gen.pick(['a', 5, null, [], {}]) }),
      () => [{ role: 'user', content: 'ok' }, gen.pick([null, 1, 'x'])],
    ]
    return gen.pick(kinds)()
  }
  const a = adapter()
  for (let i = 0; i < 120; i += 1) {
    const req = { messages: junk(), tools: gen.next() < 0.3 ? junk() : undefined, budget: gen.next() < 0.2 ? junk() : undefined, model: gen.next() < 0.2 ? junk() : undefined, mode: gen.next() < 0.1 ? junk() : undefined }
    for (const fn of [a.complete, a.chat.stream, a.embeddings.create]) {
      let r
      await assert.doesNotReject(async () => {
        r = await fn(gen.next() < 0.1 ? junk() : req)
      })
      assert.ok(Object.isFrozen(r))
      assert.equal(r.operational, false)
      assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
    }
  }
})

test('property: a secret inserted anywhere in a valid request is rejected', async () => {
  const gen = createPrng('prop-secret')
  const values = Object.values(FAKE)
  const a = adapter()
  for (let i = 0; i < CASES; i += 1) {
    const messages = randomMessages(gen)
    const idx = gen.int(0, messages.length - 1)
    const secret = gen.pick(values)
    const words = messages[idx].content.split(' ')
    words.splice(gen.int(0, words.length), 0, secret)
    messages[idx] = { ...messages[idx], content: words.join(' ') }
    const r = await a.complete({ messages })
    assert.equal(r.reason, 'secret_in_prompt', `case ${i}`)
    assert.ok(!JSON.stringify(r).includes(secret))
  }
})

test('property: mock tool arguments always validate against the chosen tool schema', async () => {
  const gen = createPrng('prop-tools')
  const a = adapter()
  for (let i = 0; i < CASES; i += 1) {
    const r = await a.complete({ seed: gen.hex(4), messages: [{ role: 'user', content: gen.pick(['weather', 'meetings date', 'task preview board']) }], tools: tools(...ALL_TOOLS), tool_choice: 'required' })
    assert.equal(r.status, 'ok')
    const call = r.output.toolCalls[0]
    assert.ok(call, `case ${i}`)
    const tool = ALL_TOOLS.find((t) => t.function.name === call.function.name)
    assert.deepEqual(validate(tool.function.parameters, JSON.parse(call.function.arguments)), [], `case ${i}`)
  }
})

test('property: usage totals always equal prompt + completion', async () => {
  const gen = createPrng('prop-usage')
  const a = adapter()
  for (let i = 0; i < CASES; i += 1) {
    const r = await a.complete({ messages: randomMessages(gen), budget: { maxTokens: gen.int(1, 200) }, n: gen.int(1, 3) })
    const u = r.output.usage
    assert.equal(u.total_tokens, u.prompt_tokens + u.completion_tokens)
  }
  const t = a.ledger.totals()
  assert.equal(t.totalTokens, t.promptTokens + t.completionTokens)
})

test('no network: fetch is never called by any adapter path', async () => {
  const original = globalThis.fetch
  let called = 0
  globalThis.fetch = async () => {
    called += 1
    throw new Error('network disabled in tests')
  }
  try {
    const a = adapter({ env: { OPENAI_API_KEY: FAKE.openai } })
    await a.complete({ messages: EN_PROMPTS[0].messages.map((m) => ({ ...m })) })
    await a.complete({ mode: 'live', messages: [{ role: 'user', content: 'x' }] })
    await a.complete({ mode: 'transport', messages: [{ role: 'user', content: 'x' }] })
    await a.chat.stream({ messages: [{ role: 'user', content: 'x' }] })
    await a.embeddings.create({ input: 'x', dimensions: 8 })
    await a.models.list()
    await a.models.list({ mode: 'transport' })
    for (const m of DENIED_METHODS) await a[m]()
  } finally {
    globalThis.fetch = original
  }
  assert.equal(called, 0)
})

test('static: source never imports network or process modules, never calls fetch, reads env only in the resolver', () => {
  const files = readdirSync(SRC).filter((f) => f.endsWith('.mjs'))
  assert.ok(files.length >= 15)
  for (const f of files) {
    const text = readFileSync(join(SRC, f), 'utf8')
    assert.ok(!/from ['"]node:(http|https|net|tls|dgram|child_process|worker_threads)['"]/.test(text), `${f} imports a forbidden module`)
    assert.ok(!/\bfetch\s*\(/.test(text), `${f} calls fetch`)
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(text), `${f} uses eval`)
    assert.ok(!/writeFile|appendFile|createWriteStream/.test(text), `${f} writes files`)
    if (f !== 'token-resolver.mjs') assert.ok(!/process\.env|process\?\.env/.test(text), `${f} reads env`)
  }
})

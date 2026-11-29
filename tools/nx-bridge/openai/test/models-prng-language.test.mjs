import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAT_MODEL_IDS,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_MODEL_IDS,
  getModel,
  hasCapability,
  listModelsPayload,
  mockCostUnits,
  MODEL_CATALOG,
  resolveModel,
} from '../src/models.mjs'
import { OPENAI_MOCK_MODELS } from '../_common/openai-adapter.mjs'
import { createPrng, deriveSeed } from '../src/prng.mjs'
import { detectConversationLanguage, detectLanguage } from '../src/language.mjs'
import { describeReason, isReason, isRetryableStatus, REASON_DESCRIPTIONS, REASONS, reasonForStatus } from '../src/reason-codes.mjs'
import { ET_PROMPTS } from '../fixtures/prompts.et.mjs'
import { EN_PROMPTS } from '../fixtures/prompts.en.mjs'

test('catalog contains every kernel mock chat model', () => {
  for (const id of OPENAI_MOCK_MODELS) assert.ok(CHAT_MODEL_IDS.includes(id), id)
  assert.ok(EMBEDDING_MODEL_IDS.includes(DEFAULT_EMBEDDING_MODEL))
  assert.ok(CHAT_MODEL_IDS.includes(DEFAULT_CHAT_MODEL))
})

test('catalog entries are frozen and internally consistent', () => {
  assert.ok(Object.isFrozen(MODEL_CATALOG))
  for (const m of MODEL_CATALOG) {
    assert.ok(Object.isFrozen(m))
    assert.ok(m.contextWindow > 0)
    assert.ok(m.maxOutputTokens <= m.contextWindow)
    if (m.kind === 'embedding') assert.ok(Number.isInteger(m.dimensions))
  }
})

test('getModel resolves dated aliases and rejects junk', () => {
  assert.equal(getModel('gpt-4o-2024-08-06').id, 'gpt-4o')
  assert.equal(getModel('gpt-4o').id, 'gpt-4o')
  assert.equal(getModel('gpt-9'), null)
  assert.equal(getModel(''), null)
  assert.equal(getModel(42), null)
})

test('resolveModel falls back unless strict', () => {
  const r = resolveModel('nope')
  assert.deepEqual({ ok: r.ok, id: r.model.id, fb: r.fallback }, { ok: true, id: DEFAULT_CHAT_MODEL, fb: true })
  assert.equal(resolveModel('nope', { strict: true }).ok, false)
  assert.equal(resolveModel('gpt-4o', { kind: 'embedding' }).model.id, DEFAULT_EMBEDDING_MODEL)
  assert.equal(resolveModel('text-embedding-3-large', { kind: 'embedding' }).fallback, false)
})

test('capabilities', () => {
  assert.equal(hasCapability('gpt-4o', 'tools'), true)
  assert.equal(hasCapability('text-embedding-3-small', 'tools'), false)
  assert.equal(hasCapability('o4-mini', 'reasoning'), true)
  assert.equal(hasCapability('missing', 'chat'), false)
})

test('listModelsPayload is OpenAI-list shaped and filterable', () => {
  const all = listModelsPayload()
  assert.equal(all.object, 'list')
  assert.equal(all.data.length, MODEL_CATALOG.length)
  assert.ok(all.data.every((m) => m.object === 'model'))
  assert.equal(listModelsPayload({ kind: 'embedding' }).data.length, EMBEDDING_MODEL_IDS.length)
})

test('mockCostUnits is deterministic and zero for unknown models', () => {
  assert.equal(mockCostUnits('gpt-4o-mini', { promptTokens: 1000, completionTokens: 1000 }), 8)
  assert.equal(mockCostUnits('nope', { promptTokens: 1000 }), 0)
  assert.equal(mockCostUnits('gpt-4o', { promptTokens: -5, completionTokens: 'x' }), 0)
})

test('prng: same seed same sequence, different seed different sequence', () => {
  const a = createPrng('seed-1')
  const b = createPrng('seed-1')
  const c = createPrng('seed-2')
  const sa = Array.from({ length: 20 }, () => a.nextUint32())
  const sb = Array.from({ length: 20 }, () => b.nextUint32())
  const sc = Array.from({ length: 20 }, () => c.nextUint32())
  assert.deepEqual(sa, sb)
  assert.notDeepEqual(sa, sc)
})

test('prng: next in [0,1), int inclusive, pick, shuffle permutation', () => {
  const p = createPrng('range')
  for (let i = 0; i < 500; i += 1) {
    const x = p.next()
    assert.ok(x >= 0 && x < 1)
    const n = p.int(3, 5)
    assert.ok(n >= 3 && n <= 5 && Number.isInteger(n))
  }
  assert.equal(p.pick([]), undefined)
  assert.equal(p.pick(['only']), 'only')
  assert.deepEqual([...p.shuffle([1, 2, 3, 4, 5])].sort(), [1, 2, 3, 4, 5])
  assert.equal(p.hex(5).length, 10)
  assert.ok(Number.isFinite(p.gaussian()))
})

test('prng: int distribution covers the whole range', () => {
  const p = createPrng('dist')
  const seen = new Set()
  for (let i = 0; i < 200; i += 1) seen.add(p.int(0, 9))
  assert.equal(seen.size, 10)
})

test('deriveSeed separates labels and is stable', () => {
  assert.equal(deriveSeed('s', 'a'), deriveSeed('s', 'a'))
  assert.notEqual(deriveSeed('s', 'a'), deriveSeed('s', 'b'))
  assert.notEqual(deriveSeed('sa', ''), deriveSeed('s', 'a'))
  assert.equal(deriveSeed('s', 'a').length, 32)
})

test('language detection: Estonian fixtures detect as et, English as en', () => {
  for (const p of ET_PROMPTS) assert.equal(detectConversationLanguage(p.messages), 'et', p.id)
  for (const p of EN_PROMPTS.filter((x) => x.messages.some((m) => typeof m.content === 'string' && m.role === 'user'))) {
    assert.equal(detectConversationLanguage(p.messages), 'en', p.id)
  }
})

test('language detection defaults to en with zero confidence', () => {
  assert.deepEqual(detectLanguage(''), { lang: 'en', confidence: 0, scores: { en: 0, et: 0 } })
  assert.equal(detectLanguage('1234 5678').confidence, 0)
  assert.equal(detectConversationLanguage(null), 'en')
  assert.equal(detectConversationLanguage([{ role: 'assistant', content: 'tere' }]), 'en')
})

test('latest user turn weighs double in conversation language', () => {
  const msgs = [
    { role: 'user', content: 'the plan and the task' },
    { role: 'user', content: 'palun tee kokkuvõte ja näita ülesanded' },
  ]
  assert.equal(detectConversationLanguage(msgs), 'et')
})

test('reason codes: every code has a description and status mapping is total', () => {
  for (const code of Object.values(REASONS)) {
    assert.ok(isReason(code))
    assert.equal(typeof REASON_DESCRIPTIONS[code], 'string', code)
    assert.notEqual(describeReason(code), 'Unknown reason code.')
  }
  assert.equal(describeReason('zzz'), 'Unknown reason code.')
  assert.equal(reasonForStatus(200), 'ok')
  assert.equal(reasonForStatus(401), 'http_401')
  assert.equal(reasonForStatus(403), 'http_403')
  assert.equal(reasonForStatus(404), 'http_404')
  assert.equal(reasonForStatus(408), 'timeout')
  assert.equal(reasonForStatus(429), 'http_429')
  assert.equal(reasonForStatus(503), 'http_5xx')
  assert.equal(reasonForStatus(418), 'http_unexpected')
  assert.equal(reasonForStatus('x'), 'bad_response')
})

test('403 is never retryable; 429 and most 5xx are', () => {
  assert.equal(isRetryableStatus(403), false)
  assert.equal(isRetryableStatus(401), false)
  assert.equal(isRetryableStatus(429), true)
  assert.equal(isRetryableStatus(500), true)
  assert.equal(isRetryableStatus(501), false)
})

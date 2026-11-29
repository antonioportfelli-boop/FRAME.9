import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSessionGuard, WINDOW_MS } from '../src/session-guard.mjs'
import { createOpenaiAdapter, DENIED_METHODS } from '../src/adapter.mjs'
import { REASONS } from '../src/reason-codes.mjs'
import * as publicApi from '../index.mjs'
import { enPrompt } from '../fixtures/prompts.en.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const README = readFileSync(join(HERE, '..', 'README.md'), 'utf8')

test('session guard disabled by default admits everything', () => {
  const g = createSessionGuard()
  assert.equal(g.enabled, false)
  for (let i = 0; i < 100; i += 1) assert.equal(g.admit(1e6).ok, true)
  assert.equal(g.state().tokenCap, null)
})

test('session guard token cap refuses once usage would exceed it', () => {
  const g = createSessionGuard({ maxSessionTokens: 100 })
  assert.equal(g.admit(60).ok, true)
  g.consume(60)
  const r = g.admit(50)
  assert.equal(r.ok, false)
  assert.equal(r.reason, REASONS.OVER_BUDGET)
  assert.deepEqual(r.detail, { limit: 'maxSessionTokens', used: 60, cap: 100 })
  assert.equal(g.admit(40).ok, true)
  assert.equal(g.state().remainingTokens, 40)
  assert.equal(g.state().refused, 1)
})

test('session guard rate window slides with the injected clock', () => {
  let t = 0
  const g = createSessionGuard({ maxRequestsPerMinute: 2, now: () => t })
  assert.equal(g.admit().ok, true)
  t = 10000
  assert.equal(g.admit().ok, true)
  t = 20000
  const r = g.admit()
  assert.equal(r.reason, REASONS.HTTP_429)
  assert.equal(r.detail.retryAfterMs, WINDOW_MS - 20000)
  t = WINDOW_MS
  assert.equal(g.admit().ok, true)
  assert.equal(g.state().requestsInWindow, 2)
})

test('session guard ignores invalid caps and bad numbers', () => {
  const g = createSessionGuard({ maxSessionTokens: -1, maxRequestsPerMinute: 1.5 })
  assert.equal(g.enabled, false)
  assert.equal(g.consume('x'), 0)
  assert.equal(g.consume(-5), 0)
})

test('adapter enforces sessionLimits and exposes session state', async () => {
  const a = createOpenaiAdapter({ env: {}, sessionLimits: { maxRequestsPerMinute: 2 } })
  assert.equal((await a.complete({ messages: enPrompt('en.plan') })).status, 'ok')
  assert.equal((await a.complete({ messages: enPrompt('en.plan') })).status, 'ok')
  const r = await a.complete({ messages: enPrompt('en.plan') })
  assert.equal(r.reason, 'http_429')
  assert.equal(r.status, 'fail_closed')
  assert.equal(a.session.state().refused, 1)
  assert.equal(a.session.state().usedTokens, a.ledger.totals().totalTokens)
})

test('adapter session token cap stops further completions', async () => {
  const a = createOpenaiAdapter({ env: {}, sessionLimits: { maxSessionTokens: 400 } })
  let refusedAt = -1
  for (let i = 0; i < 10; i += 1) {
    const r = await a.complete({ messages: enPrompt('en.summary'), budget: { maxTokens: 64 }, seed: String(i) })
    if (r.status !== 'ok') {
      refusedAt = i
      assert.equal(r.reason, 'over_budget')
      break
    }
  }
  assert.ok(refusedAt > 0)
  assert.ok(a.ledger.totals().totalTokens <= 400)
})

test('README documents every reason code', () => {
  for (const code of Object.values(REASONS)) assert.ok(README.includes(`| \`${code}\` |`), `README missing ${code}`)
})

test('README documents every denied method and default limits', () => {
  for (const m of DENIED_METHODS) assert.ok(README.includes(`\`${m}\``), `README missing ${m}`)
  for (const s of ['maxMessages', 'maxMessageChars', 'maxSystemPromptChars', 'maxTools']) assert.ok(README.includes(s))
})

test('README method list matches the adapter surface', () => {
  const a = createOpenaiAdapter({ env: {} })
  for (const path of ['complete', 'chat.complete', 'chat.stream', 'chat.iterate', 'embeddings.create', 'models.list', 'models.get', 'tokens.estimate', 'previewRequest', 'conversations.complete', 'conversations.transcript', 'ledger.totals', 'audit.verifyChain']) {
    const fn = path.split('.').reduce((o, k) => o?.[k], a)
    assert.equal(typeof fn, 'function', path)
    assert.ok(README.includes(path), `README missing ${path}`)
  }
})

test('public index exports the documented entry points', () => {
  for (const name of ['createOpenaiAdapter', 'REASONS', 'MODEL_CATALOG', 'checkChatRequest', 'buildChunks', 'embedText', 'createConversationStore', 'renderTranscript', 'createUsageLedger', 'createSessionGuard', 'planDispatch', 'callTransport']) {
    assert.ok(name in publicApi, name)
  }
})

const SECURITY = readFileSync(join(HERE, '..', 'docs', 'SECURITY-MODEL.md'), 'utf8')

test('security model: every guarantee row cites at least one existing test file', () => {
  const rows = SECURITY.split('\n').filter((l) => /^\| G\d+ \|/.test(l))
  assert.ok(rows.length >= 12)
  for (const row of rows) {
    const cited = [...row.matchAll(/`(test\/[a-z-]+\.test\.mjs)`/g)].map((m) => m[1])
    assert.ok(cited.length > 0, row.slice(0, 12))
    for (const file of cited) assert.doesNotThrow(() => readFileSync(join(HERE, '..', file)), file)
  }
})

test('security model: guarantee ids are sequential', () => {
  const ids = [...SECURITY.matchAll(/^\| G(\d+) \|/gm)].map((m) => Number(m[1]))
  assert.deepEqual(ids, ids.map((_, i) => i + 1))
})

test('security model: G6 ordering — secret is rejected before session admission counts the request', async () => {
  const a = createOpenaiAdapter({ env: {}, sessionLimits: { maxRequestsPerMinute: 1 } })
  const secret = ['sk', 'x'.repeat(28)].join('-')
  assert.equal((await a.complete({ messages: [{ role: 'user', content: secret }] })).reason, 'secret_in_prompt')
  assert.equal(a.session.state().requestsInWindow, 0)
  assert.equal((await a.complete({ messages: enPrompt('en.plan') })).status, 'ok')
})

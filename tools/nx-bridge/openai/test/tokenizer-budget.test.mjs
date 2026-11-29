import test from 'node:test'
import assert from 'node:assert/strict'
import {
  estimateMessageTokens,
  estimatePromptTokens,
  estimateTextTokens,
  estimateToolsTokens,
  MESSAGE_OVERHEAD_TOKENS,
  REPLY_PRIMER_TOKENS,
  segment,
  truncateToTokens,
} from '../src/tokenizer.mjs'
import { checkBudget, DEFAULT_MAX_COMPLETION_TOKENS, fitMessages, normalizeBudget } from '../src/budget.mjs'
import { REASONS } from '../src/reason-codes.mjs'
import { enPrompt } from '../fixtures/prompts.en.mjs'
import { etPrompt } from '../fixtures/prompts.et.mjs'
import { ALL_TOOLS, tools } from '../fixtures/tools.fixtures.mjs'

test('segment splits words, numbers, punctuation and spaces', () => {
  const kinds = segment('Hi 42, õun!').map((r) => r.kind)
  assert.deepEqual(kinds, ['word', 'space', 'number', 'punct', 'space', 'word_intl', 'punct'])
  assert.deepEqual(segment(''), [])
  assert.deepEqual(segment(null), [])
})

test('mixed ASCII and diacritic words stay one run', () => {
  const runs = segment('kokkuvõte')
  assert.equal(runs.length, 1)
  assert.equal(runs[0].kind, 'word_intl')
})

test('segment round-trips the original text', () => {
  const s = 'Tere, maailm! 2026-11-29 — read the docs.\n\tIndented.'
  assert.equal(segment(s).map((r) => r.text).join(''), s)
})

test('estimateTextTokens is deterministic and monotone in length', () => {
  const a = estimateTextTokens('The plan covers the next actions.')
  assert.equal(a, estimateTextTokens('The plan covers the next actions.'))
  assert.ok(estimateTextTokens('The plan covers the next actions. And more words here.') > a)
  assert.equal(estimateTextTokens(''), 0)
  assert.equal(estimateTextTokens(undefined), 0)
})

test('non-ASCII words cost more than ASCII words of the same length', () => {
  assert.ok(estimateTextTokens('õäöüšžõäöü') > estimateTextTokens('abcdefghij'))
})

test('CJK characters cost one token each', () => {
  assert.equal(estimateTextTokens('日本語'), 3)
})

test('long whitespace runs are charged, single spaces are not', () => {
  assert.equal(estimateTextTokens('a b'), 2)
  assert.ok(estimateTextTokens('a        b') > 2)
})

test('message tokens include overhead, name and tool calls', () => {
  const base = estimateMessageTokens({ role: 'user', content: 'hello' })
  assert.equal(base, MESSAGE_OVERHEAD_TOKENS + estimateTextTokens('hello'))
  assert.ok(estimateMessageTokens({ role: 'user', content: 'hello', name: 'theo' }) > base)
  const withCall = estimateMessageTokens({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Tartu"}' } }] })
  assert.ok(withCall > MESSAGE_OVERHEAD_TOKENS)
  assert.equal(estimateMessageTokens(null), 0)
})

test('prompt estimate adds reply primer and tool definitions', () => {
  const msgs = enPrompt('en.summary')
  const noTools = estimatePromptTokens({ messages: msgs })
  assert.equal(noTools, REPLY_PRIMER_TOKENS + msgs.reduce((a, m) => a + estimateMessageTokens(m), 0))
  assert.equal(estimatePromptTokens({ messages: msgs, tools: tools(...ALL_TOOLS) }), noTools + estimateToolsTokens(tools(...ALL_TOOLS)))
  assert.equal(estimatePromptTokens({}), REPLY_PRIMER_TOKENS)
})

test('truncateToTokens respects the limit and cuts on run boundaries', () => {
  const text = 'One two three four five six seven eight nine ten.'
  const cut = truncateToTokens(text, 4)
  assert.ok(estimateTextTokens(cut) <= 4)
  assert.ok(text.startsWith(cut))
  assert.equal(truncateToTokens(text, 1000), text)
  assert.equal(truncateToTokens(text, 0), '')
  assert.equal(truncateToTokens(5, 3), '')
})

test('normalizeBudget defaults and validation', () => {
  assert.deepEqual(normalizeBudget(undefined).budget, { maxPromptTokens: null, maxTokens: DEFAULT_MAX_COMPLETION_TOKENS, maxTotalTokens: null })
  assert.equal(normalizeBudget({ maxTokens: -1 }).ok, false)
  assert.equal(normalizeBudget({ maxTokens: 0 }).ok, false)
  assert.equal(normalizeBudget([]).ok, false)
  assert.equal(normalizeBudget({ maxTokens: 'abc' }).field, 'budget.maxTokens')
  assert.equal(normalizeBudget({ maxTokens: 10.9 }).budget.maxTokens, 10)
})

test('checkBudget enforces prompt, total and output limits', () => {
  const messages = etPrompt('et.summary')
  const okR = checkBudget({ model: 'gpt-4o-mini', messages })
  assert.equal(okR.ok, true)
  assert.equal(okR.estimate.contextWindow, 128000)
  assert.equal(checkBudget({ model: 'gpt-4o-mini', messages, budget: { maxPromptTokens: 5 } }).reason, REASONS.OVER_BUDGET)
  assert.equal(checkBudget({ model: 'gpt-4o-mini', messages, budget: { maxTotalTokens: 10 } }).reason, REASONS.OVER_BUDGET)
  assert.equal(checkBudget({ model: 'gpt-4o-mini', messages, budget: { maxTokens: 999999 } }).reason, REASONS.INVALID_PARAMETER)
  assert.equal(checkBudget({ model: 'gpt-4o-mini', messages, budget: 'x' }).reason, REASONS.INVALID_PARAMETER)
})

test('checkBudget reports context overflow against the model window', () => {
  const big = [{ role: 'user', content: 'word '.repeat(130000) }]
  const r = checkBudget({ model: 'gpt-4o', messages: big })
  assert.equal(r.reason, REASONS.CONTEXT_OVERFLOW)
  assert.ok(r.estimate.headroom < 0)
  assert.equal(checkBudget({ model: 'gpt-4.1', messages: big }).ok, true)
})

test('checkBudget with unknown model skips the window check', () => {
  const r = checkBudget({ model: 'unknown-model', messages: [{ role: 'user', content: 'x' }] })
  assert.equal(r.ok, true)
  assert.equal(r.estimate.contextWindow, null)
})

test('fitMessages keeps system messages and drops the oldest turns first', () => {
  const msgs = [
    { role: 'system', content: 'rules' },
    { role: 'user', content: 'first question with several words in it' },
    { role: 'assistant', content: 'first answer with several words in it' },
    { role: 'user', content: 'latest question' },
  ]
  const fit = fitMessages(msgs, 25)
  assert.equal(fit.messages[0].role, 'system')
  assert.equal(fit.messages[fit.messages.length - 1].content, 'latest question')
  assert.ok(fit.dropped >= 1)
  assert.ok(fit.tokens <= 25)
})

test('fitMessages drops a tool result together with its calling assistant turn', () => {
  const call = { id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }
  const msgs = [
    { role: 'user', content: 'old' },
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(200) },
    { role: 'user', content: 'new' },
  ]
  const fit = fitMessages(msgs, 20)
  assert.ok(!fit.messages.some((m) => m.role === 'tool'))
  assert.ok(!fit.messages.some((m) => Array.isArray(m.tool_calls)))
})

test('fitMessages tolerates bad input', () => {
  assert.deepEqual(fitMessages(null, 10), { messages: [], dropped: 0, tokens: 0 })
  assert.equal(fitMessages([{ role: 'user', content: 'a' }], 'x').messages.length, 0)
})

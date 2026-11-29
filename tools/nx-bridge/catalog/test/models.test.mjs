/**
 * ChatGPT bridge: the catalog talks to the copied OpenAI adapter kernel in
 * mock mode only. Adapters are created with `env: {}` so no token is read.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpenaiAdapter } from '../_common/openai-adapter.mjs'
import { askCatalog, buildCatalogPrompt, estimateTokens, modelForRepo, pickModel, repoContextLines, resolveModel } from '../src/models.mjs'
import { surveyState, withFetchTripwire } from './helpers.mjs'

const state = surveyState()
const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const adapter = () => createOpenaiAdapter({ env: {} })

test('estimateTokens is deterministic', () => {
  assert.equal(estimateTokens([]), 0)
  assert.equal(estimateTokens([{ role: 'user', content: 'abcd' }]), 5)
  assert.equal(estimateTokens([{ role: 'user', content: 'abcde' }, { role: 'system', content: '' }]), 10)
  assert.equal(estimateTokens(null), 0)
})

test('resolveModel by id, record id and case', () => {
  assert.equal(resolveModel(state, 'gpt-4o').modelId, 'gpt-4o')
  assert.equal(resolveModel(state, 'model:o4-mini').modelId, 'o4-mini')
  assert.equal(resolveModel(state, 'GPT-4O-MINI').modelId, 'gpt-4o-mini')
  assert.equal(resolveModel(state, 'gpt-5'), null)
})

test('pickModel by capability and tier', () => {
  assert.equal(pickModel(state).modelId, 'gpt-4o-mini')
  assert.equal(pickModel(state, { prefer: 'largest' }).modelId, 'gpt-4.1')
  assert.equal(pickModel(state, { capability: 'vision' }).modelId, 'gpt-4o')
  assert.equal(pickModel(state, { capability: ['tools', 'reasoning'] }).modelId, 'o4-mini')
  assert.equal(pickModel(state, { tier: 'flagship' }).modelId, 'gpt-4.1')
  assert.equal(pickModel(state, { minTier: 'general' }).modelId, 'gpt-4o')
  assert.equal(pickModel(state, { capability: 'teleport' }), null)
  assert.equal(pickModel(state, { tier: 'mega' }), null)
  assert.equal(pickModel(state, { minTier: 'mega' }), null)
  assert.equal(pickModel(state, { capability: ['vision', 'reasoning'] }), null)
})

test('modelForRepo follows repo_model bindings', () => {
  assert.equal(modelForRepo(state, FRAME9).modelId, 'gpt-4o-mini')
  assert.equal(modelForRepo(state, '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'), null)
})

test('repoContextLines describes target and bindings without secrets', () => {
  const lines = repoContextLines(state, FRAME9)
  assert.deepEqual(lines, [
    'repo antonioportfelli-boop/FRAME.9 default=main wave=in_wave policy=allowed',
    'work target Forge.-9 @ 1ca4dcb99a5823253bb34a09db3c82607c3ce1ed',
    'binding frame9-mock-model type=repo_model target=gpt-4o-mini mode=none',
    'binding frame9-no-deploy type=repo_site target=none mode=none',
  ])
  assert.deepEqual(repoContextLines(state, 'nobody/none'), [])
})

test('buildCatalogPrompt redacts secret-shaped text in the question', () => {
  const msgs = buildCatalogPrompt(state, { question: 'is Bearer abc.def.ghi valid?', repo: FRAME9 })
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'system')
  assert.ok(msgs[0].content.includes('operational=false'))
  assert.ok(msgs[0].content.includes('work target Forge.-9'))
  assert.equal(msgs[1].content, 'is [REDACTED] valid?')
  assert.equal(buildCatalogPrompt(state, { question: '  ' }), null)
  assert.equal(buildCatalogPrompt(state, {}), null)
})

test('askCatalog returns a deterministic mock completion', async () => {
  const req = { question: 'Which base does FRAME.9 use?', repo: FRAME9, seed: 'seed-1', requestId: 'r-1' }
  const a = await askCatalog(state, adapter(), req)
  const b = await askCatalog(state, adapter(), req)
  assert.equal(a.status, 'ok')
  assert.equal(a.action, 'complete')
  assert.equal(a.reason, 'mock')
  assert.equal(a.operational, false)
  assert.equal(a.output.source, 'mock')
  assert.equal(a.output.model, 'gpt-4o-mini')
  assert.match(a.output.text, /^mock:gpt-4o-mini:[0-9a-f]{24}$/)
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  const c = await askCatalog(state, adapter(), { ...req, seed: 'seed-2' })
  assert.notEqual(c.output.text, a.output.text)
})

test('askCatalog honours an explicit model and falls back to the smallest chat model', async () => {
  const explicit = await askCatalog(state, adapter(), { question: 'q', model: 'o4-mini' })
  assert.equal(explicit.output.model, 'o4-mini')
  const fallback = await askCatalog(state, adapter(), { question: 'q' })
  assert.equal(fallback.output.model, 'gpt-4o-mini')
  const unknown = await askCatalog(state, adapter(), { question: 'q', model: 'gpt-9' })
  assert.equal(unknown.reason, 'not_found')
})

test('askCatalog denies live mode and refuses without an adapter', async () => {
  const live = await askCatalog(state, adapter(), { question: 'q', mode: 'live' })
  assert.equal(live.status, 'fail_closed')
  assert.equal(live.reason, 'denied_side_effect')
  const transport = await askCatalog(state, adapter(), { question: 'q', mode: 'transport' })
  assert.equal(transport.reason, 'denied_side_effect')
  assert.equal((await askCatalog(state, null, { question: 'q' })).reason, 'transport_forbidden')
  assert.equal((await askCatalog(state, {}, { question: 'q' })).reason, 'transport_forbidden')
})

test('askCatalog budget and input checks', async () => {
  const tiny = await askCatalog(state, adapter(), { question: 'q', maxTokens: 5 })
  assert.equal(tiny.status, 'reject')
  assert.equal(tiny.reason, 'over_budget')
  assert.ok(tiny.output.promptTokens > 5)
  assert.equal((await askCatalog(state, adapter(), { question: '' })).reason, 'malformed_input')
  assert.equal((await askCatalog(state, adapter(), 'q')).reason, 'malformed_input')
  assert.equal((await askCatalog(state, adapter(), { question: 'q', repo: 'nobody/none' })).reason, 'unknown_repo')
})

test('askCatalog refuses non-mock adapter output and survives adapter failures', async () => {
  const liar = { complete: async () => ({ status: 'ok', output: { source: 'transport', text: 'x' } }) }
  assert.equal((await askCatalog(state, liar, { question: 'q' })).reason, 'denied_side_effect')
  const thrower = { complete: async () => { throw new Error('boom') } }
  assert.equal((await askCatalog(state, thrower, { question: 'q' })).reason, 'transport_error')
  const refuser = { complete: async () => ({ status: 'fail_closed', reason: 'secret_in_prompt' }) }
  assert.equal((await askCatalog(state, refuser, { question: 'q' })).reason, 'secret_in_prompt')
  const junk = { complete: async () => null }
  assert.equal((await askCatalog(state, junk, { question: 'q' })).reason, 'transport_error')
})

test('askCatalog never reaches the network', async () => {
  const tripped = await withFetchTripwire(async () => {
    const res = await askCatalog(state, createOpenaiAdapter({ env: {} }), { question: 'hello', repo: FRAME9 })
    assert.equal(res.status, 'ok')
  })
  assert.equal(tripped, 0)
})

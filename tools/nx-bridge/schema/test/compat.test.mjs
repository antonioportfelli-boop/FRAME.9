/**
 * Compatibility: every shape produced by the copied shared kernels
 * (_common/*.mjs) must validate against the pinned schemas. Clients get
 * `env: {}` and an in-memory transport, so no token is read and no network
 * is touched.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createAuditLog } from '../_common/audit-log.mjs'
import { GITHUB_WRITE_METHODS, createGithubClient } from '../_common/github-client.mjs'
import { DENIED_SIDE_EFFECTS, NX_ACTIONS, NX_API_VERSION, NX_RECEIPT_TYPES, NX_SOURCES, NX_STATUSES, failClosed, ok, rejected, resolveToken, publicTokenState } from '../_common/integration-api.mjs'
import { NETLIFY_DENIED, NETLIFY_FIXTURES, createNetlifyClient } from '../_common/netlify-client.mjs'
import { OPENAI_MOCK_MODELS, OPENAI_ROLES, createOpenaiAdapter, mockComplete } from '../_common/openai-adapter.mjs'
import { buildReceipt, verifyWebhook } from '../_common/webhook-receipt.mjs'
import { FIXTURE_SECRET } from '../fixtures/constants.mjs'
import { pinnedRegistry } from '../src/registry.mjs'

const registry = pinnedRegistry()

function assertValid(name, value) {
  const r = registry.validate(name, value)
  assert.equal(r.valid, true, `${name}: ${JSON.stringify(r.errors.map((e) => [e.code, e.instancePath, e.schemaPath]))}`)
}

function recordingTransport(responder) {
  const calls = []
  return {
    calls,
    async request(req) {
      calls.push(req)
      return responder(req)
    },
  }
}

describe('integration-api envelopes', () => {
  test('ok/rejected/failClosed with every action validate', () => {
    for (const action of NX_ACTIONS.filter((a) => a !== 'deny')) assertValid('envelope', ok(action, { x: 1 }, { seed: 's', requestId: 'r' }))
    assertValid('envelope', ok('complete', null, { reason: 'mock' }))
    for (const reason of ['missing_token', 'transport_forbidden', 'transport_error', 'http_403', 'signature_invalid', 'replay', 'timeout', 'malformed_input', 'secret_in_prompt']) {
      assertValid('envelope', failClosed(reason))
      assertValid('envelope', failClosed(reason, { action: 'read' }))
    }
    for (const reason of ['http_401', 'http_404', 'http_409', 'http_422', 'http_429', 'http_500', 'http_unknown', 'timestamp_window', 'malformed_input']) {
      assertValid('envelope', rejected(reason, { output: { why: reason } }))
    }
    assertValid('envelope', rejected())
  })
  test('denied side effects all validate as deny envelopes', () => {
    for (const _name of DENIED_SIDE_EFFECTS) assertValid('envelope', failClosed('denied_side_effect', { action: 'deny' }))
  })
  test('kernel enums agree with the schema enums', () => {
    const common = registry.get('common').$defs
    assert.deepEqual(common.status.enum, [...NX_STATUSES])
    assert.deepEqual(common.action.enum, [...NX_ACTIONS])
    assert.deepEqual(common.source.enum, [...NX_SOURCES])
    assert.deepEqual(common.receiptType.enum, [...NX_RECEIPT_TYPES])
    assert.equal(common.apiVersion.const, NX_API_VERSION)
    assert.deepEqual(common.openaiModel.enum, [...OPENAI_MOCK_MODELS])
    assert.deepEqual(registry.get('openai-request').$defs.role.enum, [...OPENAI_ROLES])
    assert.deepEqual(registry.get('github-request').$defs.writeMethod.enum, [...GITHUB_WRITE_METHODS])
    assert.deepEqual(registry.get('netlify-project').$defs.deniedOperation.enum, [...NETLIFY_DENIED])
  })
  test('token state from resolveToken validates (present and absent)', () => {
    assertValid('token-state', publicTokenState(resolveToken({}, ['GITHUB_TOKEN'])))
    assertValid('token-state', publicTokenState(resolveToken({ GH_TOKEN: 'synthetic-value-for-test' }, ['GITHUB_TOKEN', 'GH_TOKEN'])))
  })
})

describe('github client', () => {
  const transport = recordingTransport(() => ({
    status: 200,
    headers: { etag: '"e1"', link: '<https://api.github.com/repositories/1/branches?page=2>; rel="next"', 'x-ratelimit-remaining': '4999', server: 'GitHub.com' },
    body: { name: 'FRAME.9', default_branch: 'main' },
  }))
  const gh = createGithubClient({ env: {}, transport, seed: 'gh-seed' })

  test('read methods: transport requests and envelopes validate', async () => {
    const results = [
      await gh.getRepo('antonioportfelli-boop', 'FRAME.9', { requestId: 'r1' }),
      await gh.listBranches('antonioportfelli-boop', 'FRAME.9', { query: { per_page: 100 } }),
      await gh.getBranch('antonioportfelli-boop', 'FRAME.9', 'Forge.-9'),
      await gh.listCommits('antonioportfelli-boop', 'FRAME.9', { query: { sha: 'Forge.-9' } }),
      await gh.listPulls('antonioportfelli-boop', 'FRAME.9', { query: { state: 'open' } }),
      await gh.listRuns('antonioportfelli-boop', 'FRAME.9'),
      await gh.rateLimit(),
    ]
    for (const env of results) {
      assertValid('envelope', env)
      assertValid('github-response#clientOutput', env.output)
    }
    for (const req of transport.calls) assertValid('github-request', req)
    assert.equal(transport.calls.length, results.length)
  })
  test('client token state validates', () => assertValid('token-state', gh.token))
  test('write methods deny and validate', async () => {
    for (const name of GITHUB_WRITE_METHODS) {
      const env = await gh[name]({ requestId: 'w' })
      assert.equal(env.reason, 'denied_side_effect')
      assertValid('envelope', env)
    }
    assertValid('envelope', await gh.request('POST', '/repos/a/b/merges'))
  })
  test('http error mapping validates', async () => {
    for (const status of [401, 403, 404, 409, 422, 429, 500]) {
      const c = createGithubClient({ env: {}, transport: { request: async () => ({ status, headers: {}, body: { message: 'x' } }) } })
      const env = await c.getRepo('a', 'b')
      assertValid('envelope', env)
      assert.equal(env.reason, `http_${status}`)
    }
  })
  test('no transport fails closed and validates', async () => {
    const env = await createGithubClient({ env: {} }).getRepo('a', 'b')
    assert.equal(env.reason, 'transport_forbidden')
    assertValid('envelope', env)
  })
  test('transport throw validates as transport_error', async () => {
    const env = await createGithubClient({
      env: {},
      transport: {
        request: async () => {
          throw new Error('boom')
        },
      },
    }).getRepo('a', 'b')
    assert.equal(env.reason, 'transport_error')
    assertValid('envelope', env)
  })
})

describe('netlify client', () => {
  test('fixtures validate as fixture records and as catalog site records', () => {
    assertValid('netlify-project#fixtureList', NETLIFY_FIXTURES)
    for (const f of NETLIFY_FIXTURES) assertValid('catalog-record', { kind: 'site', ...f })
  })
  test('reads: transport requests and envelopes validate', async () => {
    const transport = recordingTransport(({ operation }) => ({ status: 200, body: { operation } }))
    const nl = createNetlifyClient({ env: {}, transport, seed: 'nl' })
    const site = NETLIFY_FIXTURES[0]
    const results = [await nl.getProjects(), await nl.getProject(site.siteId), await nl.getDeploy(site.deployId), await nl.getDeployForSite(site.siteId, site.deployId)]
    for (const env of results) assertValid('envelope', env)
    for (const req of transport.calls) assertValid('netlify-project#transportRequest', req)
  })
  test('denied operations validate', async () => {
    const nl = createNetlifyClient({ env: {} })
    for (const name of NETLIFY_DENIED) assertValid('envelope', await nl[name]({ humanApproved: true }))
  })
  test('malformed input and 403 validate', async () => {
    const nl = createNetlifyClient({ env: {}, transport: { request: async () => ({ status: 403 }) } })
    assertValid('envelope', await nl.getProject(''))
    const env = await nl.getProject(NETLIFY_FIXTURES[1].siteId)
    assert.equal(env.reason, 'http_403')
    assertValid('envelope', env)
  })
})

describe('openai adapter', () => {
  const ai = createOpenaiAdapter({ env: {}, seed: 'ai' })
  test('mock completions validate for every model', async () => {
    for (const model of OPENAI_MOCK_MODELS) {
      const request = { requestId: 'r', model, messages: [{ role: 'user', content: 'hello' }], seed: '1', budget: { maxTokens: 128 } }
      assertValid('openai-request', request)
      const env = await ai.complete(request)
      assertValid('envelope', env)
      assertValid('openai-response', env.output)
      assertValid('openai-response#mockOutput', mockComplete(request).output)
    }
  })
  test('transport mode output validates', async () => {
    const transport = recordingTransport(() => ({ body: { id: 'chatcmpl-1', object: 'chat.completion', model: 'gpt-4o', choices: [] } }))
    const t = createOpenaiAdapter({ env: {}, transport })
    const env = await t.complete({ mode: 'transport', model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }], requestId: 'q' })
    assertValid('envelope', env)
    assertValid('openai-response', env.output)
    for (const req of transport.calls) assertValid('openai-request#transportRequest', req)
  })
  test('rejections validate', async () => {
    assertValid('envelope', await ai.complete({ messages: [] }))
    assertValid('envelope', await ai.complete({ messages: [{ role: 'x', content: 'y' }] }))
    assertValid('envelope', await ai.complete({ messages: [{ role: 'user', content: 'sk-' + 'FAKEFAKEFAKEFAKE1234' }] }))
    assertValid('envelope', await ai.complete({ mode: 'live', messages: [{ role: 'user', content: 'x' }] }))
    assertValid('envelope', await ai.liveComplete({}))
  })
})

describe('webhook receipts', () => {
  const base = { requestId: 'r', seed: 's', secret: FIXTURE_SECRET }
  test('every source/type combination builds a valid receipt', () => {
    for (const type of NX_RECEIPT_TYPES) {
      const source = type.split('.')[0]
      const extra = source === 'github' ? { repo: 'antonioportfelli-boop/FRAME.9', ref: 'refs/heads/Forge.-9' } : source === 'netlify' ? { siteId: NETLIFY_FIXTURES[0].siteId, deployId: NETLIFY_FIXTURES[0].deployId, previewUrl: 'https://deploy-preview-1--kratt-fabric.netlify.app' } : {}
      const action = type === 'nx.deny' ? 'deny' : 'read'
      const status = type === 'nx.deny' ? 'fail_closed' : 'ok'
      const rc = buildReceipt({ ...base, ...extra, source, type, action, status, payload: { authorization: 'Bearer ' + 'abc.def', nested: { api_key: 'k' }, n: 1 } })
      assertValid('receipt', rc)
      assertValid('receipt#signedReceipt', rc)
      assertValid('envelope', ok(action === 'deny' ? 'read' : action, { type }, { receipt: rc }))
    }
  })
  test('unsigned receipts validate as receipts but not as signed receipts', () => {
    const rc = buildReceipt({ source: 'nx', type: 'nx.heartbeat', payload: {} })
    assertValid('receipt', rc)
    assert.equal(registry.validate('receipt#signedReceipt', rc).valid, false)
  })
  test('verifyWebhook outputs validate', () => {
    const rc = buildReceipt({ ...base, source: 'github', type: 'github.push', repo: 'antonioportfelli-boop/FRAME.9', payload: { ref: 'refs/heads/Forge.-9' } })
    const raw = JSON.stringify(rc)
    const headers = { 'content-type': 'application/json', 'x-nx-signature': rc.signature.hex }
    assertValid('webhook-headers', headers)
    const seen = new Set()
    const now = Date.parse(rc.ts)
    const first = verifyWebhook(raw, headers, { secret: FIXTURE_SECRET, now, seenNonces: seen })
    assert.equal(first.status, 'ok')
    assertValid('envelope', first)
    assertValid('receipt', first.output.receipt)
    const replay = verifyWebhook(raw, headers, { secret: FIXTURE_SECRET, now, seenNonces: seen })
    assert.equal(replay.reason, 'replay')
    assertValid('envelope', replay)
    for (const env of [verifyWebhook('', headers, { secret: FIXTURE_SECRET }), verifyWebhook(raw, headers, {}), verifyWebhook(raw, { 'x-nx-signature': 'f'.repeat(64) }, { secret: FIXTURE_SECRET }), verifyWebhook(raw, headers, { secret: FIXTURE_SECRET, now: now + 3_600_000 })]) {
      assertValid('envelope', env)
    }
  })
})

describe('audit log', () => {
  test('appended entries and the whole chain validate', () => {
    const log = createAuditLog()
    let t = Date.parse('2026-11-29T04:00:00.000Z')
    for (const kind of ['client_call', 'webhook', 'deny', 'mock', 'error']) {
      const env = log.append({ ts: new Date((t += 1000)).toISOString(), actor: 'nx', kind, requestId: `r-${kind}`, payload: { kind, token: 'should-be-redacted', note: 'ghp_' + 'FAKEFAKEFAKE1234' } })
      assertValid('envelope', env)
      assertValid('audit-entry', env.output.entry)
    }
    assertValid('audit-entry#chain', log.list())
    assertValid('audit-entry#verifyResult', log.verifyChain())
    assertValid('envelope', log.append({ kind: 'bogus' }))
  })
})

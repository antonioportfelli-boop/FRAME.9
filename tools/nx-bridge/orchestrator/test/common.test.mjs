/** Behaviour of the local _common kernel copies as used by the orchestrator. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAuditLog } from '../_common/audit-log.mjs'
import { GITHUB_READ_PATHS, createGithubClient, etagFor } from '../_common/github-client.mjs'
import { canonicalize, containsSecretShape, envelope, failClosed, fingerprint, ok, redactValue, rejected, resolveToken, safeEqualHex, sha256Hex } from '../_common/integration-api.mjs'
import { NETLIFY_FIXTURES, createNetlifyClient, fixtureByName } from '../_common/netlify-client.mjs'
import { createOpenaiAdapter, mockComplete } from '../_common/openai-adapter.mjs'
import { buildReceipt, verifyWebhook } from '../_common/webhook-receipt.mjs'
import { createGithubTransport, createNetlifyTransport } from '../src/transports.mjs'

test('canonicalize sorts keys recursively and is stable', () => {
  assert.equal(canonicalize({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } }), '{"a":{"c":null,"d":[3,{"x":2,"y":1}]},"b":1}')
  assert.equal(canonicalize(undefined), 'null')
})

test('envelope digests are deterministic and cover reason and output', () => {
  const a = ok('read', { x: 1 }, { seed: 's', requestId: 'r' })
  const b = ok('read', { x: 1 }, { seed: 's', requestId: 'r' })
  assert.equal(a.digest, b.digest)
  assert.notEqual(a.digest, ok('read', { x: 2 }, { seed: 's', requestId: 'r' }).digest)
  assert.equal(failClosed('http_403').status, 'fail_closed')
  assert.equal(rejected('x', { action: 'read' }).action, 'read')
  assert.equal(envelope({ status: 'ok', action: 'read' }).reason, 'ok')
})

test('redaction covers keys and value shapes', () => {
  const r = redactValue({ Authorization: 'x', nested: [{ api_key: 'y', note: 'Bearer abc', ok: 'fine' }], cookie: 'c' })
  assert.deepEqual(r, { Authorization: '[REDACTED]', nested: [{ api_key: '[REDACTED]', note: '[REDACTED]', ok: 'fine' }], cookie: '[REDACTED]' })
  assert.equal(containsSecretShape({ a: 'github_pat_abcdefgh1234' }), true)
  assert.equal(containsSecretShape({ a: 'plain' }), false)
})

test('token resolver returns presence and fingerprint, first name wins', () => {
  const r = resolveToken({ GH_TOKEN: ' tok2 ', GITHUB_TOKEN: 'tok1' }, ['GITHUB_TOKEN', 'GH_TOKEN'])
  assert.deepEqual([r.present, r.name, r.fingerprint], [true, 'GITHUB_TOKEN', fingerprint('tok1')])
  assert.equal(resolveToken(null, ['X']).present, false)
  assert.equal(fingerprint(''), null)
  assert.equal(sha256Hex('a').length, 64)
})

test('safeEqualHex rejects mismatched lengths and non-strings', () => {
  assert.equal(safeEqualHex('abc', 'abc'), true)
  assert.equal(safeEqualHex('abc', 'abd'), false)
  assert.equal(safeEqualHex('abc', 'ab'), false)
  assert.equal(safeEqualHex('', ''), false)
  assert.equal(safeEqualHex(1, 1), false)
})

test('audit log chains digests and detects breaks', () => {
  const log = createAuditLog()
  log.append({ ts: '2026-11-29T04:00:00.000Z', kind: 'webhook', payload: { a: 1 } })
  log.append({ ts: '2026-11-29T04:00:01.000Z', kind: 'deny', payload: { token: 'should-hide' } })
  assert.equal(log.append({ kind: 'nope' }).reason, 'malformed_input')
  const [first, second] = log.list()
  assert.equal(first.prevDigest, '0'.repeat(64))
  assert.equal(second.prevDigest, first.digest)
  assert.equal(second.payloadRedacted.token, '[REDACTED]')
  assert.deepEqual(log.verifyChain(), { ok: true, breakAt: 0, length: 2 })
})

test('GitHub client: reads go through the transport, writes and missing transport fail closed', async () => {
  const t = createGithubTransport({ 'GET /repos/o/r': { status: 200, headers: { etag: '"e"', 'set-cookie': 'x' }, body: { id: 1 } }, 'GET /repos/o/x': { status: 404 }, 'GET /repos/o/f': { status: 403 }, 'GET /repos/o/boom': { throw: true } })
  const gh = createGithubClient({ transport: t, seed: 's' })
  const r = await gh.getRepo('o', 'r')
  assert.equal(r.status, 'ok')
  assert.deepEqual(r.output.headers, { etag: '"e"' })
  assert.equal((await gh.getRepo('o', 'x')).reason, 'http_404')
  assert.deepEqual([(await gh.getRepo('o', 'f')).status, (await gh.getRepo('o', 'f')).reason], ['fail_closed', 'http_403'])
  assert.equal((await gh.getRepo('o', 'boom')).reason, 'transport_error')
  assert.equal((await gh.mergePull({})).reason, 'denied_side_effect')
  assert.equal((await gh.request('DELETE', '/repos/o/r')).reason, 'denied_side_effect')
  assert.equal((await createGithubClient().getRepo('o', 'r')).reason, 'transport_forbidden')
  assert.equal(GITHUB_READ_PATHS.branch('o', 'r', 'Forge.-9'), '/repos/o/r/branches/Forge.-9')
  assert.match(etagFor({ a: 1 }), /^"[0-9a-f]{16}"$/)
})

test('Netlify client: metadata reads only; fixtures match the survey', async () => {
  const t = createNetlifyTransport({ 'get-deploy d1': { status: 200, body: { id: 'd1' } }, 'get-deploy d403': { status: 403 }, 'get-deploy d500': { status: 500 } })
  const nf = createNetlifyClient({ transport: t })
  assert.equal((await nf.getDeploy('d1')).action, 'preview_meta')
  assert.equal((await nf.getDeploy('d403')).reason, 'http_403')
  assert.equal((await nf.getDeploy('d500')).reason, 'http_500')
  assert.equal((await nf.getDeploy('')).reason, 'malformed_input')
  assert.equal((await nf.getDeployForSite('s')).reason, 'malformed_input')
  assert.equal((await nf.getProject()).reason, 'malformed_input')
  assert.equal((await createNetlifyClient().getProjects()).reason, 'transport_forbidden')
  assert.equal(NETLIFY_FIXTURES.length, 3)
  assert.equal(fixtureByName('apex-offer-desk').siteId, 'f07f0144-9ba2-40b2-a151-840932c4142f')
  assert.equal(fixtureByName('missing'), null)
})

test('OpenAI adapter: deterministic mock, live denied, secrets and bad roles refused', async () => {
  const ai = createOpenaiAdapter({ seed: 'm' })
  const msgs = [{ role: 'user', content: 'hello' }]
  const a = await ai.complete({ messages: msgs, model: 'gpt-4o' })
  const b = await ai.complete({ messages: msgs, model: 'gpt-4o' })
  assert.deepEqual([a.reason, a.output.source, a.output.model], ['mock', 'mock', 'gpt-4o'])
  assert.equal(a.output.text, b.output.text)
  assert.notEqual(a.output.text, (await ai.complete({ messages: msgs, model: 'gpt-4o', seed: 'other' })).output.text)
  assert.equal((await ai.complete({ messages: [] })).reason, 'malformed_input')
  assert.equal((await ai.complete({ messages: [{ role: 'root', content: 'x' }] })).reason, 'malformed_input')
  assert.equal((await ai.complete({ messages: [{ role: 'user', content: 'key sk-abcdefghijklmnop' }] })).reason, 'secret_in_prompt')
  assert.equal((await ai.complete({ messages: msgs, mode: 'live' })).reason, 'denied_side_effect')
  assert.equal(mockComplete({ model: 'unknown', messages: msgs, seed: '' }).output.model, 'gpt-4o-mini')
})

test('webhook verify keeps payloadRedacted (local fix) and the signature round-trips', () => {
  const secret = 'test-key'
  const r = buildReceipt({ id: 'nxr_a', ts: new Date(0).toISOString(), source: 'nx', type: 'nx.heartbeat', payload: { beat: 7 }, nonce: 'n', secret })
  const v = verifyWebhook(JSON.stringify(r), { 'x-nx-signature': r.signature.hex }, { secret, now: 0, seenNonces: new Set() })
  assert.equal(v.status, 'ok')
  assert.deepEqual(v.output.receipt.payloadRedacted, { beat: 7 })
  assert.equal(v.output.receipt.signature.hex, r.signature.hex)
  assert.equal(buildReceipt({ source: 'gitlab', type: 'x' }), null)
})

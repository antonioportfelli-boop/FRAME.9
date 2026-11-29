import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGithubClient } from '../_common/github-client.mjs'
import { createNetlifyClient } from '../_common/netlify-client.mjs'
import { createGithubTransport, createNetlifyTransport, createOpenaiTransport, createScriptedTransport, githubKey, installNetworkTripwire, netlifyKey } from '../src/transports.mjs'

test('static, sequential and computed routes', async () => {
  const t = createScriptedTransport({
    routes: {
      'GET /a': { status: 200, body: 'a' },
      'GET /seq': [{ status: 503 }, { status: 200, body: 'ok' }],
      'GET /fn': (req, n) => ({ status: 200, body: `${req.path}:${n}` }),
    },
  })
  assert.equal((await t.request({ method: 'GET', path: '/a' })).body, 'a')
  assert.equal((await t.request({ method: 'GET', path: '/seq' })).status, 503)
  assert.equal((await t.request({ method: 'GET', path: '/seq' })).status, 200)
  assert.equal((await t.request({ method: 'GET', path: '/seq' })).status, 200)
  assert.equal((await t.request({ method: 'GET', path: '/fn' })).body, '/fn:0')
  assert.equal((await t.request({ method: 'GET', path: '/missing' })).status, 404)
  assert.equal(t.callCount('GET /seq'), 3)
  assert.equal(t.callCount(), 6)
})

test('throw routes make the transport throw', async () => {
  const t = createScriptedTransport({ routes: { 'GET /boom': { throw: true } } })
  await assert.rejects(() => t.request({ method: 'GET', path: '/boom' }))
})

test('credential headers are never recorded in clear', async () => {
  const t = createGithubTransport({})
  await t.request({ method: 'GET', path: '/x', headers: { Authorization: 'Bearer secret-value', Accept: 'json' } })
  const [call] = t.calls()
  assert.equal(call.request.headers.Authorization, '[REDACTED]')
  assert.equal(call.credential, true)
  assert.equal(call.request.headers.Accept, 'json')
  assert.equal(t.sawCredential(), true)
  assert.ok(!JSON.stringify(t.calls()).includes('secret-value'))
})

test('the GitHub client never sends a credential when env is not injected', async () => {
  const t = createGithubTransport({ 'GET /rate_limit': { status: 200, body: {} } })
  const gh = createGithubClient({ transport: t })
  const r = await gh.rateLimit()
  assert.equal(r.status, 'ok')
  assert.equal(t.sawCredential(), false)
  assert.equal(gh.token.present, false)
})

test('setRoute replaces a route and resets its counter', async () => {
  const t = createGithubTransport({ 'GET /x': [{ status: 500 }, { status: 200 }] })
  await t.request({ method: 'GET', path: '/x' })
  t.setRoute('GET /x', { status: 201 })
  assert.equal((await t.request({ method: 'GET', path: '/x' })).status, 201)
  assert.equal(t.callCount('GET /x'), 1)
})

test('key helpers for each transport', () => {
  assert.equal(githubKey({ method: 'GET', path: '/repos/a/b' }), 'GET /repos/a/b')
  assert.equal(githubKey({}), 'GET ')
  assert.equal(netlifyKey({ operation: 'get-deploy-for-site', params: { siteId: 's', deployId: 'd' } }), 'get-deploy-for-site s d')
  assert.equal(netlifyKey({ operation: 'get-projects' }), 'get-projects')
})

test('netlify transport drives the netlify client read path', async () => {
  const t = createNetlifyTransport({ 'get-project s1': { status: 200, body: { id: 's1' } } })
  const nf = createNetlifyClient({ transport: t })
  const r = await nf.getProject('s1')
  assert.equal(r.status, 'ok')
  assert.equal(r.action, 'preview_meta')
  assert.deepEqual(r.output, { id: 's1' })
})

test('openai transport defaults to an empty 200', async () => {
  const t = createOpenaiTransport()
  assert.equal((await t.request({ model: 'gpt-4o' })).status, 200)
})

test('network tripwire refuses and counts fetch calls, then restores', async () => {
  const target = { fetch: async () => 'real' }
  const tw = installNetworkTripwire(target)
  await assert.rejects(() => target.fetch('https://api.github.com'))
  assert.equal(tw.attempts(), 1)
  tw.restore()
  assert.equal(await target.fetch(), 'real')
})

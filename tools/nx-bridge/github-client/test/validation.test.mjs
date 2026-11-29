import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createGitHubClient } from '../src/client.mjs'
import { READ_ENDPOINTS } from '../src/resources/index.mjs'
import { vWorkflowId } from '../src/resources/params.mjs'
import { vContentPath, vOwner, vRef, vRepo } from '../src/validate.mjs'
import { FRAME9, assertEnvelopeShape, setup } from './helpers.mjs'

const GARBAGE = [undefined, null, 0, -1, 1.5, NaN, Infinity, '', ' ', 'x'.repeat(5000), [], [1, 2], () => {}, Symbol('s'), new Date(0), Object.create(null), { owner: {} }, { toString: () => { throw new Error('boom') } }]

describe('functions never throw on bad input', () => {
  test('every read endpoint returns a frozen envelope for every garbage parameter set', async () => {
    const { gh, server } = setup()
    for (const endpoint of READ_ENDPOINTS) {
      const [ns, method] = endpoint.name.split('.')
      for (const value of GARBAGE) {
        let res
        await assert.doesNotReject(async () => {
          res = await gh[ns][method](value)
        }, `${endpoint.name}(${String(typeof value)})`)
        assertEnvelopeShape(assert, res)
      }
      const poisoned = Object.fromEntries(endpoint.placeholders.map((p) => [p, { toString: () => { throw new Error('boom') } }]))
      const res = await gh[ns][method](poisoned)
      assertEnvelopeShape(assert, res)
    }
    const requiredOnly = READ_ENDPOINTS.filter((e) => e.placeholders.length === 0 && !e.requiresAuth)
    assert.ok(server.calls().length <= requiredOnly.length * (GARBAGE.length + 1))
  })

  test('the generic request, paginate and constructor survive garbage', async () => {
    const { gh } = setup()
    for (const value of GARBAGE) {
      assertEnvelopeShape(assert, await gh.request('GET', value, value))
      assertEnvelopeShape(assert, await gh.paginate(value, value, value))
    }
    for (const opts of GARBAGE) {
      const client = createGitHubClient(opts)
      assert.equal(client.operational, false)
      assertEnvelopeShape(assert, await client.repos.get(FRAME9))
    }
  })

  test('unknown parameters are rejected instead of silently widening a query', async () => {
    const { gh, server } = setup()
    const res = await gh.pulls.list({ ...FRAME9, stat: 'open' })
    assert.equal(res.reason, 'malformed_input')
    assert.deepEqual(res.receipt.payloadRedacted.error.detail.errors, [{ field: 'stat', message: 'is not a recognised parameter' }])
    assert.equal(server.calls().length, 0)
  })

  test('raw request rejects traversal, absolute URLs, query strings and bad query values', async () => {
    const { gh, server } = setup()
    for (const path of ['repos/x', '//evil.example/x', 'https://api.github.com/x', '/repos/../admin', '/repos/x?y=1', '/repos/x#f', '/a b', '/x/..']) {
      assert.equal((await gh.request('GET', path)).reason, 'malformed_input', path)
    }
    assert.equal((await gh.request('GET', '/rate_limit', { query: { a: { b: 1 } } })).reason, 'malformed_input')
    assert.equal((await gh.request('GET', '/rate_limit', { query: { 'Bad-Key': 1 } })).reason, 'malformed_input')
    assert.equal((await gh.request('GET', '/rate_limit', { extra: 1 })).reason, 'malformed_input')
    assert.equal(server.calls().length, 0)
  })

  test('validators accept real catalog names and reject unsafe ones', () => {
    for (const ok of ['antonioportfelli-boop', '3XTRINITY-CORPORATION-AND-SOFTWARE', 'a']) assert.equal(vOwner(ok).ok, true, ok)
    for (const bad of ['-lead', 'has space', 'a'.repeat(40), 'dot.ted', '']) assert.equal(vOwner(bad).ok, false, bad)
    for (const ok of ['FRAME.9', 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-', 'ETHER.-NET9', 'Frame-3.9-Main-Hub']) assert.equal(vRepo(ok).ok, true, ok)
    for (const bad of ['.', '..', 'x.git', 'a/b', '']) assert.equal(vRepo(bad).ok, false, bad)
    for (const ok of ['Forge.-9', 'main', 'feat/nx-bridge-github-client', 'dependabot/github_actions/Forge.-9/actions/setup-node-7', 'refs/heads/main']) assert.equal(vRef(ok).ok, true, ok)
    for (const bad of ['a..b', 'x y', 'a~1', 'a^', 'a:b', '/lead', 'trail/', 'a//b', '.hidden', 'x.lock', 'a@{1}', '@', 'end.', 'q?', 'st*r', 'br[ack']) assert.equal(vRef(bad).ok, false, bad)
    for (const ok of ['', 'README.md', '.github/workflows/ci.yml', 'docs']) assert.equal(vContentPath(ok).ok, true, ok)
    for (const bad of ['/abs', 'a/../b', 'a//b', './x', 'a\u0000b']) assert.equal(vContentPath(bad).ok, false, JSON.stringify(bad))
    assert.equal(vWorkflowId('ci.yml').ok, true)
    assert.equal(vWorkflowId(123).ok, true)
    assert.equal(vWorkflowId('ci.sh').ok, false)
  })

  test('validation errors name every failing field', async () => {
    const { gh } = setup()
    const res = await gh.commits.list({ owner: 'ok-owner', repo: '..', since: 'yesterday', per_page: 'many' })
    assert.equal(res.reason, 'malformed_input')
    const fields = res.receipt.payloadRedacted.error.detail.errors.map((e) => e.field).sort()
    assert.deepEqual(fields, ['per_page', 'repo', 'since'])
    assert.equal(res.receipt.repo, 'ok-owner/..')
  })
})

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createAuditLog } from '../_common/audit-log.mjs'
import { createGitHubClient } from '../src/client.mjs'
import { redactRequestHeaders } from '../src/headers.mjs'
import { createTokenResolver } from '../src/token.mjs'
import { FRAME9, TEST_TOKEN, fixedClock, observable, patShaped, setup } from './helpers.mjs'

const REPO_PATH = '/repos/antonioportfelli-boop/FRAME.9'

describe('no secret leakage', () => {
  test('receipts, envelopes and audit entries never contain the token across ok, error and deny paths', async () => {
    const { gh, server } = setup({ token: true })
    const results = []
    results.push(await gh.repos.get(FRAME9))
    results.push(await gh.repos.get(FRAME9))
    server.inject({ path: REPO_PATH, status: 404 })
    results.push(await gh.repos.get(FRAME9))
    server.inject({ path: REPO_PATH, status: 403 })
    results.push(await gh.repos.get(FRAME9))
    server.inject({ path: REPO_PATH, throws: true })
    results.push(await gh.repos.get(FRAME9))
    results.push(await gh.pulls.merge({ ...FRAME9, pull_number: 1 }))
    results.push(await gh.paginate(gh.branches.list, FRAME9))
    results.push(await gh.repos.get({ owner: '', repo: TEST_TOKEN }))
    const dump = observable(gh, ...results)
    assert.equal(dump.includes(TEST_TOKEN), false)
    assert.equal(server.calls().every((c) => c.headers.Authorization === `Bearer ${TEST_TOKEN}`), true, 'token did reach the transport')
  })

  test('audit hook redacts Authorization and records only the fingerprint', async () => {
    const { gh } = setup({ token: true })
    await gh.repos.get(FRAME9)
    const [entry] = gh.audit.entries()
    assert.equal(entry.kind, 'client_call')
    assert.equal(entry.actor, 'nx-bridge/github-client')
    assert.equal(entry.payloadRedacted.headers.Authorization, '[REDACTED]')
    assert.equal(entry.payloadRedacted.identity, gh.token.fingerprint)
    assert.equal(entry.payloadRedacted.endpoint, 'repos.get')
    assert.equal(gh.audit.verify().ok, true)
    const res = await gh.branches.list(FRAME9)
    assert.deepEqual(res.receipt.payloadRedacted.auth, { present: true, envName: 'GITHUB_TOKEN', fingerprint: gh.token.fingerprint })
  })

  test('audit kinds: client_call, error and deny; the chain verifies', async () => {
    const { gh, server } = setup({ token: true })
    await gh.repos.get(FRAME9)
    server.inject({ path: REPO_PATH, status: 422 })
    await gh.repos.get(FRAME9)
    await gh.repos.createRelease(FRAME9)
    assert.deepEqual(gh.audit.entries().map((e) => e.kind), ['client_call', 'error', 'deny'])
    const chain = gh.audit.verify()
    assert.equal(chain.ok, true)
    assert.equal(chain.length, 3)
  })

  test('an injected audit log or sink receives entries; a throwing sink does not break calls', async () => {
    const log = createAuditLog()
    const a = setup({ client: { audit: log } })
    await a.gh.repos.get(FRAME9)
    assert.equal(log.length(), 1)

    const entries = []
    const sink = { append: (e) => entries.push(e), list: () => entries.slice() }
    const b = setup({ client: { audit: sink } })
    await b.gh.repos.get(FRAME9)
    assert.equal(entries.length, 1)

    const failing = { append: () => { throw new Error('disk full') }, list: () => [] }
    const c = setup({ client: { audit: failing } })
    const res = await c.gh.repos.get(FRAME9)
    assert.equal(res.status, 'ok')
    assert.equal(c.gh.audit.failures(), 1)

    const off = setup({ client: { audit: false } })
    await off.gh.repos.get(FRAME9)
    assert.deepEqual(off.gh.audit.entries(), [])
  })

  test('token-shaped values in response bodies are redacted by pattern', async () => {
    const { gh, server } = setup()
    const pat = patShaped()
    server.inject({ path: REPO_PATH, status: 200, body: { description: `leaked ${pat} here`, nested: { auth: 'Bearer abc.def' } } })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.output.data.description, 'leaked [REDACTED] here')
    assert.equal(res.output.data.nested.auth, '[REDACTED]')
    assert.equal(JSON.stringify(res).includes(pat), false)
  })

  test('a server echoing the exact token in a body or error message is scrubbed', async () => {
    const { gh, server } = setup({ token: true })
    server.inject({ path: REPO_PATH, status: 200, body: { echo: `you sent ${TEST_TOKEN}`, [TEST_TOKEN]: 1 } })
    const ok = await gh.repos.get(FRAME9)
    assert.equal(JSON.stringify(ok).includes(TEST_TOKEN), false)
    assert.equal(ok.output.data.echo, 'you sent [REDACTED]')
    server.inject({ path: REPO_PATH, status: 422, body: { message: `bad ${TEST_TOKEN}` } })
    const bad = await gh.repos.get(FRAME9)
    assert.equal(JSON.stringify(bad).includes(TEST_TOKEN), false)
  })

  test('a transport error message containing the token is scrubbed', async () => {
    const gh = createGitHubClient({
      transport: { request: async ({ headers }) => { throw new Error(`refused ${headers.Authorization}`) } },
      env: { GITHUB_TOKEN: TEST_TOKEN },
      clock: fixedClock(),
    })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'transport_error')
    assert.equal(observable(gh, res).includes(TEST_TOKEN), false)
  })

  test('resolver exposes presence and fingerprint only', () => {
    const resolver = createTokenResolver({ env: { GITHUB_TOKEN: TEST_TOKEN } })
    assert.equal(resolver.state.present, true)
    assert.equal(JSON.stringify(resolver.state).includes(TEST_TOKEN), false)
    assert.equal(resolver.leaks({ a: [TEST_TOKEN] }), true)
    assert.deepEqual(resolver.scrub({ a: [TEST_TOKEN] }), { a: ['[REDACTED]'] })
    assert.deepEqual(redactRequestHeaders({ Authorization: 'Bearer x', Cookie: 'c', Accept: 'a' }), { Authorization: '[REDACTED]', Cookie: '[REDACTED]', Accept: 'a' })
  })
})

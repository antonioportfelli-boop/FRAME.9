import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createGitHubClient } from '../src/client.mjs'
import { FRAME9, NOW, TEST_TOKEN, assertEnvelopeShape, fixedClock, recordingSleep, setup } from './helpers.mjs'

const REPO_PATH = '/repos/antonioportfelli-boop/FRAME.9'

describe('headers and token resolver', () => {
  test('sends Accept, API version, User-Agent and Bearer token from GITHUB_TOKEN', async () => {
    const { gh, server } = setup({ token: true })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'ok')
    const [call] = server.calls()
    assert.equal(call.method, 'GET')
    assert.equal(call.path, REPO_PATH)
    assert.equal(call.headers.Accept, 'application/vnd.github+json')
    assert.equal(call.headers['X-GitHub-Api-Version'], '2022-11-28')
    assert.equal(call.headers['User-Agent'], 'nx-bridge-github-client/1.0.0')
    assert.equal(call.headers.Authorization, `Bearer ${TEST_TOKEN}`)
    assert.equal(call.hadSignal, true)
    assert.equal(call.timeoutMs, 10_000)
    assert.equal(gh.token.present, true)
    assert.equal(gh.token.name, 'GITHUB_TOKEN')
    assert.match(gh.token.fingerprint, /^[0-9a-f]{12}$/)
    assert.equal(Object.keys(gh.token).includes('token'), false, 'raw token is never exposed')
    assert.equal(JSON.stringify(gh).includes(TEST_TOKEN), false)
  })

  test('GH_TOKEN is used when GITHUB_TOKEN is absent; other env names are ignored', async () => {
    const clock = fixedClock()
    const viaGh = createGitHubClient({ transport: { request: async () => ({ status: 200, headers: {}, body: {} }) }, env: { GH_TOKEN: TEST_TOKEN }, clock })
    assert.equal(viaGh.token.name, 'GH_TOKEN')
    const ignored = createGitHubClient({ transport: { request: async () => ({ status: 200, headers: {}, body: {} }) }, env: { GITHUB_PAT: TEST_TOKEN, OPENAI_API_KEY: TEST_TOKEN }, clock })
    assert.equal(ignored.token.present, false)
    const restricted = createGitHubClient({ env: { GITHUB_TOKEN: TEST_TOKEN, GH_TOKEN: 'other-value' }, tokenEnvNames: ['GH_TOKEN', 'NOT_ALLOWED'], clock })
    assert.equal(restricted.token.name, 'GH_TOKEN')
  })

  test('a token containing whitespace is treated as absent and flagged invalid', async () => {
    const { server } = setup()
    const gh = createGitHubClient({ transport: server.transport, env: { GITHUB_TOKEN: 'two words' }, clock: fixedClock() })
    assert.equal(gh.token.present, false)
    assert.equal(gh.token.invalid, true)
    await gh.repos.get(FRAME9)
    assert.equal(server.calls()[0].headers.Authorization, undefined)
  })

  test('missing token: anonymous reads still work, requireToken fails closed before transport', async () => {
    const anon = setup()
    assert.equal((await anon.gh.repos.get(FRAME9)).status, 'ok')
    assert.equal(anon.server.calls()[0].headers.Authorization, undefined)

    const strict = setup({ client: { requireToken: true } })
    const res = await strict.gh.repos.get(FRAME9)
    assertEnvelopeShape(assert, res)
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'missing_token')
    assert.deepEqual(res.receipt.payloadRedacted.error.detail.envNames, ['GITHUB_TOKEN', 'GH_TOKEN'])
    assert.equal(strict.server.calls().length, 0)
  })

  test('no transport: every read fails closed with transport_forbidden, even with a token', async () => {
    const gh = createGitHubClient({ env: { GITHUB_TOKEN: TEST_TOKEN }, clock: fixedClock() })
    assert.equal(gh.config.transport, 'none')
    for (const res of [await gh.repos.get(FRAME9), await gh.rateLimit.get(), await gh.request('GET', '/rate_limit'), await gh.paginate(gh.branches.list, FRAME9)]) {
      assertEnvelopeShape(assert, res)
      assert.equal(res.status, 'fail_closed')
      assert.equal(res.reason, 'transport_forbidden')
    }
  })

  test('accept aliases are limited per endpoint and unsupported API versions are rejected', async () => {
    const { gh, server } = setup()
    const bad = await gh.repos.get({ ...FRAME9, accept: 'diff' })
    assert.equal(bad.reason, 'malformed_input')
    const raw = await gh.contents.get({ ...FRAME9, path: 'README.md', accept: 'raw' })
    assert.equal(server.calls().at(-1).headers.Accept, 'application/vnd.github.raw+json')
    assert.equal(typeof raw.output.data, 'string')
    const version = await gh.repos.get({ ...FRAME9, apiVersion: '2099-01-01' })
    assert.equal(version.reason, 'malformed_input')
    const client = createGitHubClient({ transport: server.transport, apiVersion: '1999-01-01', env: {} })
    assert.equal((await client.repos.get(FRAME9)).reason, 'malformed_input')
  })
})

describe('typed error map', () => {
  const cases = [
    [401, 'reject', 'http_401'],
    [404, 'reject', 'http_404'],
    [409, 'reject', 'http_409'],
    [422, 'reject', 'http_422'],
    [418, 'reject', 'http_unexpected'],
    [500, 'reject', 'http_5xx'],
    [301, 'reject', 'http_redirect'],
  ]
  for (const [status, expected, reason] of cases) {
    test(`HTTP ${status} → ${expected} / ${reason}`, async () => {
      const { gh, server } = setup()
      server.inject({ path: REPO_PATH, status, headers: status === 301 ? { location: 'https://api.github.com/repositories/1' } : {}, body: { message: `status ${status}` } })
      const res = await gh.repos.get(FRAME9)
      assertEnvelopeShape(assert, res)
      assert.equal(res.status, expected)
      assert.equal(res.reason, reason)
      assert.equal(res.receipt.payloadRedacted.error.httpStatus, status)
      assert.equal(res.receipt.payloadRedacted.error.attempts, 1)
      assert.equal(res.receipt.payloadRedacted.error.github.message, `status ${status}`)
      assert.equal(server.calls().length, 1)
      if (status === 301) assert.equal(res.receipt.payloadRedacted.error.detail.location, 'https://api.github.com/repositories/1')
    })
  }

  test('bad credentials from the server are a 401 reject', async () => {
    const { server } = setup()
    const gh = createGitHubClient({ transport: server.transport, env: { GITHUB_TOKEN: 'unregistered-value' }, clock: fixedClock(), sleep: recordingSleep() })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'http_401')
    assert.equal(res.receipt.payloadRedacted.error.github.message, 'Bad credentials')
  })

  test('HTTP 403 is attempted exactly once and fails closed with no retry', async () => {
    const { gh, server, sleep } = setup({ token: true })
    server.inject({ path: REPO_PATH, status: 403, times: 5, headers: { 'retry-after': '1' }, body: { message: 'Resource not accessible by integration' } })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'http_403')
    assert.equal(server.calls().length, 1)
    assert.deepEqual(sleep.waits, [])
    assert.equal(res.receipt.payloadRedacted.error.detail.policy, 'single_attempt_no_retry')
  })

  test('rate-limit exhaustion (403 with remaining 0) is not retried', async () => {
    const { gh, server, sleep } = setup({ fake: { rateLimit: { anonymous: 2 } } })
    assert.equal((await gh.repos.get(FRAME9)).status, 'ok')
    assert.equal((await gh.branches.list(FRAME9)).status, 'ok')
    const res = await gh.tags.list(FRAME9)
    assert.equal(res.reason, 'http_403')
    assert.equal(res.receipt.payloadRedacted.error.detail.rateLimit.remaining, 0)
    assert.equal(server.calls().length, 3)
    assert.deepEqual(sleep.waits, [])
  })
})

describe('retry policy', () => {
  test('429 honours Retry-After seconds, then succeeds', async () => {
    const { gh, server, sleep } = setup()
    server.inject({ path: REPO_PATH, status: 429, headers: { 'retry-after': '2' }, times: 2 })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'ok')
    assert.equal(res.output.attempts, 3)
    assert.deepEqual(sleep.waits, [2000, 2000])
    assert.equal(server.calls().length, 3)
    assert.deepEqual(res.receipt.payloadRedacted.response.waits.map((w) => w.source), ['retry-after', 'retry-after'])
  })

  test('429 retries are bounded by maxRetries and end in http_429', async () => {
    const { gh, server, sleep } = setup({ client: { retry: { maxRetries: 1 } } })
    server.inject({ path: REPO_PATH, status: 429, headers: { 'retry-after': '1' }, times: 10 })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'reject')
    assert.equal(res.reason, 'http_429')
    assert.equal(server.calls().length, 2)
    assert.deepEqual(sleep.waits, [1000])
    assert.equal(res.receipt.payloadRedacted.error.detail.giveUp, 'retries_exhausted')
  })

  test('a Retry-After above the cap gives up without sleeping', async () => {
    const { gh, server, sleep } = setup({ client: { retry: { maxRetryAfterMs: 5000 } } })
    server.inject({ path: REPO_PATH, status: 429, headers: { 'retry-after': '3600' } })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'http_429')
    assert.equal(res.receipt.payloadRedacted.error.detail.giveUp, 'retry_after_cap')
    assert.deepEqual(sleep.waits, [])
    assert.equal(server.calls().length, 1)
  })

  test('429 without Retry-After uses x-ratelimit-reset relative to the injected clock', async () => {
    const { gh, server, sleep } = setup()
    const reset = String(Math.floor(NOW / 1000) + 3)
    server.inject({ path: REPO_PATH, status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'ok')
    assert.deepEqual(sleep.waits, [3000])
  })

  test('HTTP-date Retry-After is parsed against the clock', async () => {
    const { gh, server, sleep } = setup()
    server.inject({ path: REPO_PATH, status: 429, headers: { 'retry-after': new Date(NOW + 4000).toUTCString() } })
    await gh.repos.get(FRAME9)
    assert.deepEqual(sleep.waits, [4000])
  })

  test('502/503/504 back off exponentially and stop after maxRetries', async () => {
    const { gh, server, sleep } = setup({ client: { retry: { maxRetries: 3, backoffBaseMs: 100 } } })
    server.inject({ path: REPO_PATH, status: 503, times: 10 })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'http_5xx')
    assert.deepEqual(sleep.waits, [100, 200, 400])
    assert.equal(server.calls().length, 4)
  })

  test('500 is not retried', async () => {
    const { gh, server, sleep } = setup()
    server.inject({ path: REPO_PATH, status: 500 })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'http_5xx')
    assert.deepEqual(sleep.waits, [])
  })
})

describe('transport failures', () => {
  test('timeout fails closed and aborts the transport signal', async () => {
    const { server } = setup()
    server.inject({ path: REPO_PATH, hang: true })
    const gh = createGitHubClient({ transport: server.transport, env: {}, timeoutMs: 25, clock: fixedClock() })
    const res = await gh.repos.get(FRAME9)
    assertEnvelopeShape(assert, res)
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'timeout')
    assert.equal(res.receipt.payloadRedacted.error.detail.timeoutMs, 25)
  })

  test('a throwing transport fails closed with transport_error', async () => {
    const { gh, server } = setup()
    server.inject({ path: REPO_PATH, throws: true })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'transport_error')
    assert.match(res.receipt.payloadRedacted.error.detail.message, /fake transport failure/)
  })

  test('malformed JSON body is a malformed_response reject', async () => {
    const { gh, server } = setup()
    server.inject({ path: REPO_PATH, status: 200, raw: '{"full_name": "antonioportfelli-boop/FRAME.9",' })
    const res = await gh.repos.get(FRAME9)
    assertEnvelopeShape(assert, res)
    assert.equal(res.status, 'reject')
    assert.equal(res.reason, 'malformed_response')
    assert.equal(res.receipt.payloadRedacted.error.detail.problem, 'body is not valid JSON')
  })

  test('JSON delivered as a string or bytes is parsed', async () => {
    const { gh, server } = setup()
    server.inject({ path: REPO_PATH, status: 200, raw: '{"full_name":"x/y"}' })
    assert.equal((await gh.repos.get(FRAME9)).output.data.full_name, 'x/y')
    server.inject({ path: REPO_PATH, response: { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"id":7}') } })
    assert.equal((await gh.repos.get(FRAME9)).output.data.id, 7)
  })

  test('responses without a numeric status are malformed_response', async () => {
    for (const response of [null, 'nope', { headers: {} }, { status: '200' }]) {
      const { gh, server } = setup()
      server.inject({ path: REPO_PATH, response })
      const res = await gh.repos.get(FRAME9)
      assert.equal(res.reason, 'malformed_response', JSON.stringify(response))
    }
  })
})

describe('ETag', () => {
  test('second identical GET sends If-None-Match and replays the cached body on 304', async () => {
    const { gh, server } = setup()
    const first = await gh.repos.get(FRAME9)
    const etag = first.output.etag
    assert.match(etag, /^"[0-9a-f]{32}"$/)
    const second = await gh.repos.get(FRAME9)
    assert.equal(server.calls()[1].headers['If-None-Match'], etag)
    assert.equal(second.status, 'ok')
    assert.equal(second.reason, 'not_modified')
    assert.equal(second.output.notModified, true)
    assert.equal(second.output.httpStatus, 304)
    assert.deepEqual(second.output.data, first.output.data)
    assert.equal(gh.etagStats().hits, 1)
    assert.equal(server.usage().used, 1, '304 is not charged against the rate limit')
  })

  test('useEtag:false and etag:false skip conditional requests', async () => {
    const { gh, server } = setup()
    await gh.repos.get(FRAME9)
    await gh.repos.get({ ...FRAME9, useEtag: false })
    assert.equal(server.calls()[1].headers['If-None-Match'], undefined)
    const off = setup({ client: { etag: false } })
    await off.gh.repos.get(FRAME9)
    await off.gh.repos.get(FRAME9)
    assert.equal(off.server.calls()[1].headers['If-None-Match'], undefined)
  })

  test('cache entries are separated by identity and query', async () => {
    const { gh, server } = setup()
    await gh.branches.list(FRAME9)
    await gh.branches.list({ ...FRAME9, protected: true })
    assert.equal(server.calls()[1].headers['If-None-Match'], undefined)
    const authed = createGitHubClient({ transport: server.transport, env: { GITHUB_TOKEN: 'someone-else' }, clock: fixedClock() })
    assert.equal(authed.etagStats().size, 0)
  })

  test('a 304 with no cached representation is malformed_response', async () => {
    const { gh, server } = setup()
    server.inject({ path: REPO_PATH, status: 304, body: null })
    const res = await gh.repos.get(FRAME9)
    assert.equal(res.reason, 'malformed_response')
  })

  test('LRU cache evicts the oldest entry', async () => {
    const { gh } = setup({ client: { etag: { maxEntries: 2 } } })
    await gh.repos.get(FRAME9)
    await gh.branches.list(FRAME9)
    await gh.tags.list(FRAME9)
    const stats = gh.etagStats()
    assert.equal(stats.size, 2)
    assert.equal(stats.evictions, 1)
  })
})

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { decodeFileContent, summariseDirectory } from '../src/content.mjs'
import { classifyStatus, extractGithubError } from '../src/errors.mjs'
import { createEtagCache, etagKey } from '../src/etag.mjs'
import { normaliseResponseHeaders, resolveAccept } from '../src/headers.mjs'
import { parseBody } from '../src/pipeline.mjs'
import { normaliseRef, receiptTypeFor } from '../src/receipts.mjs'
import { backoffDelay, decideRetry, normaliseRetryOptions, parseRateLimitReset, parseRetryAfter } from '../src/retry.mjs'
import { canonicalQuery, expandRoute, formatQueryString, routeParams } from '../src/route.mjs'
import { normaliseTimeout, withTimeout } from '../src/timeout.mjs'

describe('unit: retry', () => {
  test('parseRetryAfter handles seconds, dates, junk', () => {
    assert.equal(parseRetryAfter('5', 0), 5000)
    assert.equal(parseRetryAfter(' 0 ', 0), 0)
    assert.equal(parseRetryAfter('1.5', 0), null)
    assert.equal(parseRetryAfter('soon', 0), null)
    assert.equal(parseRetryAfter(undefined, 0), null)
    assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6000)
    assert.equal(parseRetryAfter(new Date(0).toUTCString(), 4_000), 0)
  })

  test('parseRateLimitReset only applies when remaining is 0', () => {
    assert.equal(parseRateLimitReset({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '10' }, 4000), 6000)
    assert.equal(parseRateLimitReset({ 'x-ratelimit-remaining': '3', 'x-ratelimit-reset': '10' }, 4000), null)
    assert.equal(parseRateLimitReset(null, 0), null)
  })

  test('options are clamped to hard limits; backoff is exponential and capped', () => {
    const opts = normaliseRetryOptions({ maxRetries: 99, maxRetryAfterMs: -1, backoffBaseMs: 100, backoffMaxMs: 300 })
    assert.equal(opts.maxRetries, 5)
    assert.equal(opts.maxRetryAfterMs, 60_000)
    assert.deepEqual([1, 2, 3, 4].map((n) => backoffDelay(n, opts)), [100, 200, 300, 300])
    assert.deepEqual({ ...normaliseRetryOptions('nope') }, { ...normaliseRetryOptions() })
  })

  test('decideRetry never retries 403 or 404', () => {
    const options = normaliseRetryOptions()
    for (const status of [403, 404, 401, 422]) {
      assert.equal(decideRetry({ status, headers: { 'retry-after': '1' }, attempt: 1, nowMs: 0, options }).retry, false)
    }
    assert.equal(decideRetry({ status: 429, headers: {}, attempt: 1, nowMs: 0, options }).source, 'backoff')
  })
})

describe('unit: errors, headers, route, receipts', () => {
  test('classifyStatus covers success, 304 and invalid statuses', () => {
    assert.equal(classifyStatus(204).reason, 'ok')
    assert.equal(classifyStatus(304).reason, 'not_modified')
    assert.equal(classifyStatus(99).reason, 'malformed_response')
    assert.equal(classifyStatus(NaN).reason, 'malformed_response')
    assert.equal(classifyStatus(503).retryable, true)
    assert.equal(classifyStatus(500).retryable, false)
  })

  test('extractGithubError clips and redacts', () => {
    const err = extractGithubError({ message: 'm'.repeat(800), errors: ['plain', { field: 'f', code: 'c', junk: 1 }, 7] })
    assert.equal(err.message.length, 501)
    assert.deepEqual(err.errors, [{ message: 'plain' }, { field: 'f', code: 'c' }, {}])
    assert.equal(extractGithubError('nope'), null)
    assert.equal(extractGithubError({}), null)
  })

  test('header helpers', () => {
    assert.equal(resolveAccept('raw'), 'application/vnd.github.raw+json')
    assert.equal(resolveAccept('text/html'), null)
    assert.equal(resolveAccept(5), null)
    assert.deepEqual(normaliseResponseHeaders(new Map([['ETag', '"x"'], ['Link', ['a', 'b']]])), { etag: '"x"', link: 'a, b' })
    assert.deepEqual(normaliseResponseHeaders('nope'), {})
  })

  test('route expansion encodes segments and reports missing params', () => {
    assert.deepEqual(routeParams('/repos/{owner}/{repo}/contents/{+path}'), ['owner', 'repo', 'path'])
    assert.equal(expandRoute('/repos/{owner}/{repo}/branches/{+branch}', { owner: 'o', repo: 'r', branch: 'feat/a b' }), '/repos/o/r/branches/feat/a%20b')
    assert.equal(expandRoute('/repos/{owner}/{repo}', { owner: 'o/x', repo: 'r' }), '/repos/o%2Fx/r')
    assert.equal(expandRoute('/repos/{owner}/{repo}', { owner: 'o' }), null)
    assert.equal(expandRoute('/repos/{owner}/{repo}/contents/{+path}', { owner: 'o', repo: 'r' }), '/repos/o/r/contents')
    assert.deepEqual(canonicalQuery({ b: 1, a: true, c: '', d: null }), { a: 'true', b: 1 })
    assert.equal(formatQueryString({ z: 1, a: 'x y' }), '?a=x+y&z=1')
  })

  test('receipt helpers', () => {
    assert.equal(receiptTypeFor('pulls', 'read'), 'github.pull_request')
    assert.equal(receiptTypeFor('actions', 'read'), 'github.workflow_run')
    assert.equal(receiptTypeFor('repos', 'read'), 'nx.heartbeat')
    assert.equal(receiptTypeFor('actions', 'deny'), 'nx.deny')
    assert.equal(normaliseRef('Forge.-9'), 'refs/heads/Forge.-9')
    assert.equal(normaliseRef('refs/tags/v1'), 'refs/tags/v1')
    assert.equal(normaliseRef('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'), '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed')
    assert.equal(normaliseRef(''), null)
  })
})

describe('unit: body, etag, timeout, content', () => {
  test('parseBody', () => {
    assert.deepEqual(parseBody('{"a":1}', { 'content-type': 'application/json' }, 'application/vnd.github+json'), { ok: true, value: { a: 1 } })
    assert.deepEqual(parseBody('diff --git', { 'content-type': 'text/x-diff' }, 'application/vnd.github.diff'), { ok: true, value: 'diff --git' })
    assert.equal(parseBody('{', {}, 'application/vnd.github+json').ok, false)
    assert.equal(parseBody(new Uint8Array([0xff, 0xfe]), {}, '').ok, false)
    assert.deepEqual(parseBody('   ', {}, ''), { ok: true, value: null })
    const cyclic = {}
    cyclic.self = cyclic
    assert.equal(parseBody(cyclic, {}, '').ok, false)
    assert.equal(parseBody(Symbol('x'), {}, '').ok, false)
  })

  test('etag cache keys include identity and reject bad etags', () => {
    const cache = createEtagCache({ maxEntries: 0 })
    assert.equal(cache.stats().limit, 256)
    const a = etagKey({ method: 'GET', path: '/x', query: {}, accept: 'j', identity: 'a' })
    const b = etagKey({ method: 'GET', path: '/x', query: {}, accept: 'j', identity: 'b' })
    assert.notEqual(a, b)
    assert.equal(cache.set(a, { etag: '', data: 1 }), false)
    assert.equal(cache.set(a, { etag: '"1"', data: 1 }), true)
    assert.equal(cache.get(a).data, 1)
    assert.equal(cache.get(b), null)
    assert.deepEqual({ ...cache.stats() }, { size: 1, limit: 256, hits: 1, misses: 1, stores: 1, evictions: 0 })
    assert.equal(cache.delete(a), true)
  })

  test('withTimeout resolves, rejects and times out without leaking timers', async () => {
    assert.deepEqual(await withTimeout(() => 1, 50), { timedOut: false, value: 1 })
    const err = await withTimeout(() => { throw new Error('x') }, 50)
    assert.equal(err.error.message, 'x')
    let aborted = false
    const slow = await withTimeout((signal) => new Promise(() => signal.addEventListener('abort', () => { aborted = true })), 10)
    assert.equal(slow.timedOut, true)
    assert.equal(aborted, true)
    assert.equal(normaliseTimeout(-5), 10_000)
    assert.equal(normaliseTimeout(10 ** 9), 120_000)
  })

  test('decodeFileContent and summariseDirectory', () => {
    assert.deepEqual(decodeFileContent({ type: 'file', encoding: 'base64', content: Buffer.from('héllo').toString('base64') }), { ok: true, text: 'héllo', bytes: 6 })
    assert.equal(decodeFileContent({ type: 'dir' }).ok, false)
    assert.equal(decodeFileContent({ type: 'file', encoding: 'none', content: '' }).problem, 'content not inlined (file too large)')
    assert.equal(decodeFileContent({ type: 'file', content: '!!!' }).ok, false)
    assert.equal(decodeFileContent(null).ok, false)
    assert.deepEqual(summariseDirectory([{ type: 'file', name: 'b' }, { type: 'dir', name: 'a' }, null]), { file: 1, dir: 1, symlink: 0, submodule: 0, other: 1, names: ['a', 'b'] })
  })
})

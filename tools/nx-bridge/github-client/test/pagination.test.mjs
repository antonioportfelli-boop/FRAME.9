import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { formatLinkHeader, paginationSummary, parseLinkHeader, parseLinkTarget } from '../src/link.mjs'
import { FRAME9, ORG, assertEnvelopeShape, setup } from './helpers.mjs'

const BASE = 'https://api.github.com/repos/o/r/pulls'

describe('Link header parser', () => {
  test('parses next/last/first/prev with page and per_page', () => {
    const header = `<${BASE}?state=all&per_page=5&page=3>; rel="next", <${BASE}?state=all&per_page=5&page=9>; rel="last", <${BASE}?state=all&per_page=5&page=1>; rel="first", <${BASE}?state=all&per_page=5&page=1>; rel="prev"`
    const { links } = parseLinkHeader(header)
    assert.equal(links.next.page, 3)
    assert.equal(links.next.perPage, 5)
    assert.equal(links.next.path, '/repos/o/r/pulls')
    assert.equal(links.next.query.state, 'all')
    assert.equal(links.last.page, 9)
    assert.equal(links.first.page, 1)
    assert.equal(links.prev.page, 1)
  })

  test('handles commas inside URLs, unquoted rels, multiple rels and extra params', () => {
    const header = `<${BASE}?labels=a,b&page=2>; rel=next; title="x, y", <${BASE}?page=4>; rel="last alternate"`
    const { links, other } = parseLinkHeader(header)
    assert.equal(links.next.page, 2)
    assert.equal(links.next.query.labels, 'a,b')
    assert.equal(links.last.page, 4)
    assert.equal(other.alternate.page, 4)
  })

  test('ignores foreign hosts, credentials in URLs, garbage and non-strings without throwing', () => {
    assert.deepEqual(parseLinkHeader('<https://evil.example/repos/o/r?page=2>; rel="next"').links, {})
    assert.deepEqual(parseLinkHeader('<https://user:pw@api.github.com/x?page=2>; rel="next"').links, {})
    for (const junk of [undefined, null, 42, {}, '', 'nonsense', '<>; rel="next"', '<not a url>; rel=next', 'x'.repeat(20_000)]) {
      assert.deepEqual(parseLinkHeader(junk).links, {}, String(junk).slice(0, 20))
    }
    assert.equal(parseLinkTarget(`${BASE}?page=0`).page, null)
    assert.equal(parseLinkTarget(`${BASE}?page=abc`).page, null)
  })

  test('formatLinkHeader round-trips through parseLinkHeader', () => {
    const header = formatLinkHeader('/repos/o/r/pulls', { page: 2, perPage: 10, lastPage: 5, query: { state: 'open', page: 2, per_page: 10 } })
    const summary = paginationSummary(header, { page: 2, perPage: 10 })
    assert.deepEqual({ ...summary }, { page: 2, perPage: 10, next: 3, prev: 1, first: 1, last: 5, hasNext: true })
    assert.equal(formatLinkHeader('/x', { page: 1, perPage: 10, lastPage: 1 }), '')
  })
})

describe('page/per_page and paginate()', () => {
  test('single page call exposes the pagination summary from the Link header', async () => {
    const { gh, server } = setup()
    const res = await gh.repos.listForOrg({ org: ORG, per_page: 3, page: 2 })
    assert.equal(res.status, 'ok')
    assert.equal(res.output.data.length, 3)
    assert.equal(res.output.pagination.page, 2)
    assert.equal(res.output.pagination.perPage, 3)
    assert.equal(res.output.pagination.next, 3)
    assert.equal(res.output.pagination.prev, 1)
    assert.equal(res.output.pagination.last, 3)
    assert.deepEqual(server.calls()[0].query, { page: '2', per_page: '3' })
  })

  test('default per_page is 30 and configurable on the client', async () => {
    const a = setup()
    await a.gh.pulls.list(FRAME9)
    assert.equal(a.server.calls()[0].query.per_page, '30')
    const b = setup({ client: { perPage: 7 } })
    await b.gh.pulls.list(FRAME9)
    assert.equal(b.server.calls()[0].query.per_page, '7')
  })

  test('paginate follows rel="next" to the end and concatenates items', async () => {
    const { gh, server } = setup()
    const res = await gh.paginate(gh.issues.listForRepo, { ...FRAME9, state: 'all', per_page: 10 })
    assertEnvelopeShape(assert, res)
    assert.equal(res.status, 'ok')
    assert.equal(res.reason, 'ok')
    assert.equal(res.output.count, 54)
    assert.equal(res.output.pages, 6)
    assert.equal(res.output.truncated, false)
    assert.equal(res.output.stopReason, 'last_page')
    assert.deepEqual(server.calls().map((c) => c.query.page), ['1', '2', '3', '4', '5', '6'])
    assert.equal(new Set(res.output.data.map((i) => i.number)).size, 54)
    assert.equal(res.receipt.payloadRedacted.pageReceipts.length, 6)
  })

  test('paginate unwraps itemsKey responses and keeps total_count', async () => {
    const { gh } = setup()
    const res = await gh.paginate('actions.listWorkflowRunsForRepo', { ...FRAME9, per_page: 5 })
    assert.equal(res.status, 'ok')
    assert.equal(res.output.count, res.output.totalCount)
    assert.ok(res.output.data.every((r) => typeof r.run_number === 'number'))
  })

  test('paginate stops at maxPages and maxItems with pagination_truncated', async () => {
    const { gh } = setup()
    const pages = await gh.paginate(gh.issues.listForRepo, { ...FRAME9, state: 'all', per_page: 5 }, { maxPages: 2 })
    assert.equal(pages.reason, 'pagination_truncated')
    assert.equal(pages.output.stopReason, 'max_pages')
    assert.equal(pages.output.count, 10)
    const items = await gh.paginate(gh.issues.listForRepo, { ...FRAME9, state: 'all', per_page: 5 }, { maxItems: 7 })
    assert.equal(items.output.stopReason, 'max_items')
    assert.equal(items.output.count, 7)
  })

  test('paginate refuses Link targets on another path and non-advancing pages', async () => {
    const { gh, server } = setup()
    server.inject({ path: '/repos/antonioportfelli-boop/FRAME.9/tags', status: 200, headers: { link: '<https://api.github.com/repos/other/repo/tags?page=2>; rel="next"' }, body: [{ name: 'v1' }] })
    const foreign = await gh.paginate(gh.tags.list, FRAME9)
    assert.equal(foreign.output.stopReason, 'link_rejected')
    assert.equal(server.calls().length, 1)
    server.inject({ path: '/repos/antonioportfelli-boop/FRAME.9/labels', status: 200, headers: { link: '<https://api.github.com/repos/antonioportfelli-boop/FRAME.9/labels?page=1>; rel="next"' }, body: [{ name: 'x' }] })
    const loop = await gh.paginate(gh.issues.listLabelsForRepo, FRAME9)
    assert.equal(loop.output.stopReason, 'link_not_advancing')
  })

  test('paginate surfaces the failing page envelope', async () => {
    const { gh, server } = setup()
    server.inject({ path: '/repos/antonioportfelli-boop/FRAME.9/issues', status: 404 })
    const res = await gh.paginate(gh.issues.listForRepo, FRAME9)
    assert.equal(res.reason, 'http_404')
  })

  test('paginate rejects non-paginated and unknown endpoints', async () => {
    const { gh, server } = setup()
    assert.equal((await gh.paginate(gh.repos.get, FRAME9)).reason, 'malformed_input')
    assert.equal((await gh.paginate('repos.nope', FRAME9)).reason, 'malformed_input')
    assert.equal((await gh.paginate(() => {}, FRAME9)).reason, 'malformed_input')
    assert.equal((await gh.paginate(gh.pulls.merge, FRAME9)).reason, 'malformed_input')
    assert.equal(server.calls().length, 0)
  })

  test('per_page above 100 and page 0 are rejected locally', async () => {
    const { gh, server } = setup()
    assert.equal((await gh.pulls.list({ ...FRAME9, per_page: 101 })).reason, 'malformed_input')
    assert.equal((await gh.pulls.list({ ...FRAME9, page: 0 })).reason, 'malformed_input')
    assert.equal(server.calls().length, 0)
  })
})

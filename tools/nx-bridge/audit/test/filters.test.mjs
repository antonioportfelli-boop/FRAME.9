import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeFilter, matchesFilter, paginate, encodeCursor, decodeCursor, PAGE_DEFAULTS } from '../src/filters.mjs'
import { FILTER_REASONS as F, QUERY_REASONS as Q } from '../src/reason-codes.mjs'
import { makeService, seedEntries } from './fixtures/builders.mjs'

const ACTORS = ['steel-kernel', 'ci-bot', 'webhook-ingress']
const list = Array.from({ length: 30 }, (_, i) => ({
  seq: i + 1,
  ts: new Date(Date.UTC(2026, 10, 29, 4, 0, i)).toISOString(),
  actor: ACTORS[i % 3],
  kind: i % 5 === 0 ? 'mock' : 'client_call',
  requestId: `req-${i + 1}`,
  repo: 'antonioportfelli-boop/FRAME.9',
  siteId: null,
}))
const nf = (o) => {
  const r = normalizeFilter(o)
  assert.equal(r.ok, true, JSON.stringify(r.reasons))
  return r.filter
}

test('defaults: limit 50, asc, no bounds, frozen', () => {
  const f = nf({})
  assert.equal(f.limit, PAGE_DEFAULTS.limit)
  assert.equal(f.order, 'asc')
  assert.equal(f.since, null)
  assert.equal(f.until, null)
  assert.equal(f.actors, null)
  assert.equal(f.ast, null)
  assert.ok(Object.isFrozen(f))
  assert.match(f.digest, /^[0-9a-f]{64}$/)
})

test('time range: since inclusive, until exclusive, ISO or epoch ms or Date', () => {
  const since = '2026-11-29T04:00:05.000Z'
  const until = Date.parse('2026-11-29T04:00:10.000Z')
  const f = nf({ since, until })
  const got = list.filter((e) => matchesFilter(e, f)).map((e) => e.seq)
  assert.deepEqual(got, [6, 7, 8, 9, 10])
  const f2 = nf({ since: new Date(since), until: new Date(until) })
  assert.equal(f2.digest, f.digest)
})

test('time validation reasons', () => {
  assert.deepEqual([...normalizeFilter({ since: 'yesterday-ish' }).reasons], [F.timeInvalid])
  assert.deepEqual([...normalizeFilter({ until: NaN }).reasons], [F.timeInvalid])
  assert.deepEqual([...normalizeFilter({ since: {} }).reasons], [F.timeInvalid])
  assert.deepEqual([...normalizeFilter({ since: 10, until: 5 }).reasons], [F.rangeInverted])
  assert.equal(normalizeFilter({ since: 5, until: 5 }).ok, true)
})

test('actor filter: single, list (deduped, order-insensitive digest), invalid', () => {
  const one = nf({ actor: 'ci-bot' })
  assert.deepEqual(
    list.filter((e) => matchesFilter(e, one)).map((e) => e.seq).slice(0, 3),
    [2, 5, 8],
  )
  const a = nf({ actor: ['ci-bot', 'steel-kernel', 'ci-bot'] })
  const b = nf({ actor: ['steel-kernel', 'ci-bot'] })
  assert.equal(a.digest, b.digest)
  assert.deepEqual([...a.actors], ['ci-bot', 'steel-kernel'])
  for (const bad of [[], [''], ['has space'], 42, Array(65).fill('a')]) {
    assert.deepEqual([...normalizeFilter({ actor: bad }).reasons], [F.actorInvalid], JSON.stringify(bad))
  }
})

test('limit and order validation', () => {
  for (const bad of [0, -1, 501, 1.5, '10']) assert.deepEqual([...normalizeFilter({ limit: bad }).reasons], [F.limitInvalid])
  assert.equal(nf({ limit: 500 }).limit, 500)
  assert.deepEqual([...normalizeFilter({ order: 'random' }).reasons], [F.orderInvalid])
})

test('query errors surface their own reason codes; multiple reasons are combined', () => {
  assert.deepEqual([...normalizeFilter({ query: 'kind:' }).reasons], [Q.invalidValue])
  const r = normalizeFilter({ query: 'nope:x', limit: 0, order: 'up' })
  assert.deepEqual([...r.reasons], [F.limitInvalid, F.orderInvalid, Q.unknownField])
})

test('limit does not change the filter digest; query/time/actor/order do', () => {
  const base = nf({ query: 'kind:mock' })
  assert.equal(nf({ query: 'kind:mock', limit: 3 }).digest, base.digest)
  assert.equal(nf({ query: 'KIND:mock' }).digest, base.digest)
  assert.notEqual(nf({ query: 'kind:deny' }).digest, base.digest)
  assert.notEqual(nf({ query: 'kind:mock', order: 'desc' }).digest, base.digest)
  assert.notEqual(nf({ query: 'kind:mock', since: 0 }).digest, base.digest)
  assert.notEqual(nf({ query: 'kind:mock', actor: 'ci-bot' }).digest, base.digest)
})

test('paginate walks every match exactly once, ascending', () => {
  const f = nf({ limit: 7 })
  const seen = []
  let cursor = null
  let pages = 0
  do {
    const p = paginate(list, f, cursor)
    assert.equal(p.ok, true)
    seen.push(...p.items.map((e) => e.seq))
    cursor = p.nextCursor
    pages++
  } while (cursor)
  assert.deepEqual(seen, list.map((e) => e.seq))
  assert.equal(pages, 5)
})

test('paginate descending with a query', () => {
  const f = nf({ limit: 2, order: 'desc', query: 'kind:mock' })
  const p1 = paginate(list, f)
  assert.deepEqual(p1.items.map((e) => e.seq), [26, 21])
  const p2 = paginate(list, f, p1.nextCursor)
  assert.deepEqual(p2.items.map((e) => e.seq), [16, 11])
  const p3 = paginate(list, f, p2.nextCursor)
  assert.deepEqual(p3.items.map((e) => e.seq), [6, 1])
  assert.equal(p3.nextCursor, null)
})

test('exact page boundary does not emit a dangling cursor', () => {
  const f = nf({ limit: 10 })
  const p = paginate(list.slice(0, 10), f)
  assert.equal(p.items.length, 10)
  assert.equal(p.nextCursor, null)
})

test('cursor is opaque base64url, bound to its filter, and validated', () => {
  const f = nf({ query: 'kind:client_call', limit: 3 })
  const c = encodeCursor(9, f)
  assert.match(c, /^[A-Za-z0-9_-]+$/)
  assert.deepEqual({ ...decodeCursor(c, f) }, { ok: true, seq: 9, reason: 'ok' })
  const other = nf({ query: 'kind:mock', limit: 3 })
  assert.equal(decodeCursor(c, other).reason, F.cursorMismatch)
  assert.equal(decodeCursor(c, nf({ query: 'kind:client_call', order: 'desc' })).reason, F.cursorMismatch)
  for (const bad of ['', '!!!', 'a'.repeat(600), 42, Buffer.from('{"v":2,"s":1}').toString('base64url'), Buffer.from('not json').toString('base64url'), Buffer.from('{"v":1,"s":-4,"f":"x"}').toString('base64url')]) {
    assert.equal(decodeCursor(bad, f).reason, F.cursorInvalid, String(bad))
  }
  const p = paginate(list, f, 'garbage!')
  assert.equal(p.ok, false)
  assert.deepEqual([...p.reasons], [F.cursorInvalid])
})

test('corrupt placeholders and non-arrays are skipped safely', () => {
  const f = nf({})
  const p = paginate([{ corrupt: true }, list[0], null, list[1]], f)
  assert.deepEqual(p.items.map((e) => e.seq), [1, 2])
  assert.deepEqual([...paginate('nope', f).items], [])
  assert.equal(matchesFilter(null, f), false)
})

test('service query: filters + query + cursor, end to end', async () => {
  const service = makeService()
  await seedEntries(service, 24)
  const first = await service.query('repo:antonioportfelli-boop/FRAME.9 AND NOT actor:ci-bot', { limit: 4 })
  assert.equal(first.status, 'ok')
  assert.equal(first.output.entries.length, 4)
  const all = []
  let cursor = null
  do {
    const r = await service.query('repo:antonioportfelli-boop/FRAME.9 AND NOT actor:ci-bot', { limit: 4, cursor })
    all.push(...r.output.entries.map((e) => e.seq))
    cursor = r.output.nextCursor
  } while (cursor)
  assert.deepEqual(all, [1, 3, 7, 9, 13, 15, 19, 21])
  const ranged = await service.page({ since: '2026-11-29T04:00:05.000Z', until: '2026-11-29T04:00:08.000Z' })
  assert.deepEqual(ranged.output.entries.map((e) => e.seq), [6, 7, 8])
  const bad = await service.query('kind:', {})
  assert.equal(bad.status, 'reject')
  assert.equal(bad.reason, 'malformed_input')
  assert.deepEqual(bad.output.reasons, [Q.invalidValue])
  const mismatch = await service.query('kind:mock', { cursor: first.output.nextCursor })
  assert.deepEqual(mismatch.output.reasons, [F.cursorMismatch])
})

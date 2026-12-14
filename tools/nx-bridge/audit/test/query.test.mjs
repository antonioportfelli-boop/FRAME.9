import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileQuery, evaluate, queryToString, tokenize, runQuery, QUERY_FIELDS, QUERY_LIMITS } from '../src/query.mjs'
import { QUERY_REASONS as Q } from '../src/reason-codes.mjs'

const E = (o) => ({ seq: 1, kind: 'client_call', actor: 'steel-kernel', requestId: 'req-1', repo: 'antonioportfelli-boop/FRAME.9', siteId: null, ...o })
const entries = [
  E({ seq: 1 }),
  E({ seq: 2, kind: 'webhook', actor: 'webhook-ingress', requestId: 'req-2', siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942', repo: null }),
  E({ seq: 3, kind: 'deny', actor: 'policy', requestId: 'req-3' }),
  E({ seq: 4, kind: 'mock', actor: 'openai-adapter', requestId: 'req-40', repo: null }),
  E({ seq: 5, kind: 'error', actor: 'ci-bot', requestId: 'other-5', repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA' }),
]
const seqs = (q) => runQuery(q, entries).entries.map((e) => e.seq)

test('fields are exactly kind, actor, requestId, repo, siteId', () => {
  assert.deepEqual([...QUERY_FIELDS], ['kind', 'actor', 'requestId', 'repo', 'siteId'])
})

test('single terms per field', () => {
  assert.deepEqual(seqs('kind:webhook'), [2])
  assert.deepEqual(seqs('actor:policy'), [3])
  assert.deepEqual(seqs('requestId:req-40'), [4])
  assert.deepEqual(seqs('repo:antonioportfelli-boop/FRAME.9'), [1, 3])
  assert.deepEqual(seqs('siteId:1082c1a5-9e71-43ca-a70d-cf4c1c30c942'), [2])
})

test('AND, OR, implicit AND and precedence (AND binds tighter than OR)', () => {
  assert.deepEqual(seqs('kind:deny AND actor:policy'), [3])
  assert.deepEqual(seqs('kind:deny actor:policy'), [3])
  assert.deepEqual(seqs('kind:deny OR kind:mock'), [3, 4])
  assert.deepEqual(seqs('kind:client_call OR kind:deny AND actor:nobody'), [1])
  assert.deepEqual(seqs('(kind:client_call OR kind:deny) AND actor:policy'), [3])
})

test('NOT, ! and nested parentheses', () => {
  assert.deepEqual(seqs('NOT kind:client_call'), [2, 3, 4, 5])
  assert.deepEqual(seqs('!kind:client_call && !kind:error'), [2, 3, 4])
  assert.deepEqual(seqs('((kind:mock) || (kind:error AND (actor:ci-bot)))'), [4, 5])
  assert.deepEqual(seqs('NOT NOT kind:mock'), [4])
})

test('keywords and field names are case-insensitive; values are case-sensitive', () => {
  assert.deepEqual(seqs('KIND:mock or Kind:deny'), [3, 4])
  assert.deepEqual(seqs('requestid:req-2'), [2])
  assert.deepEqual(seqs('SITEID:1082c1a5-9e71-43ca-a70d-cf4c1c30c942'), [2])
  assert.deepEqual(seqs('actor:Policy'), [])
})

test('prefix wildcard and quoted values', () => {
  assert.deepEqual(seqs('requestId:req-*'), [1, 2, 3, 4])
  assert.deepEqual(seqs('requestId:req-4*'), [4])
  assert.deepEqual(seqs('repo:3XTRINITY-CORPORATION-AND-SOFTWARE/*'), [5])
  assert.deepEqual(seqs('actor:"steel-kernel"'), [1])
  assert.deepEqual(seqs('kind:*'), [1, 2, 3, 4, 5])
})

test('null / missing fields never match a term', () => {
  assert.deepEqual(seqs('siteId:*'), [2])
  assert.deepEqual(seqs('NOT siteId:*'), [1, 3, 4, 5])
})

test('canonical form is stable across spacing, casing and aliases', () => {
  const a = compileQuery('kind:mock  or   kind:deny and actor:policy')
  const b = compileQuery('KIND:mock || (kind:deny && actor:policy)')
  assert.equal(a.canonical, b.canonical)
  assert.equal(a.canonical, '(kind:mock OR (kind:deny AND actor:policy))')
  assert.equal(compileQuery('NOT actor:"x y"').ok, false)
  assert.equal(queryToString(null), '')
})

test('canonical form round-trips through the parser', () => {
  for (const q of ['kind:mock', 'NOT (kind:mock OR kind:deny)', 'requestId:req-* AND repo:a/b', '(actor:a OR actor:b) AND NOT siteId:*']) {
    const once = compileQuery(q)
    const twice = compileQuery(once.canonical)
    assert.equal(twice.ok, true, q)
    assert.equal(twice.canonical, once.canonical, q)
    for (const e of entries) assert.equal(evaluate(twice.ast, e), evaluate(once.ast, e), `${q} @ ${e.seq}`)
  }
})

test('error reasons and positions', () => {
  const cases = [
    [42, Q.notString, -1],
    ['', Q.empty, 0],
    ['   ', Q.empty, 0],
    ['kind:bogus', Q.invalidValue, 5],
    ['color:red', Q.unknownField, 0],
    ['(kind:mock', Q.unbalancedParens, 10],
    ['kind:mock)', Q.unbalancedParens, 9],
    [')', Q.unbalancedParens, 0],
    ['actor:"open', Q.unterminatedString, 6],
    ['AND kind:mock', Q.unexpectedToken, 0],
    ['kind:mock OR', Q.unexpectedToken, 12],
    ['kind:mock $', Q.unexpectedToken, 10],
    ['bareword', Q.unexpectedToken, 0],
    ['actor:', Q.invalidValue, 6],
    ['actor:a;b', Q.invalidValue, 6],
  ]
  for (const [src, reason, position] of cases) {
    const r = compileQuery(src)
    assert.equal(r.ok, false, String(src))
    assert.deepEqual([...r.reasons], [reason], String(src))
    assert.equal(r.position, position, String(src))
  }
})

test('limits: length, depth and term count', () => {
  assert.deepEqual([...compileQuery('x'.repeat(QUERY_LIMITS.maxLength + 1)).reasons], [Q.tooLong])
  const deep = `${'('.repeat(40)}kind:mock${')'.repeat(40)}`
  assert.deepEqual([...compileQuery(deep).reasons], [Q.tooDeep])
  const nots = `${'NOT '.repeat(40)}kind:mock`
  assert.deepEqual([...compileQuery(nots).reasons], [Q.tooDeep])
  const many = Array.from({ length: QUERY_LIMITS.maxTerms + 1 }, (_, i) => `actor:a${i}`).join(' OR ')
  assert.deepEqual([...compileQuery(many).reasons], [Q.tooManyTerms])
  const okMany = Array.from({ length: QUERY_LIMITS.maxTerms }, (_, i) => `actor:a${i}`).join(' OR ')
  assert.equal(compileQuery(okMany).ok, true)
  assert.equal(compileQuery(`actor:${'v'.repeat(QUERY_LIMITS.maxValueLength + 1)}`).ok, false)
})

test('hostile input is treated as data: no regex injection, no prototype access', () => {
  assert.deepEqual(seqs('actor:.*'), [])
  assert.deepEqual(seqs('requestId:req-.*'), [])
  assert.equal(compileQuery('__proto__:x').ok, false)
  assert.equal(compileQuery('constructor:x').ok, false)
  assert.equal(evaluate({ type: 'mystery' }, entries[0]), false)
  assert.equal(evaluate(null, entries[0]), true)
})

test('tokenize exposes positions and handles escapes in quoted values', () => {
  const t = tokenize('actor:"a\\"b" && (kind:mock)')
  assert.equal(t.ok, true)
  assert.deepEqual(
    t.tokens.map((x) => x.type),
    ['term', 'and', 'lparen', 'term', 'rparen'],
  )
  assert.equal(t.tokens[0].value, 'a"b')
  assert.equal(t.tokens[2].pos, 16)
})

test('runQuery on bad query or bad list', () => {
  const bad = runQuery('kind:', entries)
  assert.equal(bad.ok, false)
  assert.deepEqual([...bad.entries], [])
  assert.deepEqual([...runQuery('kind:mock', null).entries], [])
})

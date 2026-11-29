import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_LIMIT, MAX_LIMIT, facet, formatQuery, parseQuery, relevance, searchRecords, searchableText, tokenize } from '../src/query.mjs'
import { surveyState } from './helpers.mjs'

const state = surveyState()
const ids = (res) => res.items.map((r) => r.id)

test('tokenize handles quotes and whitespace', () => {
  assert.deepEqual(tokenize('  a  "b c"  d:"e f" ').tokens.map((t) => t.text), ['a', 'b c', 'd:e f'])
  assert.equal(tokenize('"open').ok, false)
  assert.deepEqual(tokenize('').tokens, [])
})

test('empty query returns every record ordered by id', () => {
  const res = searchRecords(state, '')
  assert.equal(res.ok, true)
  assert.equal(res.total, 23)
  assert.deepEqual(ids(res), [...ids(res)].sort())
})

test('kind filter and OR semantics for repeated keys', () => {
  assert.equal(searchRecords(state, 'kind:repo').total, 13)
  assert.equal(searchRecords(state, 'kind:site').total, 3)
  assert.equal(searchRecords(state, 'kind:site kind:model').total, 7)
  assert.equal(searchRecords(state, 'kind:site,model').total, 7)
})

test('owner, wave and policy filters', () => {
  assert.equal(searchRecords(state, 'owner:antonioportfelli-boop').total, 5)
  assert.equal(searchRecords(state, 'owner:3XTRINITY-CORPORATION-AND-SOFTWARE').total, 8)
  assert.deepEqual(ids(searchRecords(state, 'wave:in_wave')), [
    'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK',
    'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA',
    'repo:antonioportfelli-boop/FRAME.9',
  ])
  assert.deepEqual(ids(searchRecords(state, 'policy:do-not-target')), [
    'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
    'repo:antonioportfelli-boop/KRATT-PRIME',
  ])
})

test('negated filters exclude', () => {
  const res = searchRecords(state, 'kind:repo -wave:out_of_wave')
  assert.equal(res.total, 5)
  assert.ok(res.items.every((r) => r.wave !== 'out_of_wave'))
  assert.equal(searchRecords(state, 'kind:repo -owner:antonioportfelli-boop').total, 8)
})

test('site filters: sso, state, role, site', () => {
  assert.deepEqual(searchRecords(state, 'sso:true').items.map((s) => s.name), ['architect-3xtrinity'])
  assert.equal(searchRecords(state, 'sso:false').total, 2)
  assert.equal(searchRecords(state, 'state:ready').total, 3)
  assert.deepEqual(searchRecords(state, 'role:product').items.map((s) => s.name), ['apex-offer-desk'])
  assert.deepEqual(searchRecords(state, 'site:kratt-fabric').items.map((s) => s.name), ['kratt-fabric'])
})

test('binding filters: deploy, site, model, repo, type', () => {
  assert.deepEqual(searchRecords(state, 'deploy:preview-only').items.map((b) => b.slug), ['apex-offer-desk-site'])
  assert.deepEqual(searchRecords(state, 'kind:binding site:f07f0144-9ba2-40b2-a151-840932c4142f').items.map((b) => b.slug), ['apex-offer-desk-site'])
  assert.deepEqual(searchRecords(state, 'kind:binding model:gpt-4o-mini').items.map((b) => b.slug), ['frame9-mock-model'])
  assert.deepEqual(
    searchRecords(state, 'kind:binding repo:antonioportfelli-boop/FRAME.9').items.map((b) => b.slug),
    ['frame9-mock-model', 'frame9-no-deploy'],
  )
  assert.equal(searchRecords(state, 'type:repo_model').total, 1)
  assert.equal(searchRecords(state, 'type:org').total, 8)
})

test('model filters: tier and capability', () => {
  assert.deepEqual(searchRecords(state, 'tier:reasoning').items.map((m) => m.modelId), ['o4-mini'])
  assert.deepEqual(searchRecords(state, 'capability:vision').items.map((m) => m.modelId), ['gpt-4o'])
  assert.equal(searchRecords(state, 'capability:tools').total, 4)
})

test('has: and fork: filters', () => {
  assert.equal(searchRecords(state, 'has:worktarget').total, 4)
  assert.equal(searchRecords(state, 'has:sha').total, 5)
  assert.equal(searchRecords(state, 'kind:binding has:site').total, 1)
  assert.equal(searchRecords(state, 'has:parent').total, 1)
  assert.equal(searchRecords(state, 'has:unicorns').total, 0)
  assert.deepEqual(ids(searchRecords(state, 'fork:true')), ['repo:antonioportfelli-boop/KRATT-PRIME'])
})

test('tag filter', () => {
  assert.deepEqual(
    ids(searchRecords(state, 'tag:apex')).sort(),
    ['binding:apex-offer-desk-site', 'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK', 'site:f07f0144-9ba2-40b2-a151-840932c4142f'].sort(),
  )
})

test('free text is AND-ed and ranked by relevance', () => {
  const res = searchRecords(state, 'kratt')
  assert.deepEqual(ids(res).slice(0, 2).sort(), ['repo:3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME', 'repo:antonioportfelli-boop/KRATT-PRIME'])
  assert.ok(ids(res).includes('site:1082c1a5-9e71-43ca-a70d-cf4c1c30c942'))
  assert.equal(searchRecords(state, 'kratt fabric').total, 1)
  assert.equal(searchRecords(state, '"no auto-deploy"').total >= 1, true)
  assert.equal(searchRecords(state, 'zzz-not-there').total, 0)
})

test('exact name match ranks above substring match', () => {
  const res = searchRecords(state, 'main')
  assert.equal(res.items[0].id, 'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/main')
})

test('sort ascending, descending and multi-key', () => {
  const asc = searchRecords(state, 'kind:model sort:modelId').items.map((m) => m.modelId)
  assert.deepEqual(asc, ['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'])
  const desc = searchRecords(state, 'kind:model sort:-mockMaxTokens,modelId').items.map((m) => m.modelId)
  assert.deepEqual(desc, ['gpt-4.1', 'gpt-4o', 'o4-mini', 'gpt-4o-mini'])
  const byTime = searchRecords(state, 'has:worktarget sort:headTime').items.map((r) => r.name)
  assert.deepEqual(byTime, ['APEX-OFFER-DESK', 'STEEL-AURA-ULTIMA', 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-', 'FRAME.9'])
})

test('pagination with limit and offset', () => {
  const page1 = searchRecords(state, 'kind:repo limit:5')
  const page2 = searchRecords(state, 'kind:repo limit:5 offset:5')
  const page3 = searchRecords(state, 'kind:repo limit:5 offset:10')
  assert.equal(page1.total, 13)
  assert.deepEqual([page1.items.length, page2.items.length, page3.items.length], [5, 5, 3])
  const all = [...ids(page1), ...ids(page2), ...ids(page3)]
  assert.equal(new Set(all).size, 13)
})

test('object-form queries', () => {
  const res = searchRecords(state, { text: 'steel', filters: { kind: 'repo' }, exclude: { tag: ['aura'] }, sort: '-name', limit: 10 })
  assert.equal(res.ok, true)
  assert.deepEqual(res.items.map((r) => r.name), ['STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-'])
  assert.equal(searchRecords(state, { filters: { kind: ['site', 'model'] } }).total, 7)
})

test('invalid queries are reported, not thrown', () => {
  for (const q of ['colour:red', 'sort:banana', 'limit:0', `limit:${MAX_LIMIT + 1}`, 'offset:-1', 'kind:', '"open', 'x'.repeat(2001)]) {
    const res = searchRecords(state, q)
    assert.equal(res.ok, false, q)
    assert.equal(res.items.length, 0)
    assert.ok(res.errors.length > 0)
  }
  assert.equal(searchRecords(state, 42).ok, false)
  assert.equal(searchRecords(state, { filters: 'x' }).ok, false)
  assert.equal(searchRecords(state, { filters: { nope: 1 } }).ok, false)
  assert.equal(searchRecords(state, { text: [1] }).ok, false)
})

test('parseQuery normalizes, formatQuery round-trips', () => {
  const p = parseQuery('Steel kind:REPO -wave:out_of_wave sort:-name limit:7 offset:2 "two words"')
  assert.equal(p.ok, true)
  assert.deepEqual(p.query.terms, ['steel', 'two words'])
  assert.deepEqual(p.query.filters, { kind: ['repo'] })
  assert.deepEqual(p.query.exclude, { wave: ['out_of_wave'] })
  const s = formatQuery(p.query)
  assert.equal(s, 'steel "two words" kind:repo -wave:out_of_wave sort:-name limit:7 offset:2')
  assert.deepEqual(parseQuery(s).query, p.query)
  assert.equal(parseQuery(undefined).query.limit, DEFAULT_LIMIT)
})

test('searchableText and relevance helpers', () => {
  const frame = state.repos.find((r) => r.name === 'FRAME.9')
  const text = searchableText(frame)
  assert.ok(text.includes('forge.-9'))
  assert.ok(text.includes('primary'))
  assert.equal(relevance(frame, []), 0)
  assert.equal(relevance(frame, ['frame.9']), 4)
  assert.equal(relevance(frame, ['frame']), 3)
  assert.equal(relevance(frame, ['.9']), 2)
  assert.equal(relevance(frame, ['primary']), 1)
})

test('searchRecords accepts an explicit record array and skips junk', () => {
  const res = searchRecords([state.sites[0], null, 'x', state.sites[1]], 'kind:site')
  assert.equal(res.total, 2)
})

test('facet counts by field, including arrays', () => {
  assert.deepEqual(facet(state, 'kind').map((f) => `${f.value}=${f.count}`), ['binding=3', 'model=4', 'repo=13', 'site=3'])
  assert.deepEqual(facet(state.repos, 'wave').map((f) => `${f.value}=${f.count}`), ['catalog_only=1', 'in_wave=4', 'out_of_wave=8'])
  const caps = facet(state.models, 'capabilities')
  assert.deepEqual(caps.map((f) => `${f.value}=${f.count}`), ['chat=4', 'json_mode=3', 'reasoning=1', 'tools=4', 'vision=1'])
  // Paths through a null parent are missing (skipped); an explicit null counts as 'null'.
  assert.deepEqual(facet(state.repos, 'workTarget.branch').map((f) => `${f.value}=${f.count}`), ['Forge.-9=1', 'main=3'])
  assert.deepEqual(facet(state.repos, 'defaultHeadSha').find((f) => f.value === 'null').count, 8)
})

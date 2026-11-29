import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  allRecords,
  bindingsForModel,
  bindingsForRepo,
  bindingsForSite,
  buildState,
  countRecords,
  emptyState,
  findBinding,
  findModel,
  findRepo,
  findSite,
  getById,
  recordsDigest,
  stateDigest,
  withRecords,
} from '../src/catalog-state.mjs'
import {
  asArray,
  asBoolean,
  asString,
  asTrimmed,
  compareScalars,
  deepFreeze,
  deterministicId,
  digestOf,
  getPath,
  isPlainObject,
  jsonClone,
  sortKeysDeep,
  stableSort,
  uniqueStrings,
} from '../src/util.mjs'
import * as api from '../index.mjs'
import { surveyState } from './helpers.mjs'

const state = surveyState()

test('emptyState and countRecords', () => {
  const e = emptyState()
  assert.equal(e.snapshotId, 'empty')
  assert.deepEqual({ ...countRecords(e) }, { repos: 0, sites: 0, models: 0, bindings: 0, total: 0 })
  assert.equal(allRecords(null).length, 0)
  assert.equal(countRecords(undefined).total, 0)
})

test('recordsDigest ignores snapshot metadata; stateDigest does not', () => {
  const relabeled = buildState({ ...state, snapshotId: 'other', surveyedAt: '2026-12-01T00:00:00Z' })
  assert.equal(recordsDigest(relabeled), recordsDigest(state))
  assert.notEqual(stateDigest(relabeled), stateDigest(state))
  assert.equal(stateDigest(buildState({ ...state })), stateDigest(state))
})

test('buildState sorts by id and freezes', () => {
  const s = buildState({ repos: [...state.repos].reverse() })
  assert.deepEqual(s.repos.map((r) => r.id), state.repos.map((r) => r.id))
  assert.ok(Object.isFrozen(s.repos))
})

test('find helpers accept record ids, names and odd input', () => {
  assert.equal(getById(state, 'model:gpt-4o').modelId, 'gpt-4o')
  assert.equal(getById(state, 5), null)
  assert.equal(findRepo(state, 'repo:antonioportfelli-boop/FRAME.9').name, 'FRAME.9')
  assert.equal(findRepo(state, 'repo:antonioportfelli-boop/frame.9').name, 'FRAME.9')
  assert.equal(findRepo(state, null), null)
  assert.equal(findSite(state, 'site:f07f0144-9ba2-40b2-a151-840932c4142f').name, 'apex-offer-desk')
  assert.equal(findSite(state, 'APEX-OFFER-DESK').name, 'apex-offer-desk')
  assert.equal(findSite(state, ''), null)
  assert.equal(findModel(state, ''), null)
  assert.equal(findBinding(state, ''), null)
  assert.equal(findBinding(state, 'binding:frame9-no-deploy').slug, 'frame9-no-deploy')
})

test('bindingsFor* helpers', () => {
  assert.equal(bindingsForRepo(state, 'antonioportfelli-boop/FRAME.9').length, 2)
  assert.equal(bindingsForRepo(state, 'nobody/none').length, 0)
  assert.equal(bindingsForSite(state, 'apex-offer-desk').length, 1)
  assert.equal(bindingsForSite(state, 'kratt-fabric').length, 0)
  assert.equal(bindingsForSite(state, 'nope').length, 0)
  assert.equal(bindingsForModel(state, 'gpt-4o-mini').length, 1)
  assert.equal(bindingsForModel(state, 'nope').length, 0)
})

test('withRecords replaces, removes and relabels without touching the original', () => {
  const site = { ...state.sites[0], notes: 'changed' }
  const next = withRecords(state, [site, { kind: 'volume', id: 'x' }], ['repo:antonioportfelli-boop/jubilant-space-meme'], { snapshotId: 'n' })
  assert.equal(next.snapshotId, 'n')
  assert.equal(next.sites[0].notes, 'changed')
  assert.equal(next.repos.length, state.repos.length - 1)
  assert.notEqual(state.sites[0].notes, 'changed')
})

test('deepFreeze freezes nested values and tolerates primitives', () => {
  const v = deepFreeze({ a: [{ b: 1 }], c: { d: 'x' } })
  assert.ok(Object.isFrozen(v.a[0]))
  assert.ok(Object.isFrozen(v.c))
  assert.equal(deepFreeze(5), 5)
  assert.equal(deepFreeze(null), null)
})

test('jsonClone drops non-JSON values and survives cycles', () => {
  const out = jsonClone({ a: 1, b: undefined, c: () => 1, d: [undefined, NaN, Infinity, 2], e: 10n, f: Symbol('s') })
  assert.deepEqual(out, { a: 1, d: [null, null, null, 2], e: '10' })
  const cyc = { x: 1 }
  cyc.self = cyc
  assert.equal(jsonClone(cyc), null)
  assert.equal(jsonClone(undefined), null)
  const shared = { k: 1 }
  assert.deepEqual(jsonClone({ a: shared, b: shared }), { a: { k: 1 }, b: { k: 1 } })
})

test('compareScalars total order', () => {
  // stableSort, not Array#sort: Array#sort always moves undefined to the end.
  const sorted = stableSort([3, 'b', null, true, 'A', 1, false, undefined], (a, b) => compareScalars(a, b))
  assert.deepEqual(sorted, [null, undefined, false, true, 1, 3, 'A', 'b'])
  // Case-folded first, then a case-sensitive tiebreak so the order stays total.
  assert.ok(compareScalars('a', 'B') < 0)
  assert.ok(compareScalars('a', 'A') > 0)
  assert.ok(compareScalars('a', 'B', { caseInsensitive: false }) > 0)
  assert.equal(compareScalars('a', 'a', { caseInsensitive: false }), 0)
})

test('stableSort keeps input order for ties and does not mutate', () => {
  const input = [{ k: 1, i: 0 }, { k: 0, i: 1 }, { k: 1, i: 2 }]
  const out = stableSort(input, (a, b) => a.k - b.k)
  assert.deepEqual(out.map((x) => x.i), [1, 0, 2])
  assert.deepEqual(input.map((x) => x.i), [0, 1, 2])
  assert.deepEqual(stableSort(null, () => 0), [])
})

test('small coercion helpers', () => {
  assert.equal(isPlainObject({}), true)
  assert.equal(isPlainObject(Object.create(null)), true)
  assert.equal(isPlainObject([]), false)
  assert.equal(isPlainObject(new Date()), false)
  assert.equal(asString(5, 'x'), 'x')
  assert.equal(asTrimmed('  a '), 'a')
  assert.equal(asBoolean('true', false), false)
  assert.deepEqual(asArray('x'), [])
  assert.deepEqual(uniqueStrings([' a', 'a', 1, '', 'b']), ['a', 'b'])
})

test('getPath, sortKeysDeep, digestOf, deterministicId', () => {
  assert.equal(getPath({ a: { b: { c: 1 } } }, 'a.b.c'), 1)
  assert.equal(getPath({ a: null }, 'a.b'), undefined)
  assert.equal(getPath({ a: 1 }, ''), undefined)
  assert.equal(getPath({}, 'toString'), undefined)
  assert.deepEqual(Object.keys(sortKeysDeep({ b: 1, a: { d: 1, c: 2 } })), ['a', 'b'])
  assert.deepEqual(Object.keys(sortKeysDeep({ a: { d: 1, c: 2 } }).a), ['c', 'd'])
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }))
  assert.equal(deterministicId('nxq', 's', 1), deterministicId('nxq', 's', 1))
  assert.notEqual(deterministicId('nxq', 's', 1), deterministicId('nxq', 's', 2))
  assert.match(deterministicId('nxr', '', 3), /^nxr_[0-9a-f]{24}$/)
})

test('index re-exports the public API', () => {
  for (const name of [
    'createCatalogService',
    'DENIED_METHODS',
    'REASON_CODES',
    'parseRepoRef',
    'normalizeRepo',
    'buildState',
    'checkTarget',
    'isDoNotTarget',
    'previewPlan',
    'checkIntegrity',
    'planSnapshot',
    'searchRecords',
    'diffStates',
    'exportCatalog',
    'importCatalog',
    'askCatalog',
    'refreshRepos',
    'ingestWebhook',
    'SURVEY_SNAPSHOT',
    'NX_API_VERSION',
  ]) {
    assert.ok(name in api, name)
  }
  assert.equal(api.NX_API_VERSION, 'nx-integration/v1')
})

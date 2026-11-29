import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_REPOS, createCatalog } from '../src/catalog.mjs'
import { APEX, FRAME9, SITES } from '../fixtures/receipts.mjs'

test('FRAME.9 work branch is Forge.-9 and only Forge.-9 is an allowed PR base', () => {
  const c = createCatalog()
  const r = c.lookupRepo(FRAME9)
  assert.equal(r.workBranch, 'Forge.-9')
  assert.equal(r.defaultBranch, 'main')
  assert.equal(c.isAllowedPrBase(FRAME9, 'Forge.-9'), true)
  assert.equal(c.isAllowedPrBase(FRAME9, 'main'), false)
})

test('repo lookup is case-insensitive and counts misses', () => {
  const c = createCatalog()
  assert.equal(c.lookupRepo(FRAME9.toUpperCase()).name, 'FRAME.9')
  assert.equal(c.lookupRepo('nobody/nothing'), null)
  assert.equal(c.lookupRepo(42), null)
  assert.deepEqual([c.stats().lookups, c.stats().misses], [3, 2])
})

test('KRATT-PRIME is catalogued but not targetable', () => {
  const c = createCatalog()
  const r = c.lookupRepo('antonioportfelli-boop/KRATT-PRIME')
  assert.equal(r.targetable, false)
  assert.equal(c.isAllowedPrBase(r.fullName, 'main'), false)
})

test('the three surveyed Netlify sites are present', () => {
  const c = createCatalog()
  for (const s of Object.values(SITES)) assert.equal(c.lookupSite(s.siteId).deployId, s.deployId)
  assert.equal(c.siteByName('architect-3xtrinity').sso, true)
  assert.equal(c.siteByName('nope'), null)
  assert.equal(c.lookupSite(undefined), null)
})

test('APEX repo is linked to the apex-offer-desk site', () => {
  const c = createCatalog()
  assert.deepEqual(c.reposForSite(SITES.apex.siteId).map((r) => r.fullName), [APEX])
  assert.deepEqual(c.reposForSite(SITES.krattFabric.siteId), [])
})

test('mock model ids are recognised; others are not', () => {
  const c = createCatalog()
  for (const m of ['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini']) assert.equal(c.hasModel(m), true)
  assert.equal(c.hasModel('gpt-9'), false)
})

test('custom catalogs replace defaults and ignore invalid rows', () => {
  const c = createCatalog({ repos: [{ owner: 'o', name: 'r', workBranch: 'dev' }, { owner: 1 }], sites: [{ siteId: 's1', name: 'one' }, {}], models: ['m1', 2] })
  assert.deepEqual(c.stats(), { repos: 1, sites: 1, models: 1, lookups: 0, misses: 0 })
  assert.deepEqual([...c.lookupRepo('o/r').allowedPrBases], ['dev'])
  assert.equal(c.hasModel('m1'), true)
})

test('default repo rows are frozen', () => {
  assert.ok(Object.isFrozen(DEFAULT_REPOS))
  assert.ok(Object.isFrozen(createCatalog().repos()[0]))
})

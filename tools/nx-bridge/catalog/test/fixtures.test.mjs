/**
 * One assertion block per surveyed record (2026-11-29 survey), so a fixture
 * edit that changes any record shows up as a named test failure.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NETLIFY_TEAM_ID, ORG_OWNER, PERSONAL_OWNER, SURVEY_SNAPSHOT, SURVEYED_AT } from '../fixtures/survey-2026-11-29.mjs'
import { countRecords, findBinding, findModel, findRepo, findSite } from '../src/catalog-state.mjs'
import { containsSecretShape } from '../_common/integration-api.mjs'
import { NETLIFY_FIXTURES } from '../_common/netlify-client.mjs'
import { OPENAI_MOCK_MODELS } from '../_common/openai-adapter.mjs'
import { surveyState } from './helpers.mjs'

const state = surveyState()

function repo(name) {
  const r = findRepo(state, name)
  assert.ok(r, `missing repo ${name}`)
  return r
}

test('snapshot header and counts', () => {
  assert.equal(SURVEY_SNAPSHOT.format, 'nx-catalog-snapshot/v1')
  assert.equal(SURVEY_SNAPSHOT.snapshotId, 'survey-2026-11-29')
  assert.equal(SURVEY_SNAPSHOT.surveyedAt, SURVEYED_AT)
  assert.equal(state.surveyedAt, '2026-11-29T06:18:00+02:00')
  assert.deepEqual({ ...countRecords(state) }, { repos: 13, sites: 3, models: 4, bindings: 3, total: 23 })
})

test('fixture is deep-frozen and secret-free', () => {
  assert.ok(Object.isFrozen(SURVEY_SNAPSHOT))
  assert.ok(Object.isFrozen(SURVEY_SNAPSHOT.repos))
  assert.ok(Object.isFrozen(SURVEY_SNAPSHOT.repos[0]))
  assert.ok(Object.isFrozen(SURVEY_SNAPSHOT.repos[0].workTarget))
  assert.equal(containsSecretShape(SURVEY_SNAPSHOT), false)
  assert.throws(() => SURVEY_SNAPSHOT.repos.push({}), TypeError)
})

test('repo: antonioportfelli-boop/FRAME.9', () => {
  const r = repo(`${PERSONAL_OWNER}/FRAME.9`)
  assert.equal(r.id, 'repo:antonioportfelli-boop/FRAME.9')
  assert.equal(r.ownerType, 'user')
  assert.equal(r.defaultBranch, 'main')
  assert.equal(r.defaultHeadSha, '058293438757c6df5eb6d4d20c6562f1d318caca')
  assert.deepEqual({ ...r.workTarget }, { branch: 'Forge.-9', sha: '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed' })
  assert.equal(r.wave, 'in_wave')
  assert.equal(r.targetPolicy, 'allowed')
  assert.equal(r.fork, false)
  assert.equal(r.headTime, '2026-11-12T01:36:00+02:00')
  assert.deepEqual([...r.tags], ['nx-bridge', 'primary'])
})

test('repo: antonioportfelli-boop/KRATT-PRIME (fork, do not target)', () => {
  const r = repo(`${PERSONAL_OWNER}/KRATT-PRIME`)
  assert.equal(r.fork, true)
  assert.equal(r.parent, `${ORG_OWNER}/KRATT-PRIME`)
  assert.equal(r.targetPolicy, 'do_not_target')
  assert.equal(r.policyLocked, true)
  assert.equal(r.wave, 'out_of_wave')
  assert.equal(r.workTarget, null)
  assert.equal(r.headTime, '2026-11-29T05:44:00+02:00')
})

test('repo: antonioportfelli-boop/Frame-3.9-Main-Hub (catalog only)', () => {
  const r = repo(`${PERSONAL_OWNER}/Frame-3.9-Main-Hub`)
  assert.equal(r.defaultBranch, 'main')
  assert.equal(r.defaultHeadSha, '9ed05c9697db8b1d8abeabedfa4df617c4060cb6')
  assert.equal(r.wave, 'catalog_only')
  assert.equal(r.workTarget, null)
  assert.equal(r.targetPolicy, 'allowed')
})

for (const name of ['forbidden-ai-setup', 'jubilant-space-meme']) {
  test(`repo: antonioportfelli-boop/${name} (out of wave)`, () => {
    const r = repo(`${PERSONAL_OWNER}/${name}`)
    assert.equal(r.ownerType, 'user')
    assert.equal(r.wave, 'out_of_wave')
    assert.equal(r.defaultHeadSha, null)
    assert.equal(r.workTarget, null)
  })
}

test('repo: org STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-', () => {
  const r = repo(`${ORG_OWNER}/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-`)
  assert.equal(r.ownerType, 'org')
  assert.equal(r.defaultHeadSha, '1da5fd84d9ebb0a796326e3453d052ca73bc7650')
  assert.deepEqual({ ...r.workTarget }, { branch: 'main', sha: '1da5fd84d9ebb0a796326e3453d052ca73bc7650' })
  assert.equal(r.wave, 'in_wave')
  assert.equal(r.headTime, '2026-11-12T01:33:00+02:00')
})

test('repo: org STEEL-AURA-ULTIMA', () => {
  const r = repo(`${ORG_OWNER}/STEEL-AURA-ULTIMA`)
  assert.equal(r.defaultHeadSha, '4a43a646b09febdda31808c5ead0efa6f4ae5939')
  assert.deepEqual({ ...r.workTarget }, { branch: 'main', sha: '4a43a646b09febdda31808c5ead0efa6f4ae5939' })
  assert.equal(r.headTime, '2026-10-05T14:19:00+03:00')
})

test('repo: org APEX-OFFER-DESK', () => {
  const r = repo(`${ORG_OWNER}/APEX-OFFER-DESK`)
  assert.equal(r.defaultHeadSha, '366236350151be2c96600e4114db7d26e8de8cf2')
  assert.deepEqual({ ...r.workTarget }, { branch: 'main', sha: '366236350151be2c96600e4114db7d26e8de8cf2' })
  assert.equal(r.headTime, '2026-10-04T00:19:00+03:00')
  assert.deepEqual([...r.tags], ['apex', 'product'])
})

test('repo: org KRATT-PRIME (do not target, locked)', () => {
  const r = repo(`${ORG_OWNER}/KRATT-PRIME`)
  assert.equal(r.ownerType, 'org')
  assert.equal(r.targetPolicy, 'do_not_target')
  assert.equal(r.policyLocked, true)
  assert.equal(r.fork, false)
  assert.equal(r.workTarget, null)
})

for (const name of [
  'main',
  'ETHER.-NET9',
  'AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm',
  'RIPPLE-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-wake-canvas',
]) {
  test(`repo: org ${name} (out of wave)`, () => {
    const r = repo(`${ORG_OWNER}/${name}`)
    assert.equal(r.ownerType, 'org')
    assert.equal(r.defaultBranch, 'main')
    assert.equal(r.wave, 'out_of_wave')
    assert.equal(r.targetPolicy, 'allowed')
    assert.equal(r.workTarget, null)
    assert.equal(r.defaultHeadSha, null)
  })
}

test('site: kratt-fabric', () => {
  const s = findSite(state, 'kratt-fabric')
  assert.equal(s.siteId, '1082c1a5-9e71-43ca-a70d-cf4c1c30c942')
  assert.equal(s.primaryUrl, 'http://kratt-fabric.netlify.app')
  assert.deepEqual({ ...s.currentDeploy }, { id: '6b09b607805084bf9ffa1a49', state: 'ready' })
  assert.equal(s.ssoRequired, false)
  assert.equal(s.teamId, NETLIFY_TEAM_ID)
  assert.equal(s.customDomain, false)
})

test('site: architect-3xtrinity (SSO required)', () => {
  const s = findSite(state, 'architect-3xtrinity')
  assert.equal(s.siteId, '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5')
  assert.equal(s.primaryUrl, 'http://architect-3xtrinity.netlify.app')
  assert.deepEqual({ ...s.currentDeploy }, { id: '6acaf6dbb69e967e39629c62', state: 'ready' })
  assert.equal(s.ssoRequired, true)
})

test('site: apex-offer-desk (product)', () => {
  const s = findSite(state, 'apex-offer-desk')
  assert.equal(s.siteId, 'f07f0144-9ba2-40b2-a151-840932c4142f')
  assert.equal(s.primaryUrl, 'http://apex-offer-desk.netlify.app')
  assert.deepEqual({ ...s.currentDeploy }, { id: '6ab86a657189d8ae2f4df66f', state: 'ready' })
  assert.equal(s.ssoRequired, false)
  assert.equal(s.role, 'product')
})

test('site fixtures agree with the copied Netlify kernel fixture table', () => {
  for (const k of NETLIFY_FIXTURES) {
    const s = findSite(state, k.siteId)
    assert.ok(s, k.name)
    assert.equal(s.name, k.name)
    assert.equal(s.primaryUrl, k.primaryUrl)
    assert.equal(s.currentDeploy.id, k.deployId)
    assert.equal(s.currentDeploy.state, k.state)
    assert.equal(s.ssoRequired, k.sso)
  }
  assert.equal(state.sites.length, NETLIFY_FIXTURES.length)
})

for (const [modelId, tier] of [
  ['gpt-4.1', 'flagship'],
  ['gpt-4o', 'general'],
  ['gpt-4o-mini', 'small'],
  ['o4-mini', 'reasoning'],
]) {
  test(`model: ${modelId}`, () => {
    const m = findModel(state, modelId)
    assert.ok(m)
    assert.equal(m.id, `model:${modelId}`)
    assert.equal(m.tier, tier)
    assert.equal(m.source, 'mock')
    assert.equal(m.live, false)
    assert.equal(m.provider, 'openai')
    assert.ok(m.capabilities.includes('chat'))
  })
}

test('model fixtures match the adapter mock model list', () => {
  assert.deepEqual(state.models.map((m) => m.modelId).sort(), [...OPENAI_MOCK_MODELS].sort())
})

test('binding: apex-offer-desk-site', () => {
  const b = findBinding(state, 'apex-offer-desk-site')
  assert.equal(b.type, 'repo_site')
  assert.equal(b.repo, `${ORG_OWNER}/APEX-OFFER-DESK`)
  assert.equal(b.siteId, 'f07f0144-9ba2-40b2-a151-840932c4142f')
  assert.equal(b.deployMode, 'preview_only')
  assert.equal(b.productionBranch, 'main')
  assert.equal(b.autoDeploy, false)
})

test('binding: frame9-no-deploy', () => {
  const b = findBinding(state, 'binding:frame9-no-deploy')
  assert.equal(b.type, 'repo_site')
  assert.equal(b.repo, `${PERSONAL_OWNER}/FRAME.9`)
  assert.equal(b.siteId, null)
  assert.equal(b.deployMode, 'none')
  assert.equal(b.autoDeploy, false)
})

test('binding: frame9-mock-model', () => {
  const b = findBinding(state, 'frame9-mock-model')
  assert.equal(b.type, 'repo_model')
  assert.equal(b.modelId, 'gpt-4o-mini')
  assert.equal(b.siteId, null)
  assert.equal(b.deployMode, 'none')
})

test('no binding in the fixture enables auto-deploy', () => {
  assert.ok(state.bindings.every((b) => b.autoDeploy === false))
})

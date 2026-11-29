/**
 * Refresh proposals through the copied GitHub / Netlify / OpenAI kernels with
 * in-memory transports. Clients are built with `env: {}`; nothing touches the
 * network and nothing is applied.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGithubClient } from '../_common/github-client.mjs'
import { createNetlifyClient } from '../_common/netlify-client.mjs'
import { createOpenaiAdapter } from '../_common/openai-adapter.mjs'
import { mapNetlifySite, refreshModels, refreshRepos, refreshSites } from '../src/refresh.mjs'
import { planSnapshot } from '../src/snapshot.mjs'
import { findRepo, findSite } from '../src/catalog-state.mjs'
import {
  LATER_TS,
  SHA_A,
  SHA_B,
  fakeGithubTransport,
  fakeNetlifyTransport,
  githubBranchBody,
  githubRepoBody,
  surveyState,
  withFetchTripwire,
} from './helpers.mjs'

const state = surveyState()
const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'
const FORGE_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'

function github(routes) {
  const transport = fakeGithubTransport(routes)
  return { transport, client: createGithubClient({ env: {}, transport, seed: 't' }) }
}

function frameRoutes({ mainSha = SHA_A, forgeSha = FORGE_SHA } = {}) {
  return {
    'GET /repos/antonioportfelli-boop/FRAME.9': { status: 200, headers: {}, body: githubRepoBody({ fullName: FRAME9 }) },
    'GET /repos/antonioportfelli-boop/FRAME.9/branches/main': { status: 200, headers: {}, body: githubBranchBody('main', mainSha) },
    'GET /repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9': { status: 200, headers: {}, body: githubBranchBody('Forge.-9', forgeSha) },
  }
}

test('refreshRepos proposes a new default head and leaves the pin alone', async () => {
  const { client, transport } = github(frameRoutes())
  const res = await refreshRepos(state, client, { repos: [FRAME9], surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'ok')
  assert.equal(res.calls, 3)
  assert.deepEqual(transport.calls.map((c) => `${c.method} ${c.path}`), [
    'GET /repos/antonioportfelli-boop/FRAME.9',
    'GET /repos/antonioportfelli-boop/FRAME.9/branches/main',
    'GET /repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9',
  ])
  assert.ok(transport.calls.every((c) => c.method === 'GET' && !('Authorization' in c.headers)))
  assert.deepEqual([...res.drift], [])
  const proposal = res.proposal
  assert.equal(proposal.mode, 'merge')
  assert.equal(proposal.source, 'refresh:github')
  assert.equal(proposal.repos[0].defaultHeadSha, SHA_A)
  assert.deepEqual(proposal.repos[0].workTarget, { branch: 'Forge.-9', sha: FORGE_SHA })
  const plan = planSnapshot(state, proposal)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.equal(findRepo(plan.state, FRAME9).defaultHeadSha, SHA_A)
  assert.equal(findRepo(plan.state, FRAME9).headTime, '2026-11-29T04:00:00Z')
})

test('refreshRepos reports work-target drift without moving the pin', async () => {
  const { client } = github(frameRoutes({ forgeSha: SHA_B }))
  const res = await refreshRepos(state, client, { repos: [FRAME9], surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.deepEqual(res.drift.map((d) => ({ ...d })), [{ repo: FRAME9, branch: 'Forge.-9', pinned: FORGE_SHA, observed: SHA_B }])
  assert.equal(res.proposal.repos[0].workTarget.sha, FORGE_SHA)
})

test('refreshRepos moves the pin only with updatePins', async () => {
  const { client } = github(frameRoutes({ forgeSha: SHA_B }))
  const res = await refreshRepos(state, client, { repos: [FRAME9], surveyedAt: LATER_TS, updatePins: true })
  assert.equal(res.proposal.repos[0].workTarget.sha, SHA_B)
})

test('refreshRepos never reads do-not-target repos', async () => {
  const { client, transport } = github({})
  const res = await refreshRepos(state, client, {
    repos: ['antonioportfelli-boop/KRATT-PRIME', '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME'],
    surveyedAt: LATER_TS,
  })
  assert.equal(transport.calls.length, 0)
  assert.equal(res.reason, 'refresh_failed')
  assert.deepEqual(res.failures.map((f) => f.reason), ['do_not_target', 'do_not_target'])
  assert.equal(res.proposal, null)
})

test('refreshRepos default selection is the in-wave repos, sorted', async () => {
  const { client, transport } = github({})
  const res = await refreshRepos(state, client, { surveyedAt: LATER_TS })
  const repoPaths = transport.calls.map((c) => c.path).filter((p) => !p.includes('/branches/'))
  assert.deepEqual(repoPaths, [
    '/repos/3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK',
    '/repos/3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    '/repos/3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA',
    '/repos/antonioportfelli-boop/FRAME.9',
  ])
  assert.equal(res.reason, 'refresh_failed')
  assert.ok(res.failures.every((f) => f.reason === 'http_404'))
})

test('refreshRepos stops at the first 403 with no further calls', async () => {
  const { client, transport } = github({
    'GET /repos/3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK': { status: 403, headers: {}, body: { message: 'Forbidden' } },
  })
  const res = await refreshRepos(state, client, { surveyedAt: LATER_TS })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'http_403')
  assert.equal(transport.calls.length, 1)
  assert.equal(res.proposal, null)
})

test('refreshRepos stops on a 403 from a branch read too', async () => {
  const routes = frameRoutes()
  routes['GET /repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9'] = { status: 403, headers: {}, body: {} }
  const { client, transport } = github(routes)
  const res = await refreshRepos(state, client, { repos: [FRAME9, APEX], surveyedAt: LATER_TS })
  assert.equal(res.reason, 'http_403')
  assert.equal(transport.calls.at(-1).path, '/repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9')
})

test('refreshRepos partial: one repo ok, one unknown, one malformed', async () => {
  const { client } = github(frameRoutes())
  const res = await refreshRepos(state, client, { repos: [FRAME9, 'nobody/none', 'bad'], surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'refresh_partial')
  assert.deepEqual(res.failures.map((f) => f.reason).sort(), ['malformed_input', 'unknown_repo'])
  assert.equal(res.proposal.repos.length, 1)
})

test('refreshRepos records bad branch SHAs as failures', async () => {
  const routes = frameRoutes({ mainSha: 'not-a-sha' })
  const { client } = github(routes)
  const res = await refreshRepos(state, client, { repos: [FRAME9], surveyedAt: LATER_TS })
  assert.equal(res.reason, 'refresh_partial')
  assert.equal(res.proposal.repos[0].defaultHeadSha, '058293438757c6df5eb6d4d20c6562f1d318caca')
  assert.equal(res.failures[0].branch, 'main')
})

test('refreshRepos for a repo whose work target is the default branch reads it once', async () => {
  const { client, transport } = github({
    [`GET /repos/${APEX}`]: { status: 200, headers: {}, body: githubRepoBody({ fullName: APEX }) },
    [`GET /repos/${APEX}/branches/main`]: { status: 200, headers: {}, body: githubBranchBody('main', SHA_A) },
  })
  const res = await refreshRepos(state, client, { repos: [APEX], surveyedAt: LATER_TS })
  assert.equal(transport.calls.length, 2)
  assert.equal(res.drift.length, 1)
  assert.equal(res.drift[0].observed, SHA_A)
})

test('refreshRepos guards its inputs', async () => {
  assert.equal((await refreshRepos(state, null, { surveyedAt: LATER_TS })).reason, 'transport_forbidden')
  assert.equal((await refreshRepos(state, {}, { surveyedAt: LATER_TS })).reason, 'transport_forbidden')
  const { client } = github({})
  assert.equal((await refreshRepos(state, client, { surveyedAt: 'now' })).reason, 'malformed_input')
  assert.equal((await refreshRepos(state, client)).reason, 'malformed_input')
})

test('a GitHub client without a transport fails closed and never fetches', async () => {
  const tripped = await withFetchTripwire(async () => {
    const client = createGithubClient({ env: {} })
    const res = await refreshRepos(state, client, { repos: [FRAME9], surveyedAt: LATER_TS })
    assert.equal(res.failures[0].reason, 'transport_forbidden')
  })
  assert.equal(tripped, 0)
})

const netlifySites = [
  {
    id: 'f07f0144-9ba2-40b2-a151-840932c4142f',
    name: 'apex-offer-desk',
    account_id: '6aab12175fc98a1f679e1853',
    url: 'http://apex-offer-desk.netlify.app',
    published_deploy: { id: 'fedcbafedcbafedcbafedcba', state: 'ready' },
  },
  {
    id: '99999999-9999-4999-8999-999999999999',
    name: 'brand-new-site',
    account_id: '6aab12175fc98a1f679e1853',
    url: 'http://brand-new-site.netlify.app',
    published_deploy: { id: '111111111111111111111111', state: 'ready' },
  },
]

test('refreshSites proposes deploy updates for known sites only', async () => {
  const transport = fakeNetlifyTransport({ 'get-projects': { status: 200, body: netlifySites } })
  const client = createNetlifyClient({ env: {}, transport })
  const res = await refreshSites(state, client, { surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.equal(res.calls, 1)
  assert.deepEqual([...res.unknownSites], ['99999999-9999-4999-8999-999999999999'])
  assert.equal(res.proposal.sites.length, 1)
  const site = res.proposal.sites[0]
  assert.equal(site.currentDeploy.id, 'fedcbafedcbafedcbafedcba')
  assert.equal(site.role, 'product', 'catalog-only fields survive')
  const plan = planSnapshot(state, res.proposal)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.equal(findSite(plan.state, 'apex-offer-desk').currentDeploy.id, 'fedcbafedcbafedcbafedcba')
  assert.equal(transport.calls[0].operation, 'get-projects')
  assert.equal('Authorization' in transport.calls[0].headers, false)
})

test('refreshSites includeNew proposes unknown sites too', async () => {
  const client = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({ 'get-projects': { status: 200, body: netlifySites } }) })
  const res = await refreshSites(state, client, { surveyedAt: LATER_TS, includeNew: true })
  assert.equal(res.proposal.sites.length, 2)
  assert.equal(planSnapshot(state, res.proposal).ok, true)
})

test('refreshSites accepts { sites: [] } bodies and handles empties', async () => {
  const client = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({ 'get-projects': { status: 200, body: { sites: [] } } }) })
  const res = await refreshSites(state, client, { surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.equal(res.proposal, null)
})

test('refreshSites failure modes', async () => {
  const forbidden = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({ 'get-projects': { status: 403, body: null } }) })
  assert.equal((await refreshSites(state, forbidden, { surveyedAt: LATER_TS })).reason, 'http_403')
  const missing = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({}) })
  assert.equal((await refreshSites(state, missing, { surveyedAt: LATER_TS })).reason, 'http_404')
  const weird = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({ 'get-projects': { status: 200, body: 'nope' } }) })
  assert.equal((await refreshSites(state, weird, { surveyedAt: LATER_TS })).reason, 'malformed_input')
  const none = createNetlifyClient({ env: {} })
  assert.equal((await refreshSites(state, none, { surveyedAt: LATER_TS })).reason, 'transport_forbidden')
  assert.equal((await refreshSites(state, null, { surveyedAt: LATER_TS })).reason, 'transport_forbidden')
  assert.equal((await refreshSites(state, none, {})).reason, 'malformed_input')
})

test('mapNetlifySite keeps catalog fields and maps API names', () => {
  const prev = { teamId: 't', primaryUrl: 'http://x.netlify.app', currentDeploy: { id: 'd', state: 'ready' }, ssoRequired: true, role: 'product', notes: 'n', tags: ['a'], claimed: true }
  const mapped = mapNetlifySite({ id: 'i', name: 'x' }, prev)
  assert.equal(mapped.teamId, 't')
  assert.equal(mapped.ssoRequired, true)
  assert.deepEqual(mapped.currentDeploy, { id: 'd', state: 'ready' })
  assert.equal(mapNetlifySite({ id: 'i', name: 'x', sso_required: false }, prev).ssoRequired, false)
  assert.equal(mapNetlifySite(null), null)
})

test('refreshModels proposes models the adapter lists but the catalog lacks', () => {
  const fakeAdapter = { models: ['gpt-4o', 'gpt-4.1-nano', 'o3-mini'] }
  const res = refreshModels(state, fakeAdapter, { surveyedAt: LATER_TS })
  assert.equal(res.ok, true)
  assert.deepEqual([...res.added], ['gpt-4.1-nano', 'o3-mini'])
  const plan = planSnapshot(state, res.proposal)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.equal(plan.state.models.length, 6)
  const none = refreshModels(state, createOpenaiAdapter({ env: {} }), { surveyedAt: LATER_TS })
  assert.equal(none.proposal, null)
  assert.equal(refreshModels(state, null, { surveyedAt: LATER_TS }).reason, 'transport_forbidden')
  assert.equal(refreshModels(state, fakeAdapter, {}).reason, 'malformed_input')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { CATALOG_EVENT_TYPES, ingestWebhook, interpretReceipt } from '../src/webhooks.mjs'
import { planSnapshot } from '../src/snapshot.mjs'
import { findRepo, findSite } from '../src/catalog-state.mjs'
import { SHA_A, SHA_B, TEST_SECRET, surveyState } from './helpers.mjs'

const state = surveyState()
const NOW_ISO = '2026-11-29T05:00:00.000Z'
const NOW = Date.parse(NOW_ISO)
const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const APEX_SITE = 'f07f0144-9ba2-40b2-a151-840932c4142f'
let n = 0

function receipt(fields) {
  n++
  return buildReceipt({
    id: `nxr_${String(n).padStart(32, '0')}`,
    nonce: `nxn_${String(n).padStart(32, '0')}`,
    ts: NOW_ISO,
    secret: TEST_SECRET,
    ...fields,
  })
}

const body = (r) => JSON.stringify(r)

test('catalog event types are a subset of the kernel receipt types', () => {
  assert.deepEqual([...CATALOG_EVENT_TYPES], ['github.push', 'netlify.deploy', 'netlify.deploy_preview'])
})

test('push to the default branch proposes a new default head', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: SHA_A } })
  const res = ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW, seenNonces: new Set() })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'ok')
  assert.equal(res.event.branch, 'main')
  assert.equal(res.event.drift, null)
  assert.equal(res.proposal.mode, 'merge')
  assert.equal(res.proposal.source, 'webhook:github.push')
  const plan = planSnapshot(state, res.proposal)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.equal(findRepo(plan.state, FRAME9).defaultHeadSha, SHA_A)
  assert.equal(findRepo(plan.state, FRAME9).workTarget.sha, '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed')
})

test('push to the work-target branch reports drift and proposes nothing', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/Forge.-9', payload: { after: SHA_B } })
  const res = ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.reason, 'drift')
  assert.deepEqual({ ...res.event.drift }, { pinned: '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed', observed: SHA_B })
  assert.equal(res.proposal, null)
})

test('push that matches the catalog is no_change', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: '058293438757c6df5eb6d4d20c6562f1d318caca' } })
  assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW }).reason, 'no_change')
})

test('pushes to KRATT-PRIME and unknown repos are ignored', () => {
  const k = receipt({ source: 'github', type: 'github.push', repo: 'antonioportfelli-boop/KRATT-PRIME', ref: 'refs/heads/main', payload: { after: SHA_A } })
  const kr = ingestWebhook(state, body(k), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(kr.reason, 'do_not_target')
  assert.equal(kr.proposal, null)
  assert.equal(kr.event.ignored, true)
  const u = receipt({ source: 'github', type: 'github.push', repo: 'nobody/none', ref: 'refs/heads/main', payload: { after: SHA_A } })
  assert.equal(ingestWebhook(state, body(u), {}, { secret: TEST_SECRET, now: NOW }).reason, 'unknown_repo')
})

test('malformed push payloads fail', () => {
  for (const fields of [
    { ref: 'refs/tags/v1', payload: { after: SHA_A } },
    { ref: 'refs/heads/main', payload: { after: 'short' } },
    { ref: 'refs/heads/', payload: { after: SHA_A } },
  ]) {
    const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ...fields })
    assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input', JSON.stringify(fields))
  }
  const noRepo = receipt({ source: 'github', type: 'github.push', ref: 'refs/heads/main', payload: { after: SHA_A } })
  assert.equal(ingestWebhook(state, body(noRepo), {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input')
})

test('ready production deploy proposes a currentDeploy update', () => {
  const r = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: APEX_SITE, deployId: 'abcabcabcabcabcabcabcabc', payload: { state: 'ready' } })
  const res = ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.reason, 'ok')
  const plan = planSnapshot(state, res.proposal)
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  assert.deepEqual({ ...findSite(plan.state, APEX_SITE).currentDeploy }, { id: 'abcabcabcabcabcabcabcabc', state: 'ready' })
})

test('non-ready or unchanged deploys propose nothing', () => {
  const building = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: APEX_SITE, deployId: 'abcabcabcabcabcabcabcabc', payload: { state: 'building' } })
  const b = ingestWebhook(state, body(building), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(b.reason, 'no_change')
  assert.equal(b.event.state, 'building')
  const same = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: APEX_SITE, deployId: '6ab86a657189d8ae2f4df66f', payload: { state: 'ready' } })
  assert.equal(ingestWebhook(state, body(same), {}, { secret: TEST_SECRET, now: NOW }).reason, 'no_change')
  const badState = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: APEX_SITE, deployId: 'abcabcabcabcabcabcabcabc', payload: { state: 'live' } })
  assert.equal(ingestWebhook(state, body(badState), {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input')
  const badId = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: APEX_SITE, deployId: 'nope', payload: { state: 'ready' } })
  assert.equal(ingestWebhook(state, body(badId), {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input')
})

test('deploy previews are informational and carry the SSO flag', () => {
  const r = receipt({
    source: 'netlify',
    type: 'netlify.deploy_preview',
    siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5',
    deployId: 'abcabcabcabcabcabcabcabc',
    previewUrl: 'https://deploy-preview-4--architect-3xtrinity.netlify.app',
  })
  const res = ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.reason, 'ok')
  assert.equal(res.proposal, null)
  assert.equal(res.event.ssoRequired, true)
  assert.equal(res.event.previewUrl, 'https://deploy-preview-4--architect-3xtrinity.netlify.app')
})

test('events for unknown sites and other types are ignored', () => {
  const unknownSite = receipt({ source: 'netlify', type: 'netlify.deploy', siteId: '00000000-0000-4000-8000-000000000000', deployId: 'abcabcabcabcabcabcabcabc', payload: { state: 'ready' } })
  assert.equal(ingestWebhook(state, body(unknownSite), {}, { secret: TEST_SECRET, now: NOW }).reason, 'not_found')
  const heartbeat = receipt({ source: 'nx', type: 'nx.heartbeat' })
  const res = ingestWebhook(state, body(heartbeat), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'ignored')
})

test('verification failures: wrong secret, missing secret, replay, window', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: SHA_A } })
  assert.equal(ingestWebhook(state, body(r), {}, { secret: 'wrong', now: NOW }).reason, 'signature_invalid')
  assert.equal(ingestWebhook(state, body(r), {}, { now: NOW }).reason, 'missing_token')
  const seen = new Set()
  assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW, seenNonces: seen }).ok, true)
  assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW, seenNonces: seen }).reason, 'replay')
  assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW + 10 * 60 * 1000 }).reason, 'timestamp_window')
  assert.equal(ingestWebhook(state, '', {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input')
  assert.equal(ingestWebhook(state, '{nope', {}, { secret: TEST_SECRET, now: NOW }).reason, 'malformed_input')
})

test('a tampered payload fails signature verification', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: SHA_A } })
  const tampered = JSON.parse(body(r))
  tampered.payloadRedacted.after = SHA_B
  assert.equal(ingestWebhook(state, JSON.stringify(tampered), {}, { secret: TEST_SECRET, now: NOW }).reason, 'signature_invalid')
})

test('header signatures (with sha256= prefix) are accepted', () => {
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: SHA_A } })
  const res = ingestWebhook(state, body(r), { 'x-nx-signature': `sha256=${r.signature.hex}` }, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.ok, true)
})

test('interpretReceipt guards its input', () => {
  assert.equal(interpretReceipt(state, null).reason, 'malformed_input')
  assert.equal(interpretReceipt(state, { type: 'github.push', ts: 'bad' }).reason, 'malformed_input')
  assert.equal(interpretReceipt(state, { type: 7 }).reason, 'malformed_input')
})

test('kernel quirk: verifyWebhook returns an empty payload, so the catalog reads the verified wire body', async () => {
  const { verifyWebhook } = await import('../_common/webhook-receipt.mjs')
  const r = receipt({ source: 'github', type: 'github.push', repo: FRAME9, ref: 'refs/heads/main', payload: { after: SHA_A } })
  const v = verifyWebhook(body(r), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(v.status, 'ok')
  assert.deepEqual({ ...v.output.receipt.payloadRedacted }, {})
  assert.equal(ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW }).event.sha, SHA_A)
})

test('secret-shaped values in a verified payload are redacted before use', () => {
  const r = receipt({ source: 'nx', type: 'nx.heartbeat', payload: { note: 'ghp_abcdefghijklmnop' } })
  const res = ingestWebhook(state, body(r), {}, { secret: TEST_SECRET, now: NOW })
  assert.equal(res.reason, 'ignored')
  assert.ok(!JSON.stringify(res).includes('ghp_abcdefghijklmnop'))
})

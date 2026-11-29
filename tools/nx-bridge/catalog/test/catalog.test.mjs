/**
 * Service-level tests: envelopes, determinism, versions, audit chain, denies.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCatalogService, DENIED_METHODS } from '../src/catalog.mjs'
import { SNAPSHOT_FORMAT } from '../src/snapshot.mjs'
import { NX_API_VERSION, canonicalize, hmacSha256Hex } from '../_common/integration-api.mjs'
import { createGithubClient } from '../_common/github-client.mjs'
import { createNetlifyClient } from '../_common/netlify-client.mjs'
import { createOpenaiAdapter } from '../_common/openai-adapter.mjs'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { isKnownReason } from '../src/reason-codes.mjs'
import {
  FIXED_TS,
  LATER_TS,
  SHA_A,
  TEST_SECRET,
  editableSnapshot,
  fakeGithubTransport,
  fakeNetlifyTransport,
  fixedClock,
  githubBranchBody,
  githubRepoBody,
} from './helpers.mjs'

const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'

function service(extra = {}) {
  return createCatalogService({ seed: 'test-seed', clock: fixedClock(), ...extra })
}

function assertEnvelope(env) {
  assert.equal(env.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(env.status))
  assert.ok(['read', 'preview_meta', 'complete', 'deny'].includes(env.action))
  assert.equal(env.repro.apiVersion, NX_API_VERSION)
  assert.match(env.digest, /^[0-9a-f]{64}$/)
  assert.ok(isKnownReason(env.reason), `unknown reason ${env.reason}`)
  assert.ok(Object.isFrozen(env))
}

function mergeSnapshot(parts, extra = {}) {
  return { format: SNAPSHOT_FORMAT, snapshotId: 'merge-x', surveyedAt: LATER_TS, mode: 'merge', ...parts, ...extra }
}

test('service exposes apiVersion, operational=false and the side-effect list', () => {
  const c = service()
  assert.equal(c.apiVersion, NX_API_VERSION)
  assert.equal(c.operational, false)
  assert.ok(c.sideEffects.includes('deploy'))
  assert.ok(Object.isFrozen(c))
})

test('status reports version 1 of the survey', () => {
  const env = service().status()
  assertEnvelope(env)
  assert.equal(env.status, 'ok')
  assert.equal(env.output.catalogVersion, 1)
  assert.equal(env.output.snapshotId, 'survey-2026-11-29')
  assert.equal(env.output.operational, false)
  assert.equal(env.output.counts.total, 23)
  assert.equal(env.output.initError, null)
})

test('same seed and calls give byte-identical envelopes', () => {
  const run = () => {
    const c = service()
    return [c.status(), c.getRepo(FRAME9), c.search('kind:site sort:name'), c.checkTarget({ repo: FRAME9, base: 'main' }), c.deploy()].map((e) => JSON.stringify(e))
  }
  assert.deepEqual(run(), run())
  const other = createCatalogService({ seed: 'other', clock: fixedClock() })
  assert.notEqual(JSON.stringify(other.status()), run()[0])
})

test('caller-supplied requestId is honoured', () => {
  const c = service()
  const a = c.getRepo(FRAME9, { requestId: 'req-1' })
  const b = c.getRepo(FRAME9, { requestId: 'req-1' })
  assert.equal(a.digest, b.digest)
})

test('lookups: get, getRepo, getSite, getModel, getBinding', () => {
  const c = service()
  assert.equal(c.get('repo:antonioportfelli-boop/FRAME.9').output.name, 'FRAME.9')
  assert.equal(c.getRepo('https://github.com/antonioportfelli-boop/frame.9').output.fullName, FRAME9)
  assert.equal(c.getSite('apex-offer-desk').output.siteId, 'f07f0144-9ba2-40b2-a151-840932c4142f')
  assert.equal(c.getModel('o4-mini').output.tier, 'reasoning')
  assert.equal(c.getBinding('frame9-no-deploy').output.deployMode, 'none')
  for (const env of [c.get('repo:x/y'), c.getRepo('x/y'), c.getSite('nope'), c.getModel('gpt-9'), c.getBinding('nope')]) {
    assertEnvelope(env)
    assert.equal(env.status, 'reject')
    assert.equal(env.reason, 'not_found')
  }
  for (const env of [c.get(''), c.get(7), c.getRepo(''), c.getSite(null), c.getModel(undefined)]) {
    assert.equal(env.status, 'fail_closed')
    assert.equal(env.reason, 'malformed_input')
  }
})

test('outputs are deep-frozen copies', () => {
  const c = service()
  const r = c.getRepo(FRAME9).output
  assert.ok(Object.isFrozen(r.workTarget))
  assert.throws(() => {
    r.workTarget.sha = SHA_A
  }, TypeError)
  assert.equal(c.getRepo(FRAME9).output.workTarget.sha, '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed')
})

test('list, search and facets', () => {
  const c = service()
  assert.equal(c.list('repo').output.total, 13)
  assert.equal(c.list('repo', 'wave:in_wave').output.total, 4)
  assert.equal(c.list('site', { filters: { sso: true } }).output.items[0].name, 'architect-3xtrinity')
  assert.equal(c.list('volume').reason, 'unknown_kind')
  assert.equal(c.list('repo', 42).reason, 'query_invalid')
  const s = c.search('kratt')
  assert.equal(s.status, 'ok')
  assert.ok(s.output.total >= 3)
  assert.equal(s.output.query, 'kratt')
  const bad = c.search('colour:red')
  assert.equal(bad.status, 'reject')
  assert.equal(bad.reason, 'query_invalid')
  assert.deepEqual(c.facets('kind').output.values.map((v) => v.value), ['binding', 'model', 'repo', 'site'])
  assert.equal(c.facets('../etc').reason, 'malformed_input')
})

test('bindingsFor repo, site, model', () => {
  const c = service()
  assert.equal(c.bindingsFor(FRAME9).output.bindings.length, 2)
  assert.equal(c.bindingsFor('apex-offer-desk').output.kind, 'site')
  assert.equal(c.bindingsFor('gpt-4o-mini').output.kind, 'model')
  assert.equal(c.bindingsFor('nothing').reason, 'not_found')
  assert.equal(c.bindingsFor('').reason, 'malformed_input')
})

test('checkTarget, workTarget and doNotTarget envelopes', () => {
  const c = service()
  const okEnv = c.checkTarget({ repo: FRAME9, base: 'Forge.-9' })
  assert.equal(okEnv.status, 'ok')
  assert.equal(okEnv.output.baseSha, '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed')
  const mainEnv = c.checkTarget({ repo: FRAME9, base: 'main' })
  assert.equal(mainEnv.status, 'reject')
  assert.equal(mainEnv.reason, 'main_target_denied')
  assert.equal(mainEnv.output.allowed, false)
  assert.equal(c.checkTarget({ repo: 'antonioportfelli-boop/KRATT-PRIME' }).reason, 'do_not_target')
  assert.equal(c.checkTarget('nope').reason, 'malformed_input')
  assert.equal(c.workTarget(FRAME9).output.branch, 'Forge.-9')
  assert.equal(c.workTarget('3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME').reason, 'do_not_target')
  assert.equal(c.workTarget('bad').reason, 'unknown_repo')
  assert.equal(c.workTarget('').reason, 'malformed_input')
  assert.equal(c.doNotTarget('git@github.com:antonioportfelli-boop/KRATT-PRIME.git').output.doNotTarget, true)
  assert.equal(c.doNotTarget(FRAME9).output.doNotTarget, false)
  assert.equal(c.doNotTarget(' ').reason, 'malformed_input')
})

test('preview returns metadata only', () => {
  const c = service()
  const env = c.preview({ repo: APEX, prNumber: 7 })
  assertEnvelope(env)
  assert.equal(env.action, 'preview_meta')
  assert.equal(env.output.previewUrl, 'https://deploy-preview-7--apex-offer-desk.netlify.app')
  assert.equal(env.output.willDeploy, false)
  assert.equal(c.preview({ repo: FRAME9, prNumber: 7 }).reason, 'no_deploy_target')
  assert.equal(c.preview(null).reason, 'malformed_input')
})

test('integrity, conflicts and waveRules on the survey', () => {
  const c = service()
  const i = c.integrity()
  assert.equal(i.status, 'ok')
  assert.equal(i.output.ok, true)
  assert.equal(i.output.shas.length, 9)
  const k = c.conflicts()
  assert.equal(k.reason, 'ok')
  assert.deepEqual(k.output.production, [])
  assert.equal(c.waveRules().status, 'ok')
})

test('a production conflict is a warning: snapshot applies, conflicts() reports it', () => {
  const c = service()
  const applied = c.applySnapshot(
    mergeSnapshot({ bindings: [{ slug: 'apex-on-kratt', repo: APEX, siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942', productionBranch: 'main', rule: 'test' }] }),
  )
  assert.equal(applied.status, 'ok')
  assert.deepEqual(applied.output.warnings.map((w) => w.code), ['production_target_conflict'])
  const k = c.conflicts()
  assert.equal(k.status, 'ok')
  assert.equal(k.reason, 'production_target_conflict')
  assert.equal(k.output.production.length, 1)
  assert.equal(c.integrity().status, 'ok')
})

test('applySnapshot bumps the version; no_change does not', () => {
  const c = service()
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const same = c.applySnapshot(mergeSnapshot({ repos: [apex] }))
  assert.equal(same.reason, 'no_change')
  assert.equal(same.output.catalogVersion, 1)
  const changed = c.applySnapshot(mergeSnapshot({ repos: [{ ...apex, notes: 'v2' }] }))
  assert.equal(changed.status, 'ok')
  assert.equal(changed.output.catalogVersion, 2)
  assert.deepEqual({ ...changed.output.summary }, { added: 0, removed: 0, changed: 1, unchanged: 22 })
  assert.equal(changed.output.policyTouched, false)
  assert.equal(c.getRepo(APEX).output.notes, 'v2')
  assert.equal(c.status().output.catalogVersion, 2)
})

test('applySnapshot refusals keep the catalog unchanged', () => {
  const c = service()
  const before = c.status().output.recordsDigest
  const kratt = editableSnapshot().repos.find((r) => r.owner === 'antonioportfelli-boop' && r.name === 'KRATT-PRIME')
  const locked = c.applySnapshot(mergeSnapshot({ repos: [{ ...kratt, targetPolicy: 'allowed', policyLocked: false }] }))
  assert.equal(locked.status, 'reject')
  assert.equal(locked.reason, 'policy_locked')
  assert.ok(locked.output.errorCount >= 1)
  const b = editableSnapshot().bindings[0]
  const auto = c.applySnapshot(mergeSnapshot({ bindings: [{ ...b, autoDeploy: true }] }))
  assert.equal(auto.status, 'fail_closed')
  assert.equal(auto.reason, 'auto_deploy_denied')
  const live = c.applySnapshot(mergeSnapshot({ models: [{ modelId: 'gpt-4o', capabilities: ['chat'], live: true }] }))
  assert.equal(live.reason, 'operational_denied')
  assert.equal(c.applySnapshot(null).reason, 'malformed_input')
  assert.equal(c.applySnapshot(mergeSnapshot({}, { surveyedAt: '2026-01-01T00:00:00Z' })).reason, 'stale_snapshot')
  assert.equal(c.status().output.recordsDigest, before)
  assert.equal(c.status().output.catalogVersion, 1)
})

test('allowStale lets an older snapshot through', () => {
  const c = service()
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const env = c.applySnapshot(mergeSnapshot({ repos: [{ ...apex, notes: 'old' }] }, { surveyedAt: '2026-11-01T00:00:00Z' }), { allowStale: true })
  assert.equal(env.status, 'ok')
})

test('history and diff between versions', () => {
  const c = service({ clock: fixedClock(FIXED_TS) })
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  c.applySnapshot(mergeSnapshot({ repos: [{ ...apex, defaultHeadSha: SHA_A, workTarget: { branch: 'main', sha: SHA_A } }] }))
  const h = c.history()
  assert.deepEqual(h.output.map((v) => v.version), [1, 2])
  assert.deepEqual(h.output.map((v) => v.source), ['init', 'snapshot'])
  assert.equal(h.output[0].appliedAt, FIXED_TS)
  assert.equal('state' in h.output[0], false)
  const d = c.diff(1, 2)
  assert.equal(d.status, 'ok')
  assert.equal(d.output.policyTouched, true)
  assert.deepEqual(d.output.changed[0].fields.map((f) => f.path), ['defaultHeadSha', 'workTarget.sha'])
  assert.ok(d.output.lines.some((l) => l.includes('workTarget.sha')))
  assert.equal(c.diff(1, 9).reason, 'version_not_found')
  assert.equal(c.diff('1', 2).reason, 'version_not_found')
  assert.equal(c.diff(undefined, undefined).output.same, true)
})

test('exportJson / importJson round trip into a fresh service', () => {
  const a = service()
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  a.applySnapshot(mergeSnapshot({ repos: [{ ...apex, notes: 'exported' }] }))
  const exp = a.exportJson()
  assert.equal(exp.status, 'ok')
  assert.equal(exp.output.document.catalogVersion, 2)
  assert.equal(exp.output.document.versions.length, 2)
  const b = service()
  const imp = b.importJson(exp.output.json)
  assert.equal(imp.status, 'ok', JSON.stringify(imp))
  assert.equal(imp.output.catalogVersion, 2)
  assert.equal(b.getRepo(APEX).output.notes, 'exported')
  assert.equal(b.status().output.recordsDigest, a.status().output.recordsDigest)
  assert.equal(b.importJson(exp.output.json).reason, 'no_change')
})

test('exportJson of an older version and compact JSON', () => {
  const c = service()
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  c.applySnapshot(mergeSnapshot({ repos: [{ ...apex, notes: 'v2' }] }))
  const v1 = c.exportJson({ version: 1, pretty: false })
  assert.equal(v1.output.document.catalogVersion, 1)
  assert.ok(!v1.output.json.includes('\n'))
  assert.equal(c.exportJson({ version: 5 }).reason, 'version_not_found')
})

test('importJson fails closed on tampering and bad input', () => {
  const c = service()
  const doc = JSON.parse(c.exportJson().output.json)
  doc.records.sites[0].ssoRequired = true
  assert.equal(c.importJson(JSON.stringify(doc)).reason, 'digest_mismatch')
  assert.equal(c.importJson('nope').status, 'fail_closed')
  assert.equal(c.importJson({ format: 'x' }).reason, 'unsupported_format')
})

test('table renders markdown for a kind', () => {
  const c = service()
  assert.ok(c.table('site').output.markdown.startsWith('| name | site id |'))
  assert.equal(c.table('nope').reason, 'unknown_kind')
})

test('ask uses the mock adapter deterministically', async () => {
  const c1 = service()
  const c2 = service()
  const a = await c1.ask(createOpenaiAdapter({ env: {} }), { question: 'What is the FRAME.9 base?', repo: FRAME9 })
  const b = await c2.ask(createOpenaiAdapter({ env: {} }), { question: 'What is the FRAME.9 base?', repo: FRAME9 })
  assertEnvelope(a)
  assert.equal(a.reason, 'mock')
  assert.equal(a.output.model, 'gpt-4o-mini')
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.equal((await c1.ask(createOpenaiAdapter({ env: {} }), { question: 'q', mode: 'live' })).reason, 'denied_side_effect')
  assert.equal((await c1.ask(null, { question: 'q' })).reason, 'transport_forbidden')
})

test('refreshGithub / refreshNetlify / refreshOpenai return proposals without applying', async () => {
  const c = service()
  const gh = createGithubClient({
    env: {},
    transport: fakeGithubTransport({
      'GET /repos/antonioportfelli-boop/FRAME.9': { status: 200, headers: {}, body: githubRepoBody({ fullName: FRAME9 }) },
      'GET /repos/antonioportfelli-boop/FRAME.9/branches/main': { status: 200, headers: {}, body: githubBranchBody('main', SHA_A) },
      'GET /repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9': { status: 200, headers: {}, body: githubBranchBody('Forge.-9', '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed') },
    }),
  })
  const r = await c.refreshGithub(gh, { repos: [FRAME9], surveyedAt: LATER_TS })
  assertEnvelope(r)
  assert.equal(r.status, 'ok')
  assert.equal(r.output.proposal.repos[0].defaultHeadSha, SHA_A)
  assert.equal(c.status().output.catalogVersion, 1, 'refresh does not apply')
  const applied = c.applySnapshot(r.output.proposal)
  assert.equal(applied.output.catalogVersion, 2)

  const forbidden = createGithubClient({ env: {}, transport: fakeGithubTransport({ 'GET /repos/antonioportfelli-boop/FRAME.9': { status: 403, headers: {}, body: {} } }) })
  const f = await c.refreshGithub(forbidden, { repos: [FRAME9], surveyedAt: LATER_TS })
  assert.equal(f.status, 'fail_closed')
  assert.equal(f.reason, 'http_403')
  assert.equal((await c.refreshGithub(null, { surveyedAt: LATER_TS })).reason, 'transport_forbidden')
  const none = await c.refreshGithub(gh, { repos: ['antonioportfelli-boop/KRATT-PRIME'], surveyedAt: LATER_TS })
  assert.equal(none.status, 'reject')
  assert.equal(none.reason, 'refresh_failed')

  const nl = createNetlifyClient({ env: {}, transport: fakeNetlifyTransport({ 'get-projects': { status: 200, body: [] } }) })
  const n = await c.refreshNetlify(nl, { surveyedAt: LATER_TS })
  assert.equal(n.status, 'ok')
  assert.equal(n.output.proposal, null)

  const o = c.refreshOpenai({ models: ['gpt-4o', 'o3'] }, { surveyedAt: LATER_TS })
  assert.equal(o.status, 'ok')
  assert.deepEqual(o.output.added, ['o3'])
})

test('webhook verifies, proposes, and never logs the secret', () => {
  const c = service()
  const r = buildReceipt({
    id: 'nxr_00000000000000000000000000000001',
    nonce: 'nxn_00000000000000000000000000000001',
    ts: '2026-11-29T05:00:00.000Z',
    source: 'github',
    type: 'github.push',
    repo: FRAME9,
    ref: 'refs/heads/main',
    payload: { after: SHA_A },
    secret: TEST_SECRET,
  })
  const env = c.webhook(JSON.stringify(r), {}, { secret: TEST_SECRET, now: Date.parse('2026-11-29T05:01:00Z'), seenNonces: new Set() })
  assertEnvelope(env)
  assert.equal(env.status, 'ok')
  assert.equal(env.output.proposal.repos[0].defaultHeadSha, SHA_A)
  assert.equal(c.webhook(JSON.stringify(r), {}, { secret: 'wrong', now: Date.parse('2026-11-29T05:01:00Z') }).reason, 'signature_invalid')
  assert.equal(c.webhook(JSON.stringify(r), {}, { secret: TEST_SECRET, now: Date.parse('2026-11-29T06:01:00Z') }).status, 'reject')
  assert.ok(!JSON.stringify(c.audit.list()).includes(TEST_SECRET))
  assert.ok(c.audit.list().some((e) => e.kind === 'webhook'))
})

test('every denied method fails closed, even with approval flags and a token in args', () => {
  const c = service()
  for (const method of Object.keys(DENIED_METHODS)) {
    const env = c[method]({ humanApproved: true, token: 'ghp_abcdefghijklmnop', force: true })
    assertEnvelope(env)
    assert.equal(env.status, 'fail_closed', method)
    assert.equal(env.action, 'deny', method)
    assert.equal(env.reason, 'denied_side_effect', method)
    assert.equal(env.receipt, null)
  }
  assert.ok(!JSON.stringify(c.audit.list()).includes('ghp_abcdefghijklmnop'))
  assert.equal(c.audit.list().filter((e) => e.kind === 'deny').length, Object.keys(DENIED_METHODS).length)
})

test('deny receipts are HMAC-signed when a receipt secret is injected', () => {
  const c = service({ receiptSecret: TEST_SECRET })
  const env = c.merge({ requestId: 'merge-1' })
  assert.equal(env.reason, 'denied_side_effect')
  const r = env.receipt
  assert.equal(r.type, 'nx.deny')
  assert.equal(r.source, 'nx')
  assert.equal(r.status, 'fail_closed')
  assert.equal(r.requestId, 'merge-1')
  assert.deepEqual({ ...r.payloadRedacted }, { method: 'merge', operation: 'merge', reason: 'denied_side_effect' })
  const expected = hmacSha256Hex(TEST_SECRET, canonicalize({ id: r.id, ts: r.ts, source: r.source, type: r.type, payloadRedacted: r.payloadRedacted, nonce: r.nonce }))
  assert.equal(r.signature.hex, expected)
  const again = service({ receiptSecret: TEST_SECRET }).merge({ requestId: 'merge-1' })
  assert.equal(JSON.stringify(again), JSON.stringify(env))
})

test('audit log is hash-chained and verifies', () => {
  const c = service()
  c.status()
  c.getRepo(FRAME9)
  c.deploy()
  c.search('colour:red')
  const entries = c.audit.list()
  assert.equal(entries.length, 4)
  assert.deepEqual(entries.map((e) => e.seq), [1, 2, 3, 4])
  assert.deepEqual(entries.map((e) => e.kind), ['client_call', 'client_call', 'deny', 'client_call'])
  assert.deepEqual(entries.map((e) => e.payloadRedacted.method), ['status', 'getRepo', 'deploy', 'search'])
  assert.deepEqual({ ...c.audit.verify() }, { ok: true, breakAt: 0, length: 4 })
})

test('an injected audit sink receives every entry', () => {
  const entries = []
  const sink = { append: (e) => entries.push(e), list: () => entries.slice() }
  const c = service({ auditSink: sink })
  c.status()
  c.publish()
  assert.equal(entries.length, 2)
  assert.equal(c.audit.verify().ok, true)
  entries[0] = { ...entries[0], payloadRedacted: { method: 'forged' } }
  assert.equal(c.audit.verify().ok, false)
  assert.equal(c.audit.verify().breakAt, 1)
})

test('an invalid initial snapshot fails every read closed until a valid one is applied', () => {
  const c = createCatalogService({ snapshot: { format: 'bad' }, clock: fixedClock() })
  const s = c.status()
  assert.equal(s.status, 'ok')
  assert.equal(s.output.catalogVersion, 0)
  assert.equal(s.output.initError, 'unsupported_format')
  assert.equal(c.getRepo(FRAME9).reason, 'invalid_snapshot')
  assert.equal(c.search('').reason, 'invalid_snapshot')
  const fixed = c.applySnapshot(editableSnapshot())
  assert.equal(fixed.status, 'ok')
  assert.equal(fixed.output.catalogVersion, 1)
  assert.equal(c.getRepo(FRAME9).status, 'ok')
  assert.equal(c.status().output.initError, null)
})

test('a throwing clock or odd options never break the service', () => {
  const c = createCatalogService({ clock: () => { throw new Error('clock') }, seed: 5, receiptSecret: '' })
  assert.equal(c.status().status, 'ok')
  assert.equal(c.deploy().receipt, null)
  const d = createCatalogService('not-an-object')
  assert.equal(d.status().output.catalogVersion, 1)
})

test('every reason emitted across a broad call mix is documented', async () => {
  const c = service({ receiptSecret: TEST_SECRET })
  const envs = [
    c.status(),
    c.get('x'),
    c.get(''),
    c.list('nope'),
    c.search('bad:filter'),
    c.checkTarget({ repo: FRAME9, base: 'main' }),
    c.checkTarget({ repo: FRAME9, base: 'dev' }),
    c.checkTarget({ repo: 'antonioportfelli-boop/forbidden-ai-setup' }),
    c.checkTarget({ repo: 'antonioportfelli-boop/Frame-3.9-Main-Hub' }),
    c.checkTarget({ repo: FRAME9, baseSha: 'abc' }),
    c.preview({ repo: FRAME9, prNumber: 1 }),
    c.diff(1, 2),
    c.importJson('{}'),
    c.applySnapshot(mergeSnapshot({}, { remove: ['repo:x/y'] })),
    c.conflicts(),
    c.deploy(),
    await c.ask(createOpenaiAdapter({ env: {} }), { question: 'x', maxTokens: 2 }),
    await c.refreshGithub(null, {}),
  ]
  for (const env of envs) assertEnvelope(env)
})

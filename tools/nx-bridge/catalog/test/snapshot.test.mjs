import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SNAPSHOT_FORMAT, firstSpecificReason, parseSnapshot, planSnapshot, stateFromSnapshot } from '../src/snapshot.mjs'
import { findRepo, findSite, recordsDigest } from '../src/catalog-state.mjs'
import { SURVEY_SNAPSHOT } from '../fixtures/survey-2026-11-29.mjs'
import { LATER_TS, SHA_A, editableSnapshot, surveyState } from './helpers.mjs'

const state = surveyState()
const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'

function merge(parts, extra = {}) {
  return { format: SNAPSHOT_FORMAT, snapshotId: 'merge-1', surveyedAt: LATER_TS, mode: 'merge', ...parts, ...extra }
}

test('stateFromSnapshot builds a sorted, frozen state from the survey', () => {
  const res = stateFromSnapshot(SURVEY_SNAPSHOT)
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'ok')
  assert.equal(res.changed, true)
  const ids = res.state.repos.map((r) => r.id)
  assert.deepEqual(ids, [...ids].sort())
  assert.ok(Object.isFrozen(res.state))
  assert.ok(Object.isFrozen(res.state.repos))
})

test('the same snapshot always yields the same records digest', () => {
  const a = stateFromSnapshot(SURVEY_SNAPSHOT).state
  const shuffled = editableSnapshot()
  shuffled.repos.reverse()
  shuffled.sites.reverse()
  const b = stateFromSnapshot(shuffled).state
  assert.equal(recordsDigest(a), recordsDigest(b))
})

test('parseSnapshot rejects structure problems', () => {
  assert.equal(parseSnapshot(null).ok, false)
  const res = parseSnapshot({ format: 'other', snapshotId: '', surveyedAt: 'today', mode: 'upsert', extra: 1, repos: 'x' })
  const fields = res.errors.map((e) => `${e.field}:${e.code}`).sort()
  assert.deepEqual(fields, ['extra:unknown_field', 'format:unsupported_format', 'mode:enum', 'repos:type', 'snapshotId:format', 'surveyedAt:format'])
})

test('parseSnapshot reports duplicates, including repo case collisions', () => {
  const snap = editableSnapshot()
  snap.repos.push({ ...snap.repos[0], name: 'frame.9' })
  const res = parseSnapshot(snap)
  assert.ok(res.errors.some((e) => e.code === 'duplicate_id'))
})

test('remove is merge-only and must contain record ids', () => {
  const r1 = parseSnapshot({ ...editableSnapshot(), remove: ['repo:a/b'] })
  assert.ok(r1.errors.some((e) => e.field === 'remove' && e.code === 'policy'))
  const r2 = parseSnapshot(merge({}, { remove: ['nope', 7] }))
  assert.equal(r2.errors.filter((e) => e.field === 'remove' && e.code === 'format').length, 2)
  const r3 = parseSnapshot(merge({}, { remove: 'repo:a/b' }))
  assert.ok(r3.errors.some((e) => e.field === 'remove' && e.code === 'type'))
})

test('planSnapshot merge updates one record and keeps the rest', () => {
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const res = planSnapshot(state, merge({ repos: [{ ...apex, notes: 'updated note' }] }))
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(res.reason, 'ok')
  assert.equal(findRepo(res.state, APEX).notes, 'updated note')
  assert.equal(res.state.repos.length, state.repos.length)
  assert.equal(res.state.snapshotId, 'merge-1')
  assert.equal(res.state.surveyedAt, LATER_TS)
})

test('planSnapshot merge with identical records is no_change', () => {
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const res = planSnapshot(state, merge({ repos: [apex] }))
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'no_change')
  assert.equal(res.changed, false)
})

test('planSnapshot merge can remove unlocked records', () => {
  const res = planSnapshot(state, merge({}, { remove: ['repo:antonioportfelli-boop/jubilant-space-meme'] }))
  assert.equal(res.ok, true)
  assert.equal(findRepo(res.state, 'antonioportfelli-boop/jubilant-space-meme'), null)
})

test('removing an unknown record is not_found', () => {
  const res = planSnapshot(state, merge({}, { remove: ['repo:nobody/nothing'] }))
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'not_found')
})

test('removing a site that a binding uses is a dangling_reference', () => {
  const res = planSnapshot(state, merge({}, { remove: ['site:f07f0144-9ba2-40b2-a151-840932c4142f'] }))
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'dangling_reference')
  assert.equal(findSite(state, 'apex-offer-desk').name, 'apex-offer-desk')
})

test('locked KRATT-PRIME cannot be relaxed, unlocked or removed', () => {
  const kratt = editableSnapshot().repos.find((r) => r.owner === 'antonioportfelli-boop' && r.name === 'KRATT-PRIME')
  const relaxed = planSnapshot(state, merge({ repos: [{ ...kratt, targetPolicy: 'allowed', policyLocked: false }] }))
  assert.equal(relaxed.ok, false)
  assert.equal(relaxed.reason, 'policy_locked')
  const unlocked = planSnapshot(state, merge({ repos: [{ ...kratt, policyLocked: false }] }))
  assert.equal(unlocked.reason, 'policy_locked')
  const removed = planSnapshot(state, merge({}, { remove: ['repo:antonioportfelli-boop/KRATT-PRIME'] }))
  assert.equal(removed.reason, 'policy_locked')
})

test('replace mode that drops KRATT-PRIME is refused', () => {
  const snap = editableSnapshot({ snapshotId: 'replace-1', surveyedAt: LATER_TS })
  snap.repos = snap.repos.filter((r) => r.name !== 'KRATT-PRIME')
  const res = planSnapshot(state, snap)
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'policy_locked')
})

test('a brand-new KRATT-PRIME under any owner must be do_not_target', () => {
  const res = planSnapshot(state, merge({ repos: [{ owner: 'someone-new', name: 'kratt-prime', defaultBranch: 'main' }] }))
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'policy_locked')
  const ok = planSnapshot(state, merge({ repos: [{ owner: 'someone-new', name: 'kratt-prime', targetPolicy: 'do_not_target', wave: 'out_of_wave' }] }))
  assert.equal(ok.ok, true)
})

test('auto-deploy in a snapshot is denied', () => {
  const b = editableSnapshot().bindings.find((x) => x.slug === 'apex-offer-desk-site')
  const res = planSnapshot(state, merge({ bindings: [{ ...b, autoDeploy: true }] }))
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'auto_deploy_denied')
})

test('a live model in a snapshot is denied', () => {
  const res = planSnapshot(state, merge({ models: [{ modelId: 'gpt-4o', capabilities: ['chat'], live: true }] }))
  assert.equal(res.reason, 'operational_denied')
})

test('bad SHA in a snapshot is sha_format and nothing is applied', () => {
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const res = planSnapshot(state, merge({ repos: [{ ...apex, workTarget: { branch: 'main', sha: 'ABC' } }] }))
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'sha_format')
  assert.equal(res.state, null)
})

test('stale snapshots are refused unless allowStale', () => {
  const old = merge({}, { surveyedAt: '2026-11-01T00:00:00Z' })
  assert.equal(planSnapshot(state, old).reason, 'stale_snapshot')
  assert.equal(planSnapshot(state, old, { allowStale: true }).ok, true)
})

test('merge drops a differently-cased duplicate of the same repo', () => {
  const lower = { owner: 'antonioportfelli-boop', name: 'jubilant-SPACE-meme', wave: 'out_of_wave' }
  const res = planSnapshot(state, merge({ repos: [lower] }))
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const matches = res.state.repos.filter((r) => r.fullName.toLowerCase() === 'antonioportfelli-boop/jubilant-space-meme')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].name, 'jubilant-SPACE-meme')
})

test('new records can be merged in with a valid binding', () => {
  const res = planSnapshot(
    state,
    merge({
      repos: [{ owner: 'antonioportfelli-boop', name: 'new-lane', wave: 'in_wave', workTarget: { branch: 'main', sha: SHA_A } }],
      bindings: [{ slug: 'new-lane-model', type: 'repo_model', repo: 'antonioportfelli-boop/new-lane', modelId: 'o4-mini', rule: 'test' }],
    }),
  )
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(res.state.bindings.length, 4)
})

test('warnings are returned with a successful plan', () => {
  const res = planSnapshot(
    state,
    merge({ bindings: [{ slug: 'apex-on-kratt', repo: APEX, siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942', productionBranch: 'main', rule: 'test' }] }),
  )
  assert.equal(res.ok, true)
  assert.deepEqual(res.warnings.map((w) => w.code), ['production_target_conflict'])
})

test('firstSpecificReason prefers policy codes over generic ones', () => {
  assert.equal(firstSpecificReason([{ code: 'format' }, { code: 'policy_locked' }], 'x'), 'policy_locked')
  assert.equal(firstSpecificReason([{ code: 'format' }], 'invalid_snapshot'), 'invalid_snapshot')
  assert.equal(firstSpecificReason(undefined, 'fallback'), 'fallback')
})

test('planSnapshot never throws on hostile input', () => {
  const hostile = { format: SNAPSHOT_FORMAT, snapshotId: 'h', surveyedAt: LATER_TS, get repos() { throw new Error('boom') } }
  const res = planSnapshot(state, hostile)
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'malformed_input')
  for (const bad of [undefined, 1, 'x', [], { format: SNAPSHOT_FORMAT }]) assert.equal(planSnapshot(state, bad).ok, false)
})

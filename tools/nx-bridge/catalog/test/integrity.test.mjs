import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkIntegrity, shaInventory } from '../src/integrity.mjs'
import { buildState, withRecords } from '../src/catalog-state.mjs'
import { normalizeBinding, normalizeModel, normalizeRepo, normalizeSite } from '../src/records.mjs'
import { SHA_A, SHA_B, surveyState } from './helpers.mjs'

const state = surveyState()
const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'
const codes = (res) => res.issues.map((i) => `${i.severity}:${i.code}`)

test('survey fixture passes integrity with no warnings', () => {
  const res = checkIntegrity(state)
  assert.equal(res.ok, true)
  assert.deepEqual([...res.errors], [])
  assert.deepEqual([...res.warnings], [])
})

test('shaInventory lists every SHA field and all are well-formed', () => {
  const inv = shaInventory(state)
  assert.equal(inv.length, 9)
  assert.ok(inv.every((x) => x.ok))
  const frame = inv.filter((x) => x.id === 'repo:antonioportfelli-boop/FRAME.9').map((x) => `${x.field}=${x.sha.slice(0, 7)}`)
  assert.deepEqual(frame, ['defaultHeadSha=0582934', 'workTarget.sha=1ca4dcb'])
})

test('tampered record (bad SHA) is reported as sha_format', () => {
  const frame = state.repos.find((r) => r.name === 'FRAME.9')
  const bad = { ...frame, workTarget: { branch: 'Forge.-9', sha: '1ca4dcb' } }
  const s = buildState({ ...state, repos: state.repos.map((r) => (r.id === frame.id ? bad : r)) })
  const res = checkIntegrity(s)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.code === 'sha_format' && e.id === frame.id))
  assert.ok(shaInventory(s).some((x) => !x.ok))
})

test('non-canonical record is reported as invalid_record', () => {
  const site = state.sites[0]
  const s = buildState({ ...state, sites: [{ ...site, customDomain: true }, ...state.sites.slice(1)] })
  const res = checkIntegrity(s)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.code === 'invalid_record' && e.id === site.id))
})

test('duplicate ids and case-insensitive repo collisions', () => {
  const frame = state.repos.find((r) => r.name === 'FRAME.9')
  const s1 = buildState({ ...state, repos: [...state.repos, frame] })
  assert.ok(checkIntegrity(s1).errors.some((e) => e.code === 'duplicate_id' && e.field === 'id'))
  const lower = normalizeRepo({ owner: 'antonioportfelli-boop', name: 'frame.9', defaultBranch: 'main' }).record
  const s2 = buildState({ ...state, repos: [...state.repos, lower] })
  const res = checkIntegrity(s2)
  assert.ok(res.errors.some((e) => e.code === 'duplicate_id' && e.field === 'fullName'))
})

test('duplicate site names, deploy ids and model aliases', () => {
  const twin = normalizeSite({
    siteId: '00000000-0000-4000-8000-000000000009',
    name: 'apex-offer-desk',
    teamId: '6aab12175fc98a1f679e1853',
    primaryUrl: 'https://www.example.org',
    currentDeploy: { id: '6ab86a657189d8ae2f4df66f', state: 'ready' },
  }).record
  const res = checkIntegrity(withRecords(state, [twin]))
  const fields = res.errors.filter((e) => e.code === 'duplicate_id').map((e) => e.field).sort()
  assert.deepEqual(fields, ['currentDeploy.id', 'name'])
  const aliasClash = normalizeModel({ modelId: 'gpt-x', capabilities: ['chat'], aliases: ['gpt-4o'] }).record
  const res2 = checkIntegrity(withRecords(state, [aliasClash]))
  assert.ok(res2.errors.some((e) => e.code === 'duplicate_id' && e.field === 'aliases'))
})

test('KRATT-PRIME with an allowed policy is policy_locked', () => {
  const kratt = state.repos.find((r) => r.id === 'repo:antonioportfelli-boop/KRATT-PRIME')
  const relaxed = normalizeRepo({ ...kratt, targetPolicy: 'allowed', policyLocked: false }).record
  const res = checkIntegrity(withRecords(state, [relaxed]))
  assert.ok(res.errors.some((e) => e.code === 'policy_locked' && e.id === kratt.id))
})

test('work target on default branch with a different head is a warning', () => {
  const apex = state.repos.find((r) => r.fullName === APEX)
  const drift = normalizeRepo({ ...apex, defaultHeadSha: SHA_A, workTarget: { branch: 'main', sha: SHA_B } }).record
  const res = checkIntegrity(withRecords(state, [drift]))
  assert.equal(res.ok, true)
  assert.deepEqual(codes(res), ['warn:base_mismatch'])
})

test('fork with a parent outside the catalog is a warning', () => {
  const fork = normalizeRepo({ owner: 'antonioportfelli-boop', name: 'some-fork', fork: true, parent: 'upstream-owner/some-repo' }).record
  const res = checkIntegrity(withRecords(state, [fork]))
  assert.equal(res.ok, true)
  assert.deepEqual(codes(res), ['warn:dangling_reference'])
})

test('dangling binding is an error; production conflict and SSO are warnings', () => {
  const ghost = normalizeBinding({ slug: 'ghost', repo: 'nobody/ghost', rule: 'r' }).record
  assert.ok(checkIntegrity(withRecords(state, [ghost])).errors.some((e) => e.code === 'dangling_reference'))
  const conflict = normalizeBinding({ slug: 'apex-on-arch', repo: APEX, siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5', productionBranch: 'main', rule: 'r' }).record
  const res = checkIntegrity(withRecords(state, [conflict]))
  assert.equal(res.ok, true)
  assert.deepEqual(codes(res), ['warn:production_target_conflict', 'warn:sso_required'])
})

test('issues are sorted errors-first, then by code, id and field', () => {
  const ghost = normalizeBinding({ slug: 'ghost', repo: 'nobody/ghost', rule: 'r' }).record
  const conflict = normalizeBinding({ slug: 'apex-on-arch', repo: APEX, siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5', productionBranch: 'main', rule: 'r' }).record
  const res = checkIntegrity(withRecords(state, [ghost, conflict]))
  assert.deepEqual(codes(res), ['error:dangling_reference', 'warn:production_target_conflict', 'warn:sso_required'])
})

test('malformed states fail without throwing', () => {
  assert.equal(checkIntegrity(null).ok, false)
  assert.equal(checkIntegrity({ repos: 'x', sites: [], models: [], bindings: [] }).errors[0].field, 'repos')
  const junk = buildState({ ...state, repos: [...state.repos, { kind: 'repo', id: 'repo:x/y' }] })
  assert.equal(checkIntegrity(junk).ok, false)
  const unknownKind = buildState({ ...state, models: [...state.models, { kind: 'volume', id: 'model:z' }] })
  assert.equal(checkIntegrity(unknownKind).ok, false)
})

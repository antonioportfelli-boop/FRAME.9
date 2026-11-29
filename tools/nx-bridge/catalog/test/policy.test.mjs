/**
 * Target policy, with particular weight on the "do not target KRATT-PRIME"
 * helpers: every spelling of the repo must be refused, and no snapshot can
 * lift the static block.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_SIDE_EFFECTS,
  CATALOG_SIDE_EFFECTS,
  STATIC_DO_NOT_TARGET_REPOS,
  checkOperational,
  checkTarget,
  denySideEffect,
  doNotTargetRepos,
  isDoNotTarget,
  isProtectedDefault,
  resolveWorkTarget,
  targetEnvelope,
} from '../src/policy.mjs'
import { DENIED_SIDE_EFFECTS } from '../_common/integration-api.mjs'
import { withRecords } from '../src/catalog-state.mjs'
import { normalizeRepo } from '../src/records.mjs'
import { SHA_A, surveyState } from './helpers.mjs'

const state = surveyState()
const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const FORGE_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'

test('KRATT-PRIME is do-not-target in every spelling, with or without a state', () => {
  const spellings = [
    'antonioportfelli-boop/KRATT-PRIME',
    '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
    'antonioportfelli-boop/kratt-prime',
    'KRATT-PRIME',
    'kratt-prime',
    ' KRATT-PRIME ',
    'KRATT-PRIME.git',
    'https://github.com/antonioportfelli-boop/KRATT-PRIME',
    'https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME.git',
    'git@github.com:antonioportfelli-boop/KRATT-PRIME.git',
    'someone-else/Kratt-Prime',
  ]
  for (const s of spellings) {
    assert.equal(isDoNotTarget(s), true, `static: ${s}`)
    assert.equal(isDoNotTarget(s, state), true, `with state: ${s}`)
  }
})

test('similar names are not caught by the static list', () => {
  for (const s of ['antonioportfelli-boop/KRATT-PRIME-2', 'antonioportfelli-boop/KRATT', 'kratt-fabric', FRAME9, 'tools/kratt-prime/x']) {
    assert.equal(isDoNotTarget(s), false, s)
  }
  assert.equal(isDoNotTarget(null), false)
  assert.equal(isDoNotTarget(42), false)
})

test('a record marked do_not_target counts even if not on the static list', () => {
  const extra = normalizeRepo({ owner: 'antonioportfelli-boop', name: 'private-x', targetPolicy: 'do_not_target' }).record
  const s = withRecords(state, [extra])
  assert.equal(isDoNotTarget('antonioportfelli-boop/private-x'), false)
  assert.equal(isDoNotTarget('antonioportfelli-boop/private-x', s), true)
})

test('static do-not-target repos are all in the survey and all do_not_target', () => {
  for (const full of STATIC_DO_NOT_TARGET_REPOS) {
    const d = checkTarget(state, { repo: full })
    assert.equal(d.allowed, false)
    assert.equal(d.reason, 'do_not_target')
  }
  assert.deepEqual(
    doNotTargetRepos(state).map((r) => r.fullName).sort(),
    [...STATIC_DO_NOT_TARGET_REPOS].sort(),
  )
})

test('checkTarget refuses KRATT-PRIME even with an explicit base and SHA', () => {
  const d = checkTarget(state, { repo: 'antonioportfelli-boop/KRATT-PRIME', base: 'main', baseSha: SHA_A })
  assert.equal(d.allowed, false)
  assert.equal(d.reason, 'do_not_target')
})

test('checkTarget refuses KRATT-PRIME even when absent from the catalog', () => {
  const s = withRecords(state, [], ['repo:antonioportfelli-boop/KRATT-PRIME', 'repo:3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME'])
  assert.equal(checkTarget(s, { repo: 'antonioportfelli-boop/KRATT-PRIME' }).reason, 'do_not_target')
})

test('FRAME.9 targets Forge.-9 at the pinned SHA', () => {
  const d = checkTarget(state, { repo: FRAME9, base: 'Forge.-9', baseSha: FORGE_SHA })
  assert.equal(d.allowed, true)
  assert.equal(d.reason, 'ok')
  assert.deepEqual({ ...d.target }, { branch: 'Forge.-9', sha: FORGE_SHA })
  assert.deepEqual({ ...resolveWorkTarget(state, FRAME9) }, { repo: FRAME9, branch: 'Forge.-9', sha: FORGE_SHA })
})

test('FRAME.9 main is main_target_denied; other bases are base_mismatch', () => {
  assert.equal(checkTarget(state, { repo: FRAME9, base: 'main' }).reason, 'main_target_denied')
  assert.equal(checkTarget(state, { repo: FRAME9, base: 'develop' }).reason, 'base_mismatch')
  assert.equal(checkTarget(state, { repo: FRAME9, base: 'Forge.-9', baseSha: SHA_A }).reason, 'base_mismatch')
  assert.equal(checkTarget(state, { repo: FRAME9, base: 'Forge.-9', baseSha: '1ca4dcb' }).reason, 'sha_format')
  assert.equal(checkTarget(state, { repo: FRAME9, base: 'bad..branch' }).reason, 'malformed_input')
})

test('org repos in wave target main', () => {
  for (const name of ['STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-', 'STEEL-AURA-ULTIMA', 'APEX-OFFER-DESK']) {
    const d = checkTarget(state, { repo: `3XTRINITY-CORPORATION-AND-SOFTWARE/${name}`, base: 'main' })
    assert.equal(d.allowed, true, name)
    assert.equal(d.target.branch, 'main')
  }
})

test('out-of-wave, catalog-only and unknown repos are refused with distinct reasons', () => {
  assert.equal(checkTarget(state, { repo: 'antonioportfelli-boop/jubilant-space-meme' }).reason, 'out_of_wave')
  assert.equal(checkTarget(state, { repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/ETHER.-NET9' }).reason, 'out_of_wave')
  assert.equal(checkTarget(state, { repo: 'antonioportfelli-boop/Frame-3.9-Main-Hub' }).reason, 'catalog_only')
  assert.equal(checkTarget(state, { repo: 'antonioportfelli-boop/unknown' }).reason, 'unknown_repo')
  assert.equal(resolveWorkTarget(state, 'antonioportfelli-boop/Frame-3.9-Main-Hub'), null)
})

test('checkTarget input validation never throws', () => {
  for (const bad of [null, undefined, 'FRAME.9', 42, { repo: 42 }, { repo: '' }, { repo: 'nope' }]) {
    assert.equal(checkTarget(state, bad).reason, 'malformed_input', JSON.stringify(bad))
  }
  assert.equal(checkTarget(null, { repo: FRAME9 }).reason, 'unknown_repo')
})

test('lookups are case-insensitive and accept URLs', () => {
  assert.equal(checkTarget(state, { repo: 'ANTONIOPORTFELLI-BOOP/frame.9', base: 'Forge.-9' }).allowed, true)
  assert.equal(checkTarget(state, { repo: 'https://github.com/antonioportfelli-boop/FRAME.9.git' }).allowed, true)
})

test('targetEnvelope wraps decisions in nx envelopes', () => {
  const okEnv = targetEnvelope(state, { repo: FRAME9 }, { requestId: 'r1', seed: 's' })
  assert.equal(okEnv.status, 'ok')
  assert.equal(okEnv.operational, false)
  assert.deepEqual({ ...okEnv.output }, { repo: FRAME9, base: 'Forge.-9', baseSha: FORGE_SHA })
  const dnt = targetEnvelope(state, { repo: 'KRATT-PRIME' })
  assert.equal(dnt.status, 'fail_closed')
  assert.equal(dnt.reason, 'malformed_input')
  const dnt2 = targetEnvelope(state, { repo: 'antonioportfelli-boop/KRATT-PRIME' })
  assert.equal(dnt2.status, 'reject')
  assert.equal(dnt2.reason, 'do_not_target')
  assert.equal(targetEnvelope(state, null).reason, 'malformed_input')
})

test('isProtectedDefault flags main on FRAME.9 only', () => {
  assert.equal(isProtectedDefault(state, FRAME9, 'main'), true)
  assert.equal(isProtectedDefault(state, FRAME9, 'Forge.-9'), false)
  assert.equal(isProtectedDefault(state, '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK', 'main'), false)
  assert.equal(isProtectedDefault(state, 'antonioportfelli-boop/jubilant-space-meme', 'main'), true)
  assert.equal(isProtectedDefault(state, 'nobody/none', 'main'), false)
  assert.equal(isProtectedDefault(state, FRAME9, null), false)
})

test('denySideEffect denies every listed side effect, whatever the flags', () => {
  for (const op of ALL_SIDE_EFFECTS) {
    for (const args of [{}, { humanApproved: true }, { humanApproved: true, token: 'present' }, { force: true, requestId: 'r' }]) {
      const env = denySideEffect(op, args)
      assert.equal(env.status, 'fail_closed', op)
      assert.equal(env.action, 'deny')
      assert.equal(env.reason, 'denied_side_effect')
      assert.equal(env.operational, false)
    }
  }
})

test('denySideEffect treats unknown operations as malformed input', () => {
  assert.equal(denySideEffect('launch_rockets').reason, 'malformed_input')
  assert.equal(denySideEffect(undefined).reason, 'malformed_input')
  assert.equal(denySideEffect('deploy', 'not-an-object').reason, 'denied_side_effect')
})

test('side-effect list covers the kernel list plus catalog extras', () => {
  for (const op of DENIED_SIDE_EFFECTS) assert.ok(ALL_SIDE_EFFECTS.includes(op), op)
  for (const op of CATALOG_SIDE_EFFECTS) assert.ok(ALL_SIDE_EFFECTS.includes(op), op)
  assert.equal(new Set(ALL_SIDE_EFFECTS).size, ALL_SIDE_EFFECTS.length)
})

test('checkOperational only accepts false', () => {
  assert.equal(checkOperational(false).allowed, true)
  for (const v of [true, 'false', 0, null, undefined]) assert.equal(checkOperational(v).reason, 'operational_denied')
})

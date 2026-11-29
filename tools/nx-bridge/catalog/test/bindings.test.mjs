import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  WAVE_BINDING_RULES,
  bindingsTouching,
  branchSlug,
  checkBindingReferences,
  checkWaveRules,
  detectProductionConflicts,
  detectSsoWarnings,
  previewPlan,
  productionTargetKey,
  productionTargets,
} from '../src/bindings.mjs'
import { withRecords } from '../src/catalog-state.mjs'
import { normalizeBinding, normalizeRepo } from '../src/records.mjs'
import { surveyState } from './helpers.mjs'

const state = surveyState()
const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'
const FRAME9 = 'antonioportfelli-boop/FRAME.9'
const APEX_SITE = 'f07f0144-9ba2-40b2-a151-840932c4142f'
const KRATT_SITE = '1082c1a5-9e71-43ca-a70d-cf4c1c30c942'
const ARCH_SITE = '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5'

function binding(input) {
  const res = normalizeBinding(input)
  assert.ok(res.ok, JSON.stringify(res.errors))
  return res.record
}

test('wave rules pass on the survey fixture', () => {
  const res = checkWaveRules(state)
  assert.equal(res.ok, true)
  assert.deepEqual(res.results.map((r) => r.ruleId), WAVE_BINDING_RULES.map((r) => r.id))
})

test('wave rule apex-site fails when the APEX binding is removed', () => {
  const s = withRecords(state, [], ['binding:apex-offer-desk-site'])
  const res = checkWaveRules(s)
  assert.equal(res.ok, false)
  const apex = res.results.find((r) => r.ruleId === 'apex-site')
  assert.equal(apex.ok, false)
  assert.match(apex.message, /no binding/)
})

test('wave rule apex-site fails when the APEX binding uses the wrong mode', () => {
  const manual = binding({ slug: 'apex-offer-desk-site', repo: APEX, siteId: APEX_SITE, deployMode: 'manual', productionBranch: 'main', rule: 'r' })
  const res = checkWaveRules(withRecords(state, [manual]))
  assert.equal(res.results.find((r) => r.ruleId === 'apex-site').ok, false)
})

test('wave rule frame9-no-auto-deploy fails when FRAME.9 is bound to a site', () => {
  const s = withRecords(state, [binding({ slug: 'frame9-site', repo: FRAME9, siteId: KRATT_SITE, rule: 'r' })])
  const res = checkWaveRules(s)
  const r = res.results.find((x) => x.ruleId === 'frame9-no-auto-deploy')
  assert.equal(r.ok, false)
  assert.match(r.message, /bound to 1 site/)
})

test('wave rule frame9-no-auto-deploy fails without the explicit no-deploy binding', () => {
  const s = withRecords(state, [], ['binding:frame9-no-deploy'])
  const r = checkWaveRules(s).results.find((x) => x.ruleId === 'frame9-no-auto-deploy')
  assert.equal(r.ok, false)
  assert.match(r.message, /explicit no-deploy/)
})

test('custom rules: missing repo, missing site, unknown expectation', () => {
  const res = checkWaveRules(state, [
    { id: 'a', repo: 'x/y', expect: 'site', siteName: 'nope' },
    { id: 'b', repo: APEX, expect: 'site', siteName: 'nope' },
    { id: 'c', repo: APEX, expect: 'banana' },
  ])
  assert.equal(res.ok, false)
  assert.deepEqual(res.results.map((r) => r.ok), [false, false, false])
  assert.match(res.results[0].message, /missing/)
  assert.match(res.results[1].message, /site nope missing/)
  assert.match(res.results[2].message, /unknown rule/)
})

test('productionTargetKey only for repo_site with site and branch', () => {
  const apex = state.bindings.find((b) => b.slug === 'apex-offer-desk-site')
  assert.equal(productionTargetKey(apex), '3xtrinity-corporation-and-software/apex-offer-desk#main')
  assert.equal(productionTargetKey(state.bindings.find((b) => b.slug === 'frame9-no-deploy')), null)
  assert.equal(productionTargetKey(state.bindings.find((b) => b.slug === 'frame9-mock-model')), null)
  assert.equal(productionTargetKey(null), null)
  assert.equal(productionTargets(state).size, 1)
})

test('no production conflicts in the survey fixture', () => {
  assert.deepEqual(detectProductionConflicts(state), [])
})

test('two sites on the same production target produce one warning', () => {
  const second = binding({ slug: 'apex-on-kratt', repo: APEX, siteId: KRATT_SITE, productionBranch: 'main', rule: 'r' })
  const warnings = detectProductionConflicts(withRecords(state, [second]))
  assert.equal(warnings.length, 1)
  const w = warnings[0]
  assert.equal(w.severity, 'warn')
  assert.equal(w.code, 'production_target_conflict')
  assert.equal(w.target, '3xtrinity-corporation-and-software/apex-offer-desk#main')
  assert.deepEqual([...w.siteIds], [KRATT_SITE, APEX_SITE].sort())
  assert.deepEqual([...w.bindingIds], ['binding:apex-offer-desk-site', 'binding:apex-on-kratt'])
})

test('same site twice on one target is redundant, not a conflict; other branches are separate', () => {
  const dup = binding({ slug: 'apex-dup', repo: APEX, siteId: APEX_SITE, productionBranch: 'main', rule: 'r' })
  assert.deepEqual(detectProductionConflicts(withRecords(state, [dup])), [])
  const otherBranch = binding({ slug: 'apex-staging', repo: APEX, siteId: KRATT_SITE, productionBranch: 'staging', rule: 'r' })
  assert.deepEqual(detectProductionConflicts(withRecords(state, [otherBranch])), [])
})

test('conflict detection is case-insensitive on repo names', () => {
  const lower = binding({ slug: 'apex-lower', repo: APEX.toLowerCase(), siteId: KRATT_SITE, productionBranch: 'main', rule: 'r' })
  assert.equal(detectProductionConflicts(withRecords(state, [lower])).length, 1)
})

test('SSO warning for bindings to architect-3xtrinity', () => {
  assert.deepEqual(detectSsoWarnings(state), [])
  const s = withRecords(state, [binding({ slug: 'steel-arch', repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA', siteId: ARCH_SITE, rule: 'r' })])
  const w = detectSsoWarnings(s)
  assert.equal(w.length, 1)
  assert.equal(w[0].code, 'sso_required')
  assert.equal(w[0].bindingId, 'binding:steel-arch')
})

test('checkBindingReferences finds dangling repo, site and model references', () => {
  assert.deepEqual(checkBindingReferences(state), [])
  const s = withRecords(state, [
    binding({ slug: 'ghost-repo', repo: 'nobody/ghost', rule: 'r' }),
    binding({ slug: 'ghost-site', repo: APEX, siteId: '00000000-0000-4000-8000-000000000000', rule: 'r' }),
    binding({ slug: 'ghost-model', type: 'repo_model', repo: APEX, modelId: 'gpt-9', rule: 'r' }),
  ])
  const issues = checkBindingReferences(s).map((i) => `${i.id}:${i.field}:${i.code}`)
  assert.deepEqual(issues.sort(), [
    'binding:ghost-model:modelId:dangling_reference',
    'binding:ghost-repo:repo:dangling_reference',
    'binding:ghost-site:siteId:dangling_reference',
  ])
})

test('checkBindingReferences flags bindings to do-not-target repos', () => {
  const s = withRecords(state, [binding({ slug: 'kratt', repo: 'antonioportfelli-boop/KRATT-PRIME', rule: 'r' })])
  const issues = checkBindingReferences(s)
  assert.deepEqual(issues.map((i) => i.code), ['do_not_target'])
})

test('previewPlan predicts deploy-preview metadata for APEX without deploying', () => {
  const res = previewPlan(state, { repo: APEX, prNumber: 12 })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'ok')
  assert.equal(res.plan.context, 'deploy-preview')
  assert.equal(res.plan.previewUrl, 'https://deploy-preview-12--apex-offer-desk.netlify.app')
  assert.equal(res.plan.willDeploy, false)
  assert.equal(res.plan.autoDeploy, false)
  assert.ok(Object.isFrozen(res.plan))
})

test('previewPlan for a branch uses the branch slug', () => {
  const res = previewPlan(state, { repo: APEX, branch: 'feat/nx-bridge-apex-netlify-openai' })
  assert.equal(res.plan.context, 'branch')
  assert.equal(res.plan.previewHost, 'feat-nx-bridge-apex-netlify-openai--apex-offer-desk.netlify.app')
})

test('previewPlan refuses FRAME.9 (no deploy target) and KRATT-PRIME', () => {
  assert.equal(previewPlan(state, { repo: FRAME9, prNumber: 1 }).reason, 'no_deploy_target')
  assert.equal(previewPlan(state, { repo: 'antonioportfelli-boop/KRATT-PRIME', prNumber: 1 }).reason, 'do_not_target')
  assert.equal(previewPlan(state, { repo: 'nobody/none', prNumber: 1 }).reason, 'unknown_repo')
})

test('previewPlan input validation', () => {
  for (const args of [{}, { repo: APEX }, { repo: APEX, prNumber: 0 }, { repo: APEX, prNumber: 1.5 }, { repo: APEX, branch: 'a..b' }, { repo: 7, prNumber: 1 }]) {
    assert.equal(previewPlan(state, args).reason, 'malformed_input', JSON.stringify(args))
  }
  assert.equal(previewPlan(state).reason, 'malformed_input')
})

test('previewPlan warns on SSO-protected sites', () => {
  const s = withRecords(state, [
    normalizeRepo({ owner: 'antonioportfelli-boop', name: 'arch', wave: 'in_wave', workTarget: { branch: 'main', sha: 'd'.repeat(40) } }).record,
    binding({ slug: 'arch-site', repo: 'antonioportfelli-boop/arch', siteId: ARCH_SITE, rule: 'r' }),
  ])
  const res = previewPlan(s, { repo: 'antonioportfelli-boop/arch', prNumber: 2 })
  assert.equal(res.ok, true)
  assert.equal(res.reason, 'sso_required')
  assert.equal(res.plan.ssoRequired, true)
})

test('branchSlug follows Netlify subdomain rules', () => {
  assert.equal(branchSlug('Feature/My_Branch'), 'feature-my-branch')
  assert.equal(branchSlug('--x--'), 'x')
  assert.equal(branchSlug('a'.repeat(50)).length, 37)
  assert.equal(branchSlug(`${'a'.repeat(36)}-b`), 'a'.repeat(36))
  assert.equal(branchSlug(null), '')
})

test('bindingsTouching finds bindings by repo, site or model', () => {
  assert.deepEqual(bindingsTouching(state, FRAME9).map((b) => b.slug).sort(), ['frame9-mock-model', 'frame9-no-deploy'])
  assert.deepEqual(bindingsTouching(state, 'apex-offer-desk').map((b) => b.slug), ['apex-offer-desk-site'])
  assert.deepEqual(bindingsTouching(state, 'gpt-4o-mini').map((b) => b.slug), ['frame9-mock-model'])
  assert.deepEqual(bindingsTouching(state, 'kratt-fabric'), [])
  assert.deepEqual(bindingsTouching(state, ''), [])
})

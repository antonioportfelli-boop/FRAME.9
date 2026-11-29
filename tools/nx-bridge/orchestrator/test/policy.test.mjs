import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DENIED_SIDE_EFFECTS } from '../_common/integration-api.mjs'
import { REQUESTABLE_SIDE_EFFECTS } from '../src/events.mjs'
import { ALLOWED_CAPABILITIES, DENIED_CAPABILITIES, SIDE_EFFECT_CAPABILITY, createPolicy } from '../src/policy.mjs'

test('read and preview_meta capabilities are allowed with the right action', () => {
  const p = createPolicy()
  assert.deepEqual([p.decide({ capability: 'github.read' }).allowed, p.decide({ capability: 'github.read' }).action], [true, 'read'])
  assert.equal(p.decide({ capability: 'netlify.preview_meta' }).action, 'preview_meta')
  assert.equal(p.decide({ capability: 'openai.complete_mock' }).action, 'complete')
})

test('every denied capability denies with denied_side_effect', () => {
  const p = createPolicy()
  for (const cap of Object.keys(DENIED_CAPABILITIES)) {
    const d = p.decide({ capability: cap })
    assert.equal(d.allowed, false, cap)
    assert.equal(d.action, 'deny')
    assert.equal(d.reason, 'denied_side_effect')
    assert.equal(d.detail, 'live_side_effect')
  }
})

test('humanApproved=true never turns a deny into an allow', () => {
  const p = createPolicy()
  for (const cap of Object.keys(DENIED_CAPABILITIES)) {
    const d = p.decide({ capability: cap, humanApproved: true })
    assert.equal(d.allowed, false, cap)
    assert.equal(d.reason, 'denied_side_effect')
    assert.equal(d.detail, 'human_approval_insufficient')
  }
})

test('unknown capabilities are denied by default', () => {
  const p = createPolicy()
  const d = p.decide({ capability: 'stripe.charge' })
  assert.deepEqual([d.allowed, d.reason, d.detail, d.rule], [false, 'policy_denied', 'unknown_capability', 'deny.default'])
  assert.equal(p.decide({}).allowed, false)
  assert.equal(p.decide(null).allowed, false)
})

test('overrides can tighten but never loosen', () => {
  const p = createPolicy({ overrides: { 'github.read': 'deny', 'netlify.deploy': 'allow', 'github.merge': 'allow' } })
  const r = p.decide({ capability: 'github.read' })
  assert.deepEqual([r.allowed, r.reason, r.detail], [false, 'policy_denied', 'override_tightened'])
  assert.equal(p.decide({ capability: 'netlify.deploy' }).allowed, false)
  assert.equal(p.decide({ capability: 'github.merge' }).allowed, false)
  assert.deepEqual(p.escalationAttempts().sort(), ['github.merge', 'netlify.deploy'])
  assert.deepEqual(p.tightened(), ['github.read'])
})

test('every requestable side effect maps to a denied capability', () => {
  const p = createPolicy()
  for (const effect of REQUESTABLE_SIDE_EFFECTS) {
    assert.ok(SIDE_EFFECT_CAPABILITY[effect], effect)
    const d = p.decideSideEffect(effect, true)
    assert.equal(d.allowed, false, effect)
    assert.equal(d.reason, 'denied_side_effect')
  }
})

test('the frozen kernel DENIED_SIDE_EFFECTS list is fully covered', () => {
  for (const effect of DENIED_SIDE_EFFECTS) assert.ok(SIDE_EFFECT_CAPABILITY[effect], effect)
})

test('unknown side-effect names are denied as unknown capabilities', () => {
  const d = createPolicy().decideSideEffect('teleport')
  assert.deepEqual([d.allowed, d.reason], [false, 'policy_denied'])
})

test('decisions are frozen and logged; stats count them', () => {
  const p = createPolicy()
  const d = p.decide({ capability: 'github.read' })
  assert.ok(Object.isFrozen(d))
  p.decide({ capability: 'github.merge' })
  p.decide({ capability: 'netlify.deploy' })
  assert.deepEqual(p.stats(), { allow: 1, deny: 2, total: 3 })
  assert.equal(p.decisions().length, 3)
})

test('table lists every capability with humanApprovalChangesVerdict=false', () => {
  const rows = createPolicy().table()
  assert.equal(rows.length, Object.keys(ALLOWED_CAPABILITIES).length + Object.keys(DENIED_CAPABILITIES).length)
  for (const r of rows) assert.equal(r.humanApprovalChangesVerdict, false)
  const sorted = rows.map((r) => r.capability)
  assert.deepEqual(sorted, sorted.slice().sort((a, b) => a.localeCompare(b)))
  assert.equal(rows.find((r) => r.capability === 'netlify.deploy').verdict, 'deny')
  assert.equal(rows.find((r) => r.capability === 'github.read').verdict, 'allow')
})

test('allowed and denied capability sets are disjoint', () => {
  for (const cap of Object.keys(ALLOWED_CAPABILITIES)) assert.equal(Object.prototype.hasOwnProperty.call(DENIED_CAPABILITIES, cap), false, cap)
})

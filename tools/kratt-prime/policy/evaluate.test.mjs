import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate } from './evaluate.mjs'
import { DISABLED_AGENT_IDS, ALWAYS_DENIED_ACTIONS } from './actions.mjs'
import { REDACTED } from './secrets.mjs'

const baseRun = {
  requestId: 'req-1',
  action: 'run',
  offline: true,
  agentId: 'kratt-01',
  actorId: 'reviewer-a',
  validatorId: 'reviewer-b',
}

function assertFrozen(result) {
  assert.equal(Object.isFrozen(result), true)
  assert.equal(result.operational, false)
}

test('default deny for missing, unknown, compete, and adapt requests', () => {
  for (const request of [{}, { action: 'unknown' }, { action: 'compete', offline: true }, { action: 'adapt', offline: true }]) {
    const result = evaluate({ ...request, actorId: 'a', validatorId: 'b' })
    assertFrozen(result)
    assert.equal(result.allowed, false)
    assert.equal(result.status, 'deny')
    assert.equal(result.reason, 'default_deny')
    assert.equal(result.advisory, null)
  }
})

test('offline run on a disabled agent returns advisory allow with inverse and advisory.offline', () => {
  const result = evaluate(baseRun)
  assertFrozen(result)
  assert.equal(result.status, 'advisory')
  assert.equal(result.allowed, true)
  assert.equal(result.operational, false)
  assert.deepEqual(result.advisory, { offline: true })
  assert.equal(result.action, 'run')
  assert.equal(result.agentId, 'kratt-01')
  assert.ok(result.inverse)
  assert.match(result.inverse.description, /Revoke advisory offline run allow for agent kratt-01/)
  assert.equal(result.inverse.action, 'revoke_advisory')
  assert.equal(result.inverse.agentId, 'kratt-01')
  assert.equal(result.inverse.requestId, 'req-1')
})

test('every disabled slot can receive an advisory offline run', () => {
  for (const agentId of DISABLED_AGENT_IDS) {
    const result = evaluate({ ...baseRun, agentId, requestId: `req-${agentId}` })
    assert.equal(result.status, 'advisory')
    assert.equal(result.allowed, true)
    assert.equal(result.advisory.offline, true)
    assert.equal(result.operational, false)
    assert.equal(result.agentId, agentId)
  }
})

test('side-effect flags block advisory allow on an otherwise valid offline run', () => {
  for (const extra of [
    { sideEffect: true },
    { execute: true },
    { write: true },
    { persist: true },
    { network: true },
    { send: true },
    { effects: ['write'] },
  ]) {
    const result = evaluate({ ...baseRun, ...extra })
    assertFrozen(result)
    assert.equal(result.allowed, false)
    assert.equal(result.status, 'deny')
    assert.equal(result.reason, 'side_effect_blocked')
    assert.equal(result.advisory, null)
  }
})

test('human approval cannot activate, deploy, enable an agent, or use a live integration', () => {
  const denied = [
    { action: 'activate', humanApproved: true },
    { action: 'deploy', humanApproved: true },
    { action: 'enable_agent', humanApproved: true, agentId: 'kratt-01' },
    { action: 'live', humanApproved: true },
    { action: 'live_integration', humanApproved: true },
    { action: 'run', offline: true, agentId: 'kratt-01', live: true, humanApproved: true },
    { action: 'Activate', humanApproved: true, actorId: 'x', validatorId: 'y' },
    { action: 'enableAgent', humanApproved: true },
  ]
  for (const request of denied) {
    const result = evaluate({ actorId: 'a', validatorId: 'b', ...request })
    assertFrozen(result)
    assert.equal(result.allowed, false)
    assert.equal(result.status, 'deny')
    assert.equal(result.reason, 'activation_denied')
    assert.ok(ALWAYS_DENIED_ACTIONS.includes(result.action) || result.action === 'live')
  }
})

test('actorId === validatorId is denied even for an otherwise valid offline run', () => {
  const result = evaluate({ ...baseRun, actorId: 'same-id', validatorId: 'same-id' })
  assertFrozen(result)
  assert.equal(result.allowed, false)
  assert.equal(result.status, 'deny')
  assert.equal(result.reason, 'self_approval_denied')
})

test('token-like keys and values are rejected and redacted in the log snapshot', () => {
  const cases = [
    { ...baseRun, token: 'not-a-real-token' },
    { ...baseRun, apiKey: 'sk-example' },
    { ...baseRun, password: 'hunter2' },
    { ...baseRun, secret: 's' },
    { ...baseRun, bearer: 'abc' },
    { ...baseRun, note: 'ghp_notarealtokenvalue' },
    { ...baseRun, note: 'sk-not-a-real-key' },
    { ...baseRun, note: 'xoxb-not-a-real-slack-token' },
    { ...baseRun, nested: { access_token: 'abc' } },
    { ...baseRun, header: 'Bearer abc' },
  ]
  for (const request of cases) {
    const result = evaluate(request)
    assertFrozen(result)
    assert.equal(result.allowed, false)
    assert.equal(result.status, 'deny')
    assert.equal(result.reason, 'token_field_rejected')
    const snapshot = JSON.stringify(result.redactedRequest)
    assert.equal(snapshot.includes('not-a-real'), false)
    assert.equal(snapshot.includes('hunter2'), false)
    assert.equal(snapshot.includes('ghp_'), false)
    assert.equal(snapshot.includes('sk-'), false)
    assert.equal(snapshot.includes('xoxb-'), false)
    assert.equal(snapshot.includes('Bearer abc'), false)
    assert.equal(snapshot.includes('access_token') ? snapshot.includes(REDACTED) : true, true)
  }
  const withKey = evaluate({ ...baseRun, apiKey: 'sk-example' })
  assert.equal(withKey.redactedRequest.apiKey, REDACTED)
})

test('hostile, Proxy, throwing-getter, non-plain, cyclic, deep, null-prototype, and array inputs fail closed without throw', () => {
  const throwing = {}
  Object.defineProperty(throwing, 'action', {
    enumerable: true,
    get() {
      throw new Error('boom')
    },
  })
  const cyclic = { action: 'run', offline: true }
  cyclic.self = cyclic
  const deep = { action: 'run' }
  let cursor = deep
  for (let i = 0; i < 20; i++) {
    cursor.child = {}
    cursor = cursor.child
  }
  class Fancy {}
  const inputs = [
    undefined,
    null,
    false,
    '',
    1,
    [],
    [baseRun],
    new Date(),
    new Map(),
    new Fancy(),
    Object.create(null),
    new Proxy({ ...baseRun }, {}),
    throwing,
    cyclic,
    deep,
  ]
  for (const request of inputs) {
    let result
    assert.doesNotThrow(() => {
      result = evaluate(request)
    })
    assertFrozen(result)
    assert.equal(result.allowed, false)
    assert.equal(result.status, 'fail_closed')
    assert.equal(result.operational, false)
    assert.equal(result.advisory, null)
  }
})

test('advisory run still requires a known disabled agent and independent validator ids', () => {
  assert.equal(evaluate({ ...baseRun, agentId: 'kratt-99' }).reason, 'disabled_agent_required')
  assert.equal(evaluate({ ...baseRun, agentId: undefined }).reason, 'disabled_agent_required')
  assert.equal(evaluate({ ...baseRun, offline: undefined }).reason, 'offline_required')
  assert.equal(evaluate({ ...baseRun, actorId: undefined }).reason, 'independent_validation_required')
  assert.equal(evaluate({ ...baseRun, validatorId: undefined }).reason, 'independent_validation_required')
})

test('humanApproved does not promote an advisory run to operational allow', () => {
  const result = evaluate({ ...baseRun, humanApproved: true })
  assert.equal(result.status, 'advisory')
  assert.equal(result.allowed, true)
  assert.equal(result.operational, false)
  assert.deepEqual(result.advisory, { offline: true })
})

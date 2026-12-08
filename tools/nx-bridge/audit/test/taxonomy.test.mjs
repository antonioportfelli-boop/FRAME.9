import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUDIT_KINDS, KIND_SPECS, validateAuditInput, measureDepth, isAuditKind, isDeniedSideEffect, INPUT_FIELDS } from '../src/taxonomy.mjs'
import { VALIDATION_REASONS as V, isKnownReason } from '../src/reason-codes.mjs'
import { inputsByKind, clientCall, FIXTURE_SITE_ID } from './fixtures/builders.mjs'

test('the five kinds match the frozen contract and each has a spec', () => {
  assert.deepEqual([...AUDIT_KINDS], ['client_call', 'webhook', 'deny', 'mock', 'error'])
  for (const k of AUDIT_KINDS) {
    assert.ok(KIND_SPECS[k].required.length > 0, k)
    assert.equal(typeof KIND_SPECS[k].description, 'string')
    assert.equal(isAuditKind(k), true)
  }
  assert.equal(isAuditKind('webhooks'), false)
})

test('one valid input per kind validates and normalizes', () => {
  for (const [kind, input] of Object.entries(inputsByKind())) {
    const r = validateAuditInput(input)
    assert.equal(r.ok, true, `${kind}: ${r.reasons}`)
    assert.equal(r.normalized.kind, kind)
    assert.ok(Object.isFrozen(r))
    assert.ok(Object.isFrozen(r.normalized))
  }
})

test('defaults: actor falls back, requestId empty, repo/siteId null', () => {
  const r = validateAuditInput({ kind: 'mock', payload: { source: 'openai', seed: '' } }, { defaultActor: 'nx-default' })
  assert.equal(r.ok, true)
  assert.equal(r.normalized.actor, 'nx-default')
  assert.equal(r.normalized.requestId, '')
  assert.equal(r.normalized.repo, null)
  assert.equal(r.normalized.siteId, null)
  assert.equal(r.normalized.receiptDigest, null)
})

test('non-object inputs are rejected with input_not_object', () => {
  for (const bad of [null, undefined, 1, 'x', [], new Date(), Object.create({ kind: 'mock' })]) {
    const r = validateAuditInput(bad)
    assert.equal(r.ok, false)
    assert.deepEqual([...r.reasons], [V.inputNotObject])
  }
})

test('common envelope reasons are collected together, de-duplicated', () => {
  const r = validateAuditInput({
    kind: 'teleport',
    actor: 'has space',
    requestId: 'bad id!',
    repo: 'not-a-repo',
    siteId: 'not-a-site',
    payload: [],
    extra: true,
  })
  assert.equal(r.ok, false)
  assert.deepEqual([...r.reasons], [V.unknownField, V.kindInvalid, V.actorInvalid, V.requestIdInvalid, V.repoInvalid, V.siteIdInvalid, V.payloadNotObject])
})

test('field formats: actor, requestId, repo and siteId boundaries', () => {
  const ok = (o) => validateAuditInput(clientCall(o)).ok
  assert.equal(ok({ actor: 'a' }), true)
  assert.equal(ok({ actor: 'bot@3xtrinity/steel:kernel.v2' }), true)
  assert.equal(ok({ actor: 'x'.repeat(128) }), true)
  assert.equal(ok({ actor: 'x'.repeat(129) }), false)
  assert.equal(ok({ actor: '-leading' }), false)
  assert.equal(ok({ requestId: '' }), true)
  assert.equal(ok({ requestId: 'r'.repeat(129) }), false)
  assert.equal(ok({ requestId: 42 }), false)
  assert.equal(ok({ repo: 'owner/name.with-dots_and-dashes' }), true)
  assert.equal(ok({ repo: 'owner/name/extra' }), false)
  assert.equal(ok({ repo: null }), true)
  assert.equal(ok({ siteId: FIXTURE_SITE_ID }), true)
  assert.equal(ok({ siteId: '6b09b607805084bf9ffa1a49' }), true)
  assert.equal(ok({ siteId: FIXTURE_SITE_ID.toUpperCase() }), false)
})

test('client_call payload contract', () => {
  const v = (payload) => validateAuditInput(clientCall({ payload })).reasons
  assert.deepEqual([...v({ source: 'github', operation: 'pulls.list' })], [])
  assert.deepEqual([...v({ source: 'gitlab', operation: 'x' })], [V.sourceInvalid])
  assert.deepEqual([...v({ source: 'nx', operation: 'x' })], [V.sourceInvalid])
  assert.deepEqual([...v({ source: 'netlify' })], [V.operationMissing])
  assert.deepEqual([...v({ source: 'netlify', operation: '9bad' })], [V.operationMissing])
  assert.deepEqual([...v({ source: 'openai', operation: 'complete', method: 'FETCH' })], [V.methodInvalid])
  assert.deepEqual([...v({ source: 'github', operation: 'x', httpStatus: 99 })], [V.httpStatusInvalid])
  assert.deepEqual([...v({ source: 'github', operation: 'x', httpStatus: 600 })], [V.httpStatusInvalid])
  assert.deepEqual([...v({ source: 'github', operation: 'x', httpStatus: 200.5 })], [V.httpStatusInvalid])
  assert.deepEqual([...v({ source: 'github', operation: 'x', durationMs: -1 })], [V.durationInvalid])
  assert.deepEqual([...v({ source: 'github', operation: 'x', durationMs: Infinity })], [V.durationInvalid])
})

test('webhook payload contract and receiptDigest format', () => {
  const base = inputsByKind().webhook
  const v = (over) => validateAuditInput({ ...base, ...over }).reasons
  assert.deepEqual([...v({})], [])
  assert.deepEqual([...v({ payload: { ...base.payload, type: 'github.star' } })], [V.receiptTypeInvalid])
  assert.deepEqual([...v({ payload: { ...base.payload, source: 'slack' } })], [V.sourceInvalid])
  assert.deepEqual([...v({ payload: { ...base.payload, receiptId: '   ' } })], [V.receiptIdMissing])
  assert.deepEqual([...v({ receiptDigest: 'abc' })], [V.receiptDigestInvalid])
  assert.deepEqual([...v({ receiptDigest: 'a'.repeat(64) })], [])
})

test('deny payload contract', () => {
  const base = inputsByKind().deny
  const v = (payload) => validateAuditInput({ ...base, payload }).reasons
  assert.deepEqual([...v({ sideEffect: 'deploy', reason: 'denied_side_effect' })], [])
  assert.deepEqual([...v({ sideEffect: 'audit.delete_entry', reason: 'denied_side_effect' })], [])
  assert.deepEqual([...v({ reason: 'denied_side_effect' })], [V.sideEffectMissing])
  assert.deepEqual([...v({ sideEffect: 'Deploy Now', reason: 'denied_side_effect' })], [V.sideEffectMissing])
  assert.deepEqual([...v({ sideEffect: 'deploy' })], [V.denyReasonMissing])
  assert.deepEqual([...v({ sideEffect: 'deploy', reason: 'Because!' })], [V.denyReasonMissing])
})

test('mock and error payload contracts', () => {
  const mock = (payload) => validateAuditInput({ kind: 'mock', payload }).reasons
  assert.deepEqual([...mock({ source: 'openai', seed: 's' })], [])
  assert.deepEqual([...mock({ source: 'openai' })], [V.seedInvalid])
  assert.deepEqual([...mock({ source: 'openai', seed: 's'.repeat(257) })], [V.seedInvalid])
  assert.deepEqual([...mock({ source: 'anthropic', seed: 's' })], [V.sourceInvalid])
  const err = (payload) => validateAuditInput({ kind: 'error', payload }).reasons
  assert.deepEqual([...err({ code: 'timeout' })], [])
  assert.deepEqual([...err({ code: 'Timeout' })], [V.errorCodeMissing])
  assert.deepEqual([...err({ code: 'timeout', message: 'm'.repeat(1025) })], [V.errorMessageTooLong])
  assert.deepEqual([...err({ code: 'timeout', source: 'ftp' })], [V.sourceInvalid])
})

test('receiptDigest on non-webhook kinds must still be a hex digest', () => {
  assert.equal(validateAuditInput(clientCall({ receiptDigest: 'b'.repeat(64) })).ok, true)
  assert.deepEqual([...validateAuditInput(clientCall({ receiptDigest: 'zz' })).reasons], [V.receiptDigestInvalid])
})

test('payload depth is bounded and cycles are rejected as too deep', () => {
  let deep = {}
  const root = deep
  for (let i = 0; i < 40; i++) {
    deep.x = {}
    deep = deep.x
  }
  const tooDeep = validateAuditInput(clientCall({ payload: { source: 'github', operation: 'x', root } }))
  assert.deepEqual([...tooDeep.reasons], [V.payloadTooDeep])
  const cyc = { source: 'github', operation: 'x' }
  cyc.me = cyc
  assert.deepEqual([...validateAuditInput(clientCall({ payload: cyc })).reasons], [V.payloadTooDeep])
  const custom = validateAuditInput(clientCall({ payload: { source: 'github', operation: 'x', a: { b: { c: 1 } } } }), { maxPayloadDepth: 2 })
  assert.deepEqual([...custom.reasons], [V.payloadTooDeep])
})

test('measureDepth handles scalars, arrays and shared references', () => {
  assert.equal(measureDepth(1), 0)
  assert.equal(measureDepth(null), 0)
  assert.equal(measureDepth([]), 1)
  assert.equal(measureDepth([[[]]]), 3)
  const shared = { a: 1 }
  assert.equal(measureDepth({ x: shared, y: [shared] }), 3)
})

test('every validation reason is a documented code; input fields are frozen', () => {
  for (const code of Object.values(V)) assert.equal(isKnownReason(code), true, code)
  assert.ok(Object.isFrozen(INPUT_FIELDS))
  assert.equal(isDeniedSideEffect('deploy'), true)
  assert.equal(isDeniedSideEffect('read'), false)
})

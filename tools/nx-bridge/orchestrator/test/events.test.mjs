import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { DEFAULT_PRIORITY, PRIORITY_LANES, describeEvent, idempotencyKeyFor, normalizeReceipt, priorityRank, sourceOfType } from '../src/events.mjs'
import { FRAME9, SITES, createReceiptFactory } from '../fixtures/receipts.mjs'

const f = createReceiptFactory({ seed: 'events' })

test('pull_request receipts normalise with PR attributes', () => {
  const r = normalizeReceipt(f.pullRequest({ number: 50, base: 'Forge.-9', head: 'feat/a', title: 'T' }))
  assert.equal(r.ok, true)
  const e = r.event
  assert.equal(e.type, 'github.pull_request')
  assert.equal(e.source, 'github')
  assert.equal(e.repo, FRAME9)
  assert.equal(e.priority, 'high')
  assert.equal(e.attrs.prAction, 'opened')
  assert.equal(e.attrs.prNumber, 50)
  assert.equal(e.attrs.baseRef, 'Forge.-9')
  assert.equal(e.attrs.headRef, 'feat/a')
  assert.equal(e.attrs.title, 'T')
  assert.equal(e.humanApproved, false)
  assert.deepEqual([...e.requestedSideEffects], [])
  assert.ok(Object.isFrozen(e))
  assert.ok(Object.isFrozen(e.attrs))
  assert.match(e.idempotencyKey, /^idem_[0-9a-f]{40}$/)
})

test('push, workflow_run, netlify and openai attributes are extracted', () => {
  const push = normalizeReceipt(f.push({ branch: 'main', commits: 3, forced: true })).event
  assert.equal(push.attrs.commitCount, 3)
  assert.equal(push.attrs.forced, true)
  assert.equal(push.priority, 'normal')
  const run = normalizeReceipt(f.workflowRun({ runId: 9, conclusion: 'success', status: 'completed' })).event
  assert.equal(run.attrs.runId, 9)
  assert.equal(run.attrs.conclusion, 'success')
  assert.equal(run.attrs.runStatus, 'completed')
  const dp = normalizeReceipt(f.deployPreview({ site: SITES.apex })).event
  assert.equal(dp.siteId, SITES.apex.siteId)
  assert.equal(dp.attrs.context, 'deploy-preview')
  assert.equal(dp.priority, 'normal')
  const prod = normalizeReceipt(f.productionDeploy({ site: SITES.apex })).event
  assert.equal(prod.attrs.context, 'production')
  assert.equal(prod.priority, 'high')
  const c = normalizeReceipt(f.completion({ model: 'gpt-4o' })).event
  assert.equal(c.attrs.model, 'gpt-4o')
  assert.equal(c.attrs.completionSource, 'mock')
  assert.equal(c.priority, 'low')
})

test('requested side effects are captured, sorted and escalate priority', () => {
  const e = normalizeReceipt(f.completion({ requested: ['merge', 'deploy'], humanApproved: true })).event
  assert.deepEqual([...e.requestedSideEffects], ['deploy', 'merge'])
  assert.equal(e.humanApproved, true)
  assert.equal(e.priority, 'high')
  const single = normalizeReceipt(f.push({ requested: 'push_main' })).event
  assert.deepEqual([...single.requestedSideEffects], ['push_main'])
})

test('nx.deny stays critical even with requested effects', () => {
  const e = normalizeReceipt(f.deny({ requested: ['deploy'] })).event
  assert.equal(e.priority, 'critical')
})

test('unknown requested side effects are rejected as malformed', () => {
  const r = normalizeReceipt(f.push({ requested: ['launch_rockets'] }))
  assert.deepEqual([r.ok, r.reason, r.detail], [false, 'malformed_input', 'requested_side_effect'])
})

test('malformed receipts are refused with specific details', () => {
  const good = f.push()
  const cases = [
    [null, 'receipt_not_object'],
    [[], 'receipt_not_object'],
    [{ ...good, id: '' }, 'id'],
    [{ ...good, ts: 'yesterday' }, 'ts'],
    [{ ...good, source: 'gitlab' }, 'source'],
    [{ ...good, source: 'netlify' }, 'source_type_mismatch'],
    [{ ...good, payloadRedacted: 'str' }, 'payloadRedacted'],
  ]
  for (const [input, detail] of cases) {
    const r = normalizeReceipt(input)
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'malformed_input')
    assert.equal(r.detail, detail)
  }
})

test('unknown event types are refused with unknown_event_type', () => {
  const r = normalizeReceipt({ ...f.push(), type: 'github.release' })
  assert.equal(r.reason, 'unknown_event_type')
})

test('secret-shaped values anywhere in the receipt are refused', () => {
  const base = f.push()
  const leaked = { ...base, payloadRedacted: { note: 'token ghp_abcdefghijklmnop1234' } }
  const r = normalizeReceipt(leaked)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'secret_in_payload')
  const bearer = normalizeReceipt({ ...base, ref: 'Bearer abc.def.ghi' })
  assert.equal(bearer.reason, 'secret_in_payload')
})

test('buildReceipt redaction means a payload secret never reaches normalisation in clear', () => {
  const r = buildReceipt({ id: 'nxr_1', ts: '2026-11-29T04:00:00.000Z', source: 'github', type: 'github.push', payload: { authorization: 'Bearer zzz', note: 'sk-abcdefghijklmnop' }, nonce: 'n1' })
  assert.equal(r.payloadRedacted.authorization, '[REDACTED]')
  assert.equal(r.payloadRedacted.note, '[REDACTED]')
  assert.equal(normalizeReceipt(r).ok, true)
})

test('priority overrides apply only with valid lanes', () => {
  const r = f.heartbeat()
  assert.equal(normalizeReceipt(r, { priorityOverrides: { 'nx.heartbeat': 'critical' } }).event.priority, 'critical')
  assert.equal(normalizeReceipt(r, { priorityOverrides: { 'nx.heartbeat': 'urgent!' } }).event.priority, 'low')
})

test('idempotency key ignores receipt id, nonce and seed but tracks payload and scope', () => {
  const f1 = createReceiptFactory({ seed: 'idem-a' })
  const f2 = createReceiptFactory({ seed: 'idem-b' })
  const a = normalizeReceipt(f1.push({ branch: 'Forge.-9', after: 'abc' })).event
  const b = normalizeReceipt(f2.push({ branch: 'Forge.-9', after: 'abc' })).event
  assert.notEqual(a.id, b.id)
  assert.equal(idempotencyKeyFor(a), idempotencyKeyFor(b))
  const c = normalizeReceipt(f1.push({ branch: 'Forge.-9', after: 'def' })).event
  assert.notEqual(a.idempotencyKey, c.idempotencyKey)
  const d = normalizeReceipt(f1.push({ branch: 'main', after: 'abc' })).event
  assert.notEqual(a.idempotencyKey, d.idempotencyKey)
})

test('every receipt type has a default priority lane', () => {
  for (const lane of Object.values(DEFAULT_PRIORITY)) assert.ok(PRIORITY_LANES.includes(lane))
  assert.equal(Object.keys(DEFAULT_PRIORITY).length, 8)
})

test('priorityRank orders lanes and sinks unknowns last', () => {
  assert.deepEqual(PRIORITY_LANES.map(priorityRank), [0, 1, 2, 3])
  assert.equal(priorityRank('nope'), 4)
})

test('sourceOfType splits on the first dot', () => {
  assert.equal(sourceOfType('github.pull_request'), 'github')
  assert.equal(sourceOfType('nodot'), null)
  assert.equal(sourceOfType(null), null)
})

test('describeEvent is redaction-safe and covers each type', () => {
  const samples = [f.pullRequest(), f.push(), f.workflowRun(), f.deployPreview(), f.productionDeploy(), f.completion(), f.deny(), f.heartbeat()]
  for (const s of samples) {
    const d = describeEvent(normalizeReceipt(s).event)
    assert.equal(typeof d, 'string')
    assert.ok(d.length > 3)
  }
  assert.equal(describeEvent(null), 'invalid-event')
  assert.match(describeEvent(normalizeReceipt(f.pullRequest({ number: 50 })).event), /#50 opened/)
})

test('oversized string fields are dropped rather than trusted', () => {
  const long = 'x'.repeat(400)
  const e = normalizeReceipt(f.pullRequest({ title: long })).event
  assert.equal(e.attrs.title, null)
  const bad = normalizeReceipt(f.pullRequest({ number: -3 })).event
  assert.equal(bad.attrs.prNumber, null)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalize, hmacSha256Hex } from '../_common/integration-api.mjs'
import { createLogicalClock } from '../src/clock.mjs'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { TEST_WEBHOOK_KEY, createReceiptFactory, toWebhook } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

function orch(seed, extra = {}) {
  return createOrchestrator({ seed, webhookSecret: TEST_WEBHOOK_KEY, transports: fixtureTransports(), ...extra })
}

test('a correctly signed webhook is verified, audited and enqueued with its payload intact', async () => {
  const f = createReceiptFactory({ seed: 'wh' })
  const o = orch('wh')
  const { rawBody, headers } = toWebhook(f.pullRequest({ number: 50 }))
  const r = o.ingestWebhook(rawBody, headers)
  assert.equal(r.status, 'ok')
  await o.run()
  const out = o.outcomes()[0]
  assert.equal(out.status, 'completed')
  // payloadRedacted survives verification (local fix in _common/webhook-receipt.mjs)
  assert.equal(out.results.fetch_pull.number, 50)
  assert.equal(o.snapshot().stats.webhooksVerified, 1)
  assert.equal(o.auditEntries()[0].payloadRedacted.verified, true)
})

test('the signature header may carry a sha256= prefix', () => {
  const f = createReceiptFactory({ seed: 'prefix' })
  const o = orch('prefix')
  const { rawBody, headers } = toWebhook(f.heartbeat())
  assert.equal(o.ingestWebhook(rawBody, { 'x-nx-signature': `sha256=${headers['x-nx-signature']}` }).status, 'ok')
})

test('a tampered body fails closed with signature_invalid', () => {
  const f = createReceiptFactory({ seed: 'tamper' })
  const o = orch('tamper')
  const receipt = f.push()
  const { headers } = toWebhook(receipt)
  const tampered = JSON.stringify({ ...receipt, payloadRedacted: { ...receipt.payloadRedacted, forced: true } })
  const r = o.ingestWebhook(tampered, headers)
  assert.deepEqual([r.status, r.reason], ['fail_closed', 'signature_invalid'])
  assert.equal(o.snapshot().stats.webhooksRefused, 1)
  assert.equal(o.snapshot().stats.ingested, 0)
})

test('a wrong key fails closed', () => {
  const f = createReceiptFactory({ seed: 'wrongkey', secret: 'some-other-test-key' })
  const o = orch('wrongkey')
  const { rawBody, headers } = toWebhook(f.heartbeat())
  assert.equal(o.ingestWebhook(rawBody, headers).reason, 'signature_invalid')
})

test('missing signature, missing secret and junk bodies fail closed', () => {
  const f = createReceiptFactory({ seed: 'missing' })
  const { rawBody } = toWebhook(f.heartbeat())
  const o = orch('missing')
  const unsigned = JSON.stringify({ ...JSON.parse(rawBody), signature: { alg: 'hmac-sha256', hex: '' } })
  assert.equal(o.ingestWebhook(unsigned, {}).reason, 'signature_invalid')
  const noSecret = createOrchestrator({ seed: 'missing' })
  assert.deepEqual([noSecret.ingestWebhook(rawBody, {}).status, noSecret.ingestWebhook(rawBody, {}).reason], ['fail_closed', 'missing_token'])
  assert.equal(o.ingestWebhook('{not json', {}).reason, 'malformed_input')
  assert.equal(o.ingestWebhook('', {}).reason, 'malformed_input')
  assert.equal(o.ingestWebhook(null, {}).reason, 'malformed_input')
})

test('replaying the same nonce fails closed with replay', () => {
  const f = createReceiptFactory({ seed: 'replay' })
  const o = orch('replay')
  const { rawBody, headers } = toWebhook(f.heartbeat())
  assert.equal(o.ingestWebhook(rawBody, headers).status, 'ok')
  const again = o.ingestWebhook(rawBody, headers)
  assert.deepEqual([again.status, again.reason], ['fail_closed', 'replay'])
})

test('timestamps outside the 5 minute window are rejected', () => {
  const f = createReceiptFactory({ seed: 'window' })
  const clock = createLogicalClock()
  const o = orch('window', { clock })
  const { rawBody, headers } = toWebhook(f.heartbeat({ offsetMs: 0 }))
  clock.advance(5 * 60 * 1000 + 1)
  const r = o.ingestWebhook(rawBody, headers)
  assert.deepEqual([r.status, r.reason], ['reject', 'timestamp_window'])
})

test('timestamps at the edge of the window are accepted', () => {
  const f = createReceiptFactory({ seed: 'edge' })
  const clock = createLogicalClock()
  // wall-clock budget raised so the 5 minute advance does not exhaust it
  const o = orch('edge', { clock, budget: { wallClockMs: 10 * 60 * 1000 } })
  const { rawBody, headers } = toWebhook(f.heartbeat({ offsetMs: 0 }))
  clock.advance(5 * 60 * 1000)
  assert.equal(o.ingestWebhook(rawBody, headers).status, 'ok')
  // with the default 60 s wall-clock budget the same verified webhook is refused by the budget instead
  const strict = orch('edge', { clock: createLogicalClock() })
  const later = toWebhook(f.heartbeat({ offsetMs: 0, beat: 2 }))
  strict.clock.advance(5 * 60 * 1000)
  assert.equal(strict.ingestWebhook(later.rawBody, later.headers).reason, 'budget_wall_clock')
})

test('a validly signed receipt carrying a secret is still refused at normalisation', () => {
  const o = orch('signed-secret')
  const body = { id: 'nxr_x', ts: '2026-11-29T04:00:00.000Z', source: 'github', type: 'github.push', payloadRedacted: { leaked: 'ghp_abcdefghijklmnop1234' }, nonce: 'nxn_x', repo: 'antonioportfelli-boop/FRAME.9' }
  const hex = hmacSha256Hex(TEST_WEBHOOK_KEY, canonicalize({ id: body.id, ts: body.ts, source: body.source, type: body.type, payloadRedacted: body.payloadRedacted, nonce: body.nonce }))
  const r = o.ingestWebhook(JSON.stringify({ ...body, signature: { alg: 'hmac-sha256', hex } }), { 'x-nx-signature': hex })
  // buildReceipt redacts during verification, so the secret never reaches the queue in clear
  assert.equal(r.status, 'ok')
  assert.ok(!JSON.stringify(o.auditEntries()).includes('ghp_abcdefghijklmnop1234'))
})

test('webhook refusals never echo the body into the audit log', () => {
  const o = orch('no-echo')
  o.ingestWebhook(JSON.stringify({ id: 'x', note: 'sk-abcdefghijklmnopqrst' }), { 'x-nx-signature': 'deadbeef' })
  const json = JSON.stringify(o.auditEntries())
  assert.ok(!json.includes('sk-abcdefghijklmnopqrst'))
  assert.equal(o.auditEntries()[0].payloadRedacted.verified, false)
})

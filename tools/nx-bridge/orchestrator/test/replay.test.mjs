import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { compareRuns, createRecorder, feed, logDigest, replay, summarizeRun } from '../src/replay.mjs'
import { FRAME9, TEST_WEBHOOK_KEY, createReceiptFactory, toWebhook } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

function opts(seed, overrides) {
  return { seed, webhookSecret: TEST_WEBHOOK_KEY, transports: fixtureTransports(overrides) }
}

async function recordedRun(seed, overrides) {
  const f = createReceiptFactory({ seed })
  const rec = createRecorder(createOrchestrator(opts(seed, overrides)))
  rec.ingestReceipt(f.pullRequest({ number: 50 }))
  const w = toWebhook(f.push({ offsetMs: 1 }))
  rec.ingestWebhook(w.rawBody, w.headers)
  rec.ingestReceipt(f.productionDeploy({ offsetMs: 2 }))
  rec.ingestReceipt(f.completion({ offsetMs: 3 }), { notBeforeMs: Date.parse(f.iso(500)) })
  rec.ingestReceipt(f.deny({ offsetMs: 4 }))
  await rec.run()
  return rec
}

test('replaying a recorded log into a fresh orchestrator reproduces the run exactly', async () => {
  const rec = await recordedRun('replay-1')
  const original = summarizeRun(rec.orchestrator)
  const again = await replay(rec.log(), opts('replay-1'))
  assert.equal(again.ok, true)
  assert.deepEqual(compareRuns(original, again), { equal: true, firstDivergence: -1 })
  assert.equal(again.digest, original.digest)
  assert.equal(again.auditHead, original.auditHead)
  assert.equal(again.auditOk, true)
})

test('a different seed changes the run digest', async () => {
  const rec = await recordedRun('replay-2')
  const other = await replay(rec.log(), opts('replay-2-other'))
  assert.notEqual(other.digest, summarizeRun(rec.orchestrator).digest)
})

test('different upstream responses diverge at the affected outcome', async () => {
  const rec = await recordedRun('replay-3')
  const diverged = await replay(rec.log(), opts('replay-3', { github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 403, body: {} } } }))
  const cmp = compareRuns(summarizeRun(rec.orchestrator), diverged)
  assert.equal(cmp.equal, false)
  const idx = diverged.outcomes.findIndex((x) => x.reason === 'http_403')
  assert.equal(cmp.firstDivergence, idx)
})

test('feeding a log twice into the same orchestrator dedupes receipts and refuses webhook replays', async () => {
  const rec = await recordedRun('replay-4')
  const results = feed(rec.orchestrator, rec.log())
  const reasons = results.map((r) => r.reason)
  assert.deepEqual(reasons, ['duplicate', 'replay', 'duplicate', 'duplicate', 'duplicate'])
})

test('logDigest is stable and order-sensitive', async () => {
  const rec = await recordedRun('replay-5')
  const log = rec.log()
  assert.equal(logDigest(log), logDigest(log.slice()))
  assert.notEqual(logDigest(log), logDigest(log.slice().reverse()))
  assert.match(logDigest([]), /^[0-9a-f]{64}$/)
})

test('compareRuns handles missing inputs and length mismatch', () => {
  assert.deepEqual(compareRuns(null, {}), { equal: false, firstDivergence: 0 })
  const a = { digest: 'x', auditHead: 'y', outcomes: [{ a: 1 }] }
  const b = { digest: 'x', auditHead: 'y', outcomes: [{ a: 1 }, { a: 2 }] }
  assert.deepEqual(compareRuns(a, b), { equal: false, firstDivergence: 1 })
  assert.deepEqual(compareRuns(a, { ...a, digest: 'z' }), { equal: false, firstDivergence: 1 })
})

test('replay of an empty log yields an empty, valid run', async () => {
  const r = await replay([], opts('empty'))
  assert.equal(r.ok, true)
  assert.deepEqual(r.outcomes, [])
  assert.equal(r.auditOk, true)
})

test('unknown log entry kinds are ignored by feed', () => {
  const o = createOrchestrator({ seed: 'ignore' })
  assert.deepEqual(feed(o, [{ kind: 'mystery' }]), [])
  assert.deepEqual(feed(o, null), [])
})

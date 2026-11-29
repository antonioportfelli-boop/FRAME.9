import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { buildStatusBoard, computeHealth, renderMarkdown, renderText } from '../src/status-board.mjs'
import { FRAME9, createReceiptFactory } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

async function boardFor(seed, receipts, overrides) {
  const f = createReceiptFactory({ seed })
  const o = createOrchestrator({ seed, transports: fixtureTransports(overrides), schedulerMode: 'strict' })
  for (const r of receipts(f)) o.ingestReceipt(r)
  await o.run()
  return { o, board: o.statusBoard() }
}

test('clean runs are green with per-workflow counts', async () => {
  const { board } = await boardFor('green', (f) => [f.pullRequest(), f.push({ offsetMs: 1 }), f.heartbeat({ offsetMs: 2 })])
  assert.equal(board.health.level, 'green')
  assert.deepEqual(board.workflows.map((w) => [w.workflow, w.completed, w.total]), [['heartbeat', 1, 1], ['pr_opened_summary', 1, 1], ['push_catalog_sync', 1, 1]])
  assert.equal(board.operational, false)
  assert.equal(board.audit.chainOk, true)
  assert.ok(Object.isFrozen(board))
})

test('policy denials alone keep the board green but are counted', async () => {
  const { board } = await boardFor('denials', (f) => [f.productionDeploy({ humanApproved: true }), f.pullRequest({ requested: ['merge'] })])
  assert.equal(board.health.level, 'green')
  assert.equal(board.deadLetters.byReason.denied_side_effect, 2)
  assert.ok(board.policy.deny >= 2)
  assert.equal(board.workflows.reduce((n, w) => n + w.denied, 0), 2)
})

test('a 403 makes the board amber', async () => {
  const { board } = await boardFor('amber', (f) => [f.pullRequest()], { github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 403, body: {} } } })
  assert.deepEqual([board.health.level, board.health.reasons], ['amber', ['http_403']])
})

test('computeHealth goes red on a broken chain, open spans, exhaustion or internal errors', () => {
  const base = { audit: { chain: { ok: true } }, budget: { exhausted: [] }, trace: { open: 0 } }
  assert.equal(computeHealth({ snapshot: base }).level, 'green')
  assert.deepEqual(computeHealth({ snapshot: { ...base, audit: { chain: { ok: false } } } }).reasons, ['audit_chain_broken'])
  assert.deepEqual(computeHealth({ snapshot: { ...base, budget: { exhausted: ['budget_compute'] } } }).reasons, ['budget_compute'])
  assert.deepEqual(computeHealth({ snapshot: { ...base, trace: { open: 2 } } }).reasons, ['open_spans'])
  assert.deepEqual(computeHealth({ snapshot: base, dlq: [{ reason: 'step_threw' }] }).reasons, ['internal_error'])
  assert.equal(computeHealth({ snapshot: undefined }).level, 'red')
})

test('recent list is capped by recentLimit', async () => {
  const { o } = await boardFor('recent', (f) => Array.from({ length: 6 }, (_, i) => f.heartbeat({ beat: i, offsetMs: i })))
  assert.equal(o.statusBoard({ recentLimit: 3 }).recent.length, 3)
  assert.equal(o.statusBoard({ recentLimit: 0 }).recent.length, 6)
})

test('text renderer shows health, lanes, budget and workflows', async () => {
  const { board } = await boardFor('text', (f) => [f.pullRequest(), f.productionDeploy({ offsetMs: 1 })])
  const text = renderText(board)
  assert.match(text, /^NX orchestrator \| health=green \| operational=false/)
  assert.match(text, /lanes: critical=0 high=0 normal=0 low=0/)
  assert.match(text, /budget: units \d+\/10000 events 2\/1000/)
  assert.match(text, /dead letters: 1 denied_side_effect=1/)
  assert.match(text, /pr_opened_summary\s+1\s+0\s+0\s+0\s+1/)
  assert.match(text, /production_deploy_denied\s+0\s+1/)
  assert.equal(renderText(null), 'status board unavailable')
})

test('markdown renderer emits tables', async () => {
  const { board } = await boardFor('md', (f) => [f.push()])
  const md = renderMarkdown(board)
  assert.match(md, /^### NX orchestrator: GREEN/)
  assert.match(md, /\| push_catalog_sync \| 1 \| 0 \| 0 \| 0 \| 1 \|/)
  assert.match(md, /\| event \| workflow \| status \| reason \|/)
  assert.equal(renderMarkdown(undefined), '_status board unavailable_')
})

test('board never contains payload bodies or summaries', async () => {
  const { board } = await boardFor('nobody', (f) => [f.pullRequest({ title: 'Highly specific title 12345' })])
  const json = JSON.stringify(board)
  assert.ok(!json.includes('Highly specific title 12345'))
  assert.ok(!json.includes('mock:gpt'))
})

test('buildStatusBoard tolerates empty input', () => {
  const b = buildStatusBoard()
  assert.equal(b.health.level, 'red')
  assert.deepEqual(b.workflows, [])
  assert.equal(b.digest, null)
})

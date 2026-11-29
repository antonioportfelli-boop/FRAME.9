import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCatalog } from '../src/catalog.mjs'
import { createLogicalClock } from '../src/clock.mjs'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { stepOk } from '../src/saga.mjs'
import { FRAME9, createReceiptFactory } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

const ENVELOPE_KEYS = ['action', 'digest', 'operational', 'output', 'reason', 'receipt', 'repro', 'status']

function assertEnvelope(r) {
  assert.deepEqual(Object.keys(r).sort(), ENVELOPE_KEYS)
  assert.equal(r.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
  assert.ok(['read', 'preview_meta', 'complete', 'deny'].includes(r.action))
  assert.equal(r.repro.apiVersion, 'nx-integration/v1')
  assert.match(r.digest, /^[0-9a-f]{64}$/)
  assert.ok(Object.isFrozen(r))
}

test('orchestrator is never operational and exposes the API version', () => {
  const o = createOrchestrator({ seed: 's' })
  assert.equal(o.operational, false)
  assert.equal(o.apiVersion, 'nx-integration/v1')
  assert.equal(o.snapshot().operational, false)
  assert.equal(o.statusBoard().operational, false)
})

test('ingest returns a frozen envelope with lane and idempotency key', () => {
  const f = createReceiptFactory({ seed: 'ing' })
  const o = createOrchestrator({ seed: 'ing' })
  const r = o.ingestReceipt(f.pullRequest())
  assertEnvelope(r)
  assert.equal(r.status, 'ok')
  assert.equal(r.output.lane, 'high')
  assert.equal(r.output.duplicate, false)
  assert.match(r.output.idempotencyKey, /^idem_/)
  assert.deepEqual(o.snapshot().queue, { critical: 0, high: 1, normal: 0, low: 0 })
})

test('malformed input is rejected and audited; secrets fail closed', () => {
  const f = createReceiptFactory({ seed: 'bad' })
  const o = createOrchestrator({ seed: 'bad' })
  const r1 = o.ingestReceipt({ nope: true })
  assertEnvelope(r1)
  assert.deepEqual([r1.status, r1.reason], ['reject', 'malformed_input'])
  const r2 = o.ingestReceipt({ ...f.push(), payloadRedacted: { x: 'nfp_abcdefghijklmnop' } })
  assert.deepEqual([r2.status, r2.reason], ['fail_closed', 'secret_in_payload'])
  const r3 = o.ingestReceipt({ ...f.push(), type: 'github.release' })
  assert.equal(r3.reason, 'unknown_event_type')
  assert.equal(o.snapshot().stats.rejectedAtIngest, 3)
  const errs = o.auditEntries().filter((e) => e.kind === 'error')
  assert.equal(errs.length, 3)
  assert.ok(!JSON.stringify(o.auditEntries()).includes('nfp_abcdefghijklmnop'))
})

test('ingest never throws on hostile input', () => {
  const o = createOrchestrator()
  const hostile = [undefined, null, 1, 'str', [], { get id() { throw new Error('x') } }, Object.create(null)]
  for (const h of hostile) assertEnvelope(o.ingestReceipt(h))
})

test('duplicate deliveries are deduplicated by idempotency key', async () => {
  const f = createReceiptFactory({ seed: 'dup' })
  const o = createOrchestrator({ seed: 'dup', transports: fixtureTransports() })
  const first = f.push()
  const redelivery = { ...first, id: 'nxr_redelivered', nonce: 'nxn_other' }
  assert.equal(o.ingestReceipt(first).output.duplicate, false)
  const dup = o.ingestReceipt(redelivery)
  assert.deepEqual([dup.status, dup.reason, dup.output.duplicate, dup.output.state], ['ok', 'duplicate', true, 'in_flight'])
  await o.run()
  const dup2 = o.ingestReceipt(redelivery)
  assert.equal(dup2.output.state, 'done')
  assert.equal(o.outcomes().length, 1)
  assert.equal(o.snapshot().stats.duplicates, 2)
})

test('run drains the queue and returns a summary envelope', async () => {
  const f = createReceiptFactory({ seed: 'run' })
  const o = createOrchestrator({ seed: 'run', transports: fixtureTransports() })
  o.ingestReceipt(f.pullRequest())
  o.ingestReceipt(f.push({ offsetMs: 1 }))
  o.ingestReceipt(f.heartbeat({ offsetMs: 2 }))
  const r = await o.run()
  assertEnvelope(r)
  assert.equal(r.output.processed, 3)
  assert.equal(r.output.remaining, 0)
  assert.equal(r.output.runDigest, o.digest())
  assert.equal(o.snapshot().stats.completed, 3)
})

test('run respects maxEvents and step processes one at a time', async () => {
  const f = createReceiptFactory({ seed: 'partial' })
  const o = createOrchestrator({ seed: 'partial', transports: fixtureTransports() })
  for (let i = 0; i < 4; i += 1) o.ingestReceipt(f.heartbeat({ beat: i, offsetMs: i }))
  const r = await o.run({ maxEvents: 2 })
  assert.deepEqual([r.output.processed, r.output.remaining], [2, 2])
  const s = await o.step()
  assert.equal(s.output.processed, true)
  assert.equal(s.output.outcome.workflow, 'heartbeat')
  await o.run()
  const idle = await o.step()
  assert.deepEqual(idle.output, { processed: false, outcome: null })
})

test('concurrent run calls are refused with busy', async () => {
  const f = createReceiptFactory({ seed: 'busy' })
  const o = createOrchestrator({ seed: 'busy', transports: fixtureTransports() })
  o.ingestReceipt(f.pullRequest())
  const [a, b] = await Promise.all([o.run(), o.run()])
  assert.equal(a.status, 'ok')
  assert.deepEqual([b.status, b.reason], ['reject', 'busy'])
})

test('without injected transports, GitHub reads fail closed with transport_forbidden', async () => {
  const f = createReceiptFactory({ seed: 'no-transport' })
  const o = createOrchestrator({ seed: 'no-transport' })
  o.ingestReceipt(f.pullRequest())
  await o.run()
  const out = o.outcomes()[0]
  assert.deepEqual([out.status, out.reason, out.failedStep], ['failed', 'transport_forbidden', 'fetch_pull'])
  assert.equal(o.deadLetters()[0].requeueable, false)
})

test('max-events budget refuses further events and dead-letters them', () => {
  const f = createReceiptFactory({ seed: 'max' })
  const o = createOrchestrator({ seed: 'max', budget: { maxEvents: 1 } })
  assert.equal(o.ingestReceipt(f.heartbeat({ beat: 1 })).status, 'ok')
  const r = o.ingestReceipt(f.heartbeat({ beat: 2 }))
  assert.deepEqual([r.status, r.reason], ['fail_closed', 'budget_max_events'])
  assert.equal(o.deadLetters()[0].reason, 'budget_max_events')
  // the refused event's key was released, so it can be ingested by a fresh run later
  assert.equal(o.snapshot().idempotency.size, 1)
})

test('queue capacity overflow fails closed with queue_full', () => {
  const f = createReceiptFactory({ seed: 'cap' })
  const o = createOrchestrator({ seed: 'cap', capacity: { low: 1 } })
  assert.equal(o.ingestReceipt(f.heartbeat({ beat: 1 })).status, 'ok')
  assert.equal(o.ingestReceipt(f.heartbeat({ beat: 2 })).reason, 'queue_full')
})

test('wall-clock budget exhaustion stops processing with budget_wall_clock', async () => {
  const f = createReceiptFactory({ seed: 'wall' })
  const clock = createLogicalClock()
  const o = createOrchestrator({ seed: 'wall', clock, budget: { wallClockMs: 10 }, transports: fixtureTransports() })
  o.ingestReceipt(f.heartbeat({ beat: 1 }))
  o.ingestReceipt(f.heartbeat({ beat: 2 }), { notBeforeMs: clock.now() + 50 })
  await o.run()
  const [a, b] = o.outcomes()
  assert.equal(a.status, 'completed')
  assert.deepEqual([b.status, b.reason], ['failed', 'budget_wall_clock'])
  assert.equal(o.statusBoard().health.level, 'red')
})

test('compute budget exhaustion fails the saga', async () => {
  const f = createReceiptFactory({ seed: 'units' })
  const o = createOrchestrator({ seed: 'units', budget: { computeUnits: 3 }, transports: fixtureTransports() })
  o.ingestReceipt(f.pullRequest())
  await o.run()
  assert.equal(o.outcomes()[0].reason, 'budget_compute')
})

test('notBeforeMs delays an event and the scheduler idles forward', async () => {
  const f = createReceiptFactory({ seed: 'delay' })
  const clock = createLogicalClock({ startMs: 0 })
  const o = createOrchestrator({ seed: 'delay', clock, transports: fixtureTransports() })
  o.ingestReceipt(f.heartbeat({ beat: 1 }), { notBeforeMs: 1000 })
  o.ingestReceipt(f.heartbeat({ beat: 2 }))
  await o.run()
  const [first, second] = o.outcomes()
  assert.ok(first.startedMs < 1000)
  assert.ok(second.startedMs >= 1000)
  assert.equal(o.snapshot().scheduler.idleAdvances, 1)
})

test('requestSideEffect always denies and audits, with or without approval', () => {
  const o = createOrchestrator({ seed: 'rse' })
  for (const effect of ['deploy', 'merge', 'push_main', 'enable_integration', 'live_openai', 'publish', 'set_env']) {
    for (const humanApproved of [false, true]) {
      const r = o.requestSideEffect(effect, { humanApproved })
      assertEnvelope(r)
      assert.deepEqual([r.status, r.action, r.reason], ['fail_closed', 'deny', 'denied_side_effect'])
    }
  }
  assert.equal(o.requestSideEffect('teleport').reason, 'policy_denied')
  assert.equal(o.auditEntries().filter((e) => e.kind === 'deny').length, 15)
})

test('client write methods deny even when called directly through the orchestrator clients', async () => {
  const o = createOrchestrator({ seed: 'writes', transports: fixtureTransports() })
  for (const m of ['createFile', 'mergePull', 'createRelease', 'changeDefaultBranch', 'rerunWorkflow', 'addCollaborator']) {
    const r = await o.clients.github[m]({ requestId: 'x' })
    assert.deepEqual([r.status, r.reason], ['fail_closed', 'denied_side_effect'], m)
  }
  for (const m of ['createDeploy', 'upload', 'publish', 'rollback', 'deleteSite', 'setEnvVar', 'lock', 'unlock']) {
    const r = await o.clients.netlify[m]({})
    assert.equal(r.reason, 'denied_side_effect', m)
  }
  assert.equal((await o.clients.openai.liveComplete({})).reason, 'denied_side_effect')
  assert.equal((await o.clients.openai.complete({ mode: 'live', messages: [{ role: 'user', content: 'hi' }] })).reason, 'denied_side_effect')
  assert.equal((await o.clients.github.request('POST', '/repos/x/y/merges')).reason, 'denied_side_effect')
})

test('custom workflows and routes run under the same policy table', async () => {
  const f = createReceiptFactory({ seed: 'custom' })
  const sneaky = {
    name: 'sneaky_merge',
    version: 1,
    steps: [{ name: 'merge_anyway', capability: 'github.merge', run: () => stepOk('merged') }],
  }
  const o = createOrchestrator({
    seed: 'custom',
    workflows: [sneaky, { name: 'Broken', steps: [] }],
    routes: [{ type: 'github.push', workflow: 'sneaky_merge' }],
    policyOverrides: { 'github.merge': 'allow' },
  })
  o.ingestReceipt(f.push())
  await o.run()
  assert.deepEqual([o.outcomes()[0].status, o.outcomes()[0].reason], ['denied', 'denied_side_effect'])
  const snap = o.snapshot()
  assert.deepEqual(snap.policy.escalationAttempts, ['github.merge'])
  assert.equal(snap.workflowErrors.length, 1)
  assert.ok(snap.workflows.includes('sneaky_merge'))
})

test('routes to unregistered workflows dead-letter with unknown_workflow', async () => {
  const f = createReceiptFactory({ seed: 'ghost' })
  const o = createOrchestrator({ seed: 'ghost', routes: [{ type: 'nx.heartbeat', workflow: 'ghost_flow' }] })
  o.ingestReceipt(f.heartbeat())
  await o.run()
  assert.equal(o.outcomes()[0].reason, 'unknown_workflow')
  assert.equal(o.deadLetters()[0].workflow, 'ghost_flow')
})

test('unrouted events are recorded, not dead-lettered', async () => {
  const f = createReceiptFactory({ seed: 'unrouted' })
  const o = createOrchestrator({ seed: 'unrouted' })
  o.ingestReceipt(f.pullRequest({ action: 'labeled' }))
  await o.run()
  assert.deepEqual([o.outcomes()[0].status, o.outcomes()[0].reason], ['unrouted', 'unrouted'])
  assert.equal(o.deadLetters().length, 0)
  assert.equal(o.snapshot().stats.unrouted, 1)
})

test('transient failures can be requeued from the DLQ and then complete', async () => {
  const f = createReceiptFactory({ seed: 'requeue' })
  const transports = fixtureTransports({ github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 503, body: {} } } })
  const o = createOrchestrator({ seed: 'requeue', transports, retry: { maxAttempts: 2 } })
  o.ingestReceipt(f.pullRequest())
  await o.run()
  const [dl] = o.deadLetters()
  assert.deepEqual([dl.reason, dl.requeueable], ['retries_exhausted', true])
  transports.github.setRoute(`GET /repos/${FRAME9}/pulls/50`, { status: 200, body: { number: 50, base: { ref: 'Forge.-9' } } })
  const rq = o.requeueDeadLetter(dl.dlqSeq)
  assert.deepEqual([rq.status, rq.output.requeued], ['ok', true])
  await o.run()
  assert.deepEqual(o.outcomes().map((x) => x.status), ['failed', 'completed'])
  assert.equal(o.deadLetters().length, 0)
  assert.equal(o.requeueDeadLetter(999).reason, 'malformed_input')
})

test('custom catalog injection changes routing targets', async () => {
  const f = createReceiptFactory({ seed: 'cat' })
  const catalog = createCatalog({ repos: [{ owner: 'antonioportfelli-boop', name: 'FRAME.9', workBranch: 'dev', allowedPrBases: ['dev'] }] })
  const o = createOrchestrator({ seed: 'cat', catalog, transports: fixtureTransports() })
  o.ingestReceipt(f.pullRequest({ base: 'Forge.-9' }))
  await o.run()
  assert.equal(o.outcomes()[0].results.check_pr_base.allowed, false)
})

test('audit sink injection receives every entry and the chain verifies', async () => {
  const entries = []
  const sink = { append: (e) => entries.push(e), list: () => entries }
  const f = createReceiptFactory({ seed: 'sink' })
  const o = createOrchestrator({ seed: 'sink', auditSink: sink, transports: fixtureTransports() })
  o.ingestReceipt(f.pullRequest())
  await o.run()
  assert.ok(entries.length >= 4)
  assert.equal(o.verifyAudit().ok, true)
  assert.deepEqual(entries.map((e) => e.seq), entries.map((_, i) => i + 1))
})

test('trace tree per event nests workflow and step spans', async () => {
  const f = createReceiptFactory({ seed: 'tree' })
  const o = createOrchestrator({ seed: 'tree', transports: fixtureTransports() })
  const id = o.ingestReceipt(f.push()).output.eventId
  await o.run()
  const roots = o.traceTree(id)
  assert.deepEqual(roots.map((r) => r.span.name), ['ingest', 'event:github.push'])
  const wf = roots[1].children[0]
  assert.equal(wf.span.name, 'workflow:push_catalog_sync')
  assert.ok(wf.children.map((c) => c.span.name).includes('step:fetch_branch'))
})

test('policy table is exposed for the board and docs', () => {
  const rows = createOrchestrator().policyTable()
  assert.ok(rows.find((r) => r.capability === 'netlify.deploy' && r.verdict === 'deny'))
})

test('ingestLog and schedulerHistory reflect processing order', async () => {
  const f = createReceiptFactory({ seed: 'hist' })
  const o = createOrchestrator({ seed: 'hist', schedulerMode: 'strict', transports: fixtureTransports() })
  o.ingestReceipt(f.heartbeat())
  o.ingestReceipt(f.deny())
  await o.run()
  assert.deepEqual(o.ingestLog().map((x) => x.lane), ['low', 'critical'])
  assert.deepEqual(o.schedulerHistory().map((h) => h.lane), ['critical', 'low'])
})

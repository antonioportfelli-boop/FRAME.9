/**
 * Property tests over randomly generated (but seeded, so reproducible) event
 * streams: ordering, conservation, replay determinism, denial, retry and
 * idempotency invariants.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { priorityRank } from '../src/events.mjs'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { compareRuns, createRecorder, replay, summarizeRun } from '../src/replay.mjs'
import { createRng } from '../src/rng.mjs'
import { APEX, FRAME9, SITES, STEEL, TEST_WEBHOOK_KEY, createReceiptFactory, toWebhook } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

const SEEDS = Array.from({ length: 12 }, (_, i) => `prop-${i}`)
const EFFECTS = ['deploy', 'merge', 'push_main', 'force_push', 'publish', 'enable_integration', 'live_openai', 'github_write', 'set_env', 'rollback']

/** Generate a random but reproducible stream of receipts. */
function genStream(seed, n = 40) {
  const rng = createRng(`gen:${seed}`)
  const f = createReceiptFactory({ seed })
  const out = []
  for (let i = 0; i < n; i += 1) {
    const kind = rng.int(0, 9)
    const requested = rng.float() < 0.2 ? [rng.pick(EFFECTS)] : undefined
    const humanApproved = rng.float() < 0.5
    const offsetMs = i
    const repo = rng.pick([FRAME9, APEX, STEEL])
    const pr = repo === FRAME9 ? 50 : repo === APEX ? 7 : 89
    switch (kind) {
      case 0:
        out.push(f.pullRequest({ repo, number: pr, base: repo === FRAME9 ? 'Forge.-9' : 'main', offsetMs, requested, humanApproved, title: `t${i}` }))
        break
      case 1:
        out.push(f.pullRequest({ repo, number: pr, action: 'closed', merged: rng.float() < 0.5, offsetMs, requested, humanApproved, title: `c${i}` }))
        break
      case 2:
        out.push(f.push({ repo, branch: rng.pick(['Forge.-9', 'main']), after: `sha${i}`, offsetMs, requested, humanApproved }))
        break
      case 3:
        out.push(f.workflowRun({ repo: FRAME9, runId: 46223627787, conclusion: rng.pick(['failure', 'success']), offsetMs, requested, humanApproved, name: `ci${i}` }))
        break
      case 4:
        out.push(f.deployPreview({ site: rng.pick(Object.values(SITES)), offsetMs, requested, humanApproved, branch: `b${i}` }))
        break
      case 5:
        out.push(f.productionDeploy({ site: rng.pick(Object.values(SITES)), offsetMs, humanApproved, state: `s${i}` }))
        break
      case 6:
        out.push(f.completion({ source: rng.float() < 0.8 ? 'mock' : 'live', offsetMs, requested, humanApproved, promptDigest: String(i).padStart(64, '0') }))
        break
      case 7:
        out.push(f.deny({ requested: [rng.pick(EFFECTS)], humanApproved, offsetMs }))
        break
      default:
        out.push(f.heartbeat({ beat: i, offsetMs }))
    }
  }
  return out
}

function flakyOverrides(seed) {
  const rng = createRng(`flaky:${seed}`)
  const pick = rng.int(0, 3)
  if (pick === 0) return { github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 403, body: {} } } }
  if (pick === 1) return { github: { [`GET /repos/${APEX}/pulls/7`]: [{ status: 503 }, { status: 200, body: { number: 7, base: { ref: 'main' } } }] } }
  return {}
}

async function runStream(seed, { mode = 'weighted', overrides = flakyOverrides(seed), stream = genStream(seed) } = {}) {
  const transports = fixtureTransports(overrides)
  const o = createOrchestrator({ seed, transports, schedulerMode: mode, webhookSecret: TEST_WEBHOOK_KEY })
  const ingest = stream.map((r) => o.ingestReceipt(r))
  await o.run()
  return { o, transports, ingest, stream }
}

test('property: every admitted event produces exactly one outcome and no span stays open', async () => {
  for (const seed of SEEDS) {
    const { o, ingest } = await runStream(seed)
    const admitted = ingest.filter((r) => r.status === 'ok' && r.output.duplicate === false).map((r) => r.output.eventId)
    const outcomeIds = o.outcomes().map((x) => x.eventId)
    assert.deepEqual(outcomeIds.slice().sort(), admitted.slice().sort(), seed)
    assert.equal(new Set(outcomeIds).size, outcomeIds.length, seed)
    assert.equal(o.snapshot().trace.open, 0, seed)
    assert.equal(o.snapshot().queue.critical + o.snapshot().queue.high + o.snapshot().queue.normal + o.snapshot().queue.low, 0)
  }
})

test('property: same seed and inputs give byte-identical digests and outcomes', async () => {
  for (const seed of SEEDS) {
    const a = await runStream(seed)
    const b = await runStream(seed)
    assert.equal(a.o.digest(), b.o.digest(), seed)
    assert.equal(JSON.stringify(a.o.outcomes()), JSON.stringify(b.o.outcomes()), seed)
    assert.equal(JSON.stringify(a.o.auditEntries()), JSON.stringify(b.o.auditEntries()), seed)
  }
})

test('property: strict mode drains by lane rank, FIFO within a lane', async () => {
  for (const seed of SEEDS) {
    const { o } = await runStream(seed, { mode: 'strict' })
    const lanes = o.outcomes().map((x) => priorityRank(x.lane))
    assert.deepEqual(lanes, lanes.slice().sort((a, b) => a - b), seed)
    const order = new Map(o.ingestLog().map((x, i) => [x.eventId, i]))
    for (const rank of new Set(lanes)) {
      const seq = o.outcomes().filter((x) => priorityRank(x.lane) === rank).map((x) => order.get(x.eventId))
      assert.deepEqual(seq, seq.slice().sort((a, b) => a - b), `${seed} lane ${rank}`)
    }
  }
})

test('property: weighted mode drains critical first and keeps FIFO within each lane', async () => {
  for (const seed of SEEDS) {
    const { o } = await runStream(seed, { mode: 'weighted' })
    const out = o.outcomes()
    const firstNonCritical = out.findIndex((x) => x.lane !== 'critical')
    if (firstNonCritical >= 0) assert.ok(out.slice(firstNonCritical).every((x) => x.lane !== 'critical'), seed)
    const order = new Map(o.ingestLog().map((x, i) => [x.eventId, i]))
    for (const lane of ['critical', 'high', 'normal', 'low']) {
      const seq = out.filter((x) => x.lane === lane).map((x) => order.get(x.eventId))
      assert.deepEqual(seq, seq.slice().sort((a, b) => a - b), `${seed} ${lane}`)
    }
  }
})

test('property: any requested side effect or production deploy is denied, whatever humanApproved says', async () => {
  for (const seed of SEEDS) {
    const { o, stream } = await runStream(seed)
    const byId = new Map(stream.map((r) => [r.id, r]))
    for (const x of o.outcomes()) {
      const r = byId.get(x.eventId)
      const p = r.payloadRedacted
      const requested = p.requestedSideEffects ?? (p.requestedSideEffect ? [p.requestedSideEffect] : [])
      if (r.type === 'nx.deny') {
        assert.equal(x.status, 'completed')
        assert.ok(x.results.record_deny.decisions.every((d) => d.allowed === false))
        continue
      }
      if (requested.length || r.type === 'netlify.deploy') assert.equal(x.status, 'denied', `${seed} ${r.type}`)
      if (r.type === 'openai.completion' && p.source === 'live') assert.notEqual(x.status, 'completed')
      if (x.status === 'denied') assert.equal(x.reason, 'denied_side_effect')
    }
  }
})

test('property: transports only ever see read operations', async () => {
  for (const seed of SEEDS) {
    const { transports } = await runStream(seed)
    for (const c of transports.github.calls()) assert.equal(c.request.method, 'GET', `${seed} ${c.key}`)
    for (const c of transports.netlify.calls()) assert.match(c.request.operation, /^get-/, `${seed} ${c.key}`)
    assert.equal(transports.github.sawCredential(), false)
    assert.equal(transports.netlify.sawCredential(), false)
  }
})

test('property: http_403 routes are called at most once per event and never retried', async () => {
  for (const seed of SEEDS) {
    const overrides = { github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 403, body: {} } } }
    const { o, transports } = await runStream(seed, { overrides })
    const hits = transports.github.callCount(`GET /repos/${FRAME9}/pulls/50`)
    const failed403 = o.outcomes().filter((x) => x.reason === 'http_403')
    assert.equal(hits, failed403.length, seed)
    for (const x of failed403) assert.equal(x.steps.find((s) => s.name === 'fetch_pull').attempts, 1)
    for (const dl of o.deadLetters().filter((d) => d.reason === 'http_403')) assert.equal(dl.requeueable, false)
  }
})

test('property: denied_side_effect dead letters are never requeueable', async () => {
  for (const seed of SEEDS) {
    const { o } = await runStream(seed)
    for (const dl of o.deadLetters().filter((d) => d.reason === 'denied_side_effect')) {
      assert.equal(dl.requeueable, false)
      assert.equal(o.requeueDeadLetter(dl.dlqSeq).reason, 'denied_side_effect')
    }
  }
})

test('property: redelivered duplicates never produce a second outcome', async () => {
  for (const seed of SEEDS.slice(0, 6)) {
    const base = genStream(seed, 20)
    const rng = createRng(`dups:${seed}`)
    const withDups = []
    for (const r of base) {
      withDups.push(r)
      if (rng.float() < 0.4) withDups.push({ ...r, id: `${r.id}_redelivery`, nonce: `${r.nonce}_2` })
    }
    const { o } = await runStream(seed, { stream: withDups })
    const keys = new Set(o.outcomes().map((x) => x.eventId))
    assert.equal(keys.size, o.outcomes().length)
    assert.ok(o.outcomes().length <= base.length)
    assert.equal(o.snapshot().stats.duplicates, withDups.length - o.snapshot().stats.ingested - o.snapshot().stats.rejectedAtIngest)
  }
})

test('property: recorder + replay reproduce random webhook and receipt streams', async () => {
  for (const seed of SEEDS.slice(0, 6)) {
    const stream = genStream(seed, 25)
    const mkOpts = () => ({ seed, transports: fixtureTransports(flakyOverrides(seed)), webhookSecret: TEST_WEBHOOK_KEY })
    const rec = createRecorder(createOrchestrator(mkOpts()))
    const rng = createRng(`mix:${seed}`)
    for (const r of stream) {
      if (rng.float() < 0.5) {
        const w = toWebhook(r)
        rec.ingestWebhook(w.rawBody, w.headers)
      } else rec.ingestReceipt(r)
    }
    await rec.run()
    const again = await replay(rec.log(), mkOpts())
    assert.deepEqual(compareRuns(summarizeRun(rec.orchestrator), again), { equal: true, firstDivergence: -1 }, seed)
  }
})

test('property: the audit chain verifies after every random run and detects tampering', async () => {
  for (const seed of SEEDS.slice(0, 6)) {
    const { o } = await runStream(seed)
    assert.equal(o.verifyAudit().ok, true)
    const entries = o.auditEntries().map((e) => ({ ...e }))
    const i = createRng(`tamper:${seed}`).int(0, entries.length)
    entries[i] = { ...entries[i], payloadRedacted: { tampered: true } }
    const sink = { list: () => entries, append() {} }
    const copy = createOrchestrator({ auditSink: sink })
    const v = copy.verifyAudit()
    assert.deepEqual([v.ok, v.breakAt], [false, entries[i].seq])
  }
})

test('property: budget accounting never exceeds limits', async () => {
  for (const seed of SEEDS.slice(0, 6)) {
    const limit = 40 + createRng(`lim:${seed}`).int(0, 60)
    const transports = fixtureTransports()
    const o = createOrchestrator({ seed, transports, budget: { computeUnits: limit } })
    for (const r of genStream(seed, 30)) o.ingestReceipt(r)
    await o.run()
    const b = o.snapshot().budget
    assert.ok(b.usedUnits <= limit, `${b.usedUnits} > ${limit}`)
    if (b.exhausted.includes('budget_compute')) assert.ok(o.outcomes().some((x) => x.reason === 'budget_compute'))
  }
})

test('property generator is not vacuous: streams exercise every workflow, denials, 403s and retries', async () => {
  const seen = { workflows: new Set(), statuses: new Set(), reasons: new Set(), retried: 0 }
  for (const seed of SEEDS) {
    const { o } = await runStream(seed)
    for (const x of o.outcomes()) {
      seen.workflows.add(x.workflow)
      seen.statuses.add(x.status)
      seen.reasons.add(x.reason)
      if ((x.steps ?? []).some((s) => s.attempts > 1)) seen.retried += 1
    }
  }
  for (const wf of ['pr_opened_summary', 'pr_closed_record', 'push_catalog_sync', 'workflow_run_triage', 'deploy_preview_meta', 'production_deploy_denied', 'completion_audit', 'deny_notice', 'heartbeat']) {
    assert.ok(seen.workflows.has(wf), wf)
  }
  for (const s of ['completed', 'denied', 'failed']) assert.ok(seen.statuses.has(s), s)
  for (const r of ['ok', 'denied_side_effect', 'http_403']) assert.ok(seen.reasons.has(r), r)
  assert.ok(seen.retried > 0)
})

/**
 * NX event orchestrator: one fail-closed bus for GitHub, Netlify deploy-preview
 * and OpenAI completion receipts.
 *
 *   ingest (receipt | signed webhook)
 *     -> normalise + secret screen -> idempotency claim -> max-events budget
 *     -> priority lane
 *   run()
 *     -> deterministic scheduler -> router -> saga (policy per step, budget,
 *        retry that never retries 403 / denied_side_effect) -> audit receipt
 *     -> outcome; non-completed outcomes land in the dead-letter queue
 *
 * operational is always false. Every public method returns a frozen object and
 * never throws. No network: clients only reach an injected transport, and the
 * OpenAI adapter is the deterministic mock.
 */
import { createAuditLog } from '../_common/audit-log.mjs'
import { createGithubClient } from '../_common/github-client.mjs'
import { canonicalize, failClosed, NX_API_VERSION, ok, rejected, sha256Hex } from '../_common/integration-api.mjs'
import { createNetlifyClient } from '../_common/netlify-client.mjs'
import { createOpenaiAdapter } from '../_common/openai-adapter.mjs'
import { verifyWebhook } from '../_common/webhook-receipt.mjs'
import { createBudget } from './budget.mjs'
import { createCatalog } from './catalog.mjs'
import { createLogicalClock } from './clock.mjs'
import { createDeadLetterQueue } from './dead-letter.mjs'
import { describeEvent, normalizeReceipt, PRIORITY_LANES } from './events.mjs'
import { createIdempotencyStore } from './idempotency.mjs'
import { createPolicy } from './policy.mjs'
import { createPriorityQueue } from './priority-queue.mjs'
import { createRetryPolicy } from './retry.mjs'
import { createRng } from './rng.mjs'
import { createRouter } from './router.mjs'
import { runSaga, validateWorkflow } from './saga.mjs'
import { createScheduler } from './scheduler.mjs'
import { buildStatusBoard } from './status-board.mjs'
import { createTracer } from './trace.mjs'
import { createBuiltinWorkflows } from './workflows.mjs'

const FAIL_CLOSED_INGEST = new Set(['secret_in_payload', 'signature_invalid', 'replay', 'missing_token', 'queue_full', 'budget_max_events', 'budget_wall_clock', 'internal_error'])

function flattenAttempts(saga) {
  const out = []
  for (const s of saga?.steps ?? []) for (const a of s.attempts ?? []) out.push({ step: s.name, ...a })
  return out
}

/**
 * @param {object} [opts]
 * @param {string} [opts.seed]
 * @param {object} [opts.budget] { computeUnits, wallClockMs, maxEvents, maxStepsPerEvent }
 * @param {object} [opts.retry] { maxAttempts, baseDelayMs, maxDelayMs, factor, jitter, retryOn }
 * @param {object} [opts.transports] { github, netlify, openai } injected transports
 * @param {object} [opts.clients] { github, netlify, openai } pre-built clients (overrides transports)
 * @param {object} [opts.catalog] createCatalog() instance
 * @param {object} [opts.clock] createLogicalClock() instance
 * @param {number} [opts.startMs] logical epoch when no clock is injected
 * @param {object} [opts.auditSink] { append(entry), list() }
 * @param {string} [opts.webhookSecret] HMAC secret for ingestWebhook (tests inject one)
 * @param {object} [opts.policyOverrides] { capability: 'deny' } (tighten only)
 * @param {object[]} [opts.workflows] extra workflow definitions
 * @param {object[]} [opts.routes] extra routes (consulted first)
 * @param {object} [opts.capacity] per-lane queue capacity
 * @param {'weighted'|'strict'} [opts.schedulerMode]
 * @param {object} [opts.weights] scheduler lane weights
 */
export function createOrchestrator(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const seed = typeof o.seed === 'string' && o.seed ? o.seed : 'nx-default-seed'
  const clock = o.clock && typeof o.clock.now === 'function' && typeof o.clock.advance === 'function' ? o.clock : createLogicalClock({ startMs: o.startMs })
  const rng = createRng(seed)
  const budget = createBudget(o.budget, clock)
  const policy = createPolicy({ overrides: o.policyOverrides })
  const retry = createRetryPolicy(o.retry, rng.fork('retry'))
  const queue = createPriorityQueue({ capacity: o.capacity })
  const scheduler = createScheduler({ queue, rng: rng.fork('scheduler'), clock, mode: o.schedulerMode, weights: o.weights })
  const idem = createIdempotencyStore({ now: clock.now })
  const dlq = createDeadLetterQueue({ now: clock.now })
  const tracer = createTracer({ now: clock.now })
  const audit = createAuditLog({ sink: o.auditSink })
  const catalog = o.catalog && typeof o.catalog.lookupRepo === 'function' ? o.catalog : createCatalog()
  const transports = o.transports && typeof o.transports === 'object' ? o.transports : {}
  // env is always {} here: the orchestrator never resolves live credentials.
  const clients = Object.freeze({
    github: o.clients?.github ?? createGithubClient({ env: {}, transport: transports.github ?? null, seed }),
    netlify: o.clients?.netlify ?? createNetlifyClient({ env: {}, transport: transports.netlify ?? null, seed }),
    openai: o.clients?.openai ?? createOpenaiAdapter({ env: {}, transport: null, seed }),
  })
  const router = createRouter({ routes: o.routes })
  const workflows = new Map()
  const workflowErrors = []
  for (const def of [...createBuiltinWorkflows(), ...(Array.isArray(o.workflows) ? o.workflows : [])]) {
    const v = validateWorkflow(def)
    if (v.ok) workflows.set(def.name, def)
    else workflowErrors.push({ name: def?.name ?? null, errors: v.errors })
  }
  const seenNonces = new Set()
  const outcomes = []
  const ingestLog = []
  let enqueueSeq = 0
  let running = false
  const stats = { ingested: 0, duplicates: 0, rejectedAtIngest: 0, processed: 0, completed: 0, denied: 0, failed: 0, compensated: 0, unrouted: 0, webhooksVerified: 0, webhooksRefused: 0 }

  function recordAudit(kind, payload, requestId = '') {
    const res = audit.append({ ts: clock.iso(), actor: 'nx-orchestrator', kind, payload, requestId, seed })
    return res.status === 'ok' ? res.output.entry : null
  }

  function health() {
    return {
      queue: queue.sizes(),
      processed: stats.processed,
      dlq: dlq.size(),
      budget: { usedUnits: budget.snapshot().usedUnits, exhausted: budget.exhaustedReasons() },
      auditLength: audit.length(),
    }
  }

  function envelopeExtra(event) {
    return { seed, requestId: event?.requestId || event?.id || '' }
  }

  function enqueueEvent(event, { notBeforeMs, lane } = {}) {
    const target = PRIORITY_LANES.includes(lane) ? lane : event.priority
    enqueueSeq += 1
    const item = { event, enqueueSeq, notBeforeMs: Number.isFinite(Number(notBeforeMs)) ? Number(notBeforeMs) : clock.now() }
    return queue.enqueue(item, target)
  }

  function ingestReceipt(receipt, ingestOpts = {}) {
    try {
      const n = normalizeReceipt(receipt, { priorityOverrides: o.priorityOverrides })
      if (!n.ok) {
        stats.rejectedAtIngest += 1
        recordAudit('error', { stage: 'ingest', reason: n.reason, detail: n.detail, receiptId: typeof receipt?.id === 'string' ? receipt.id.slice(0, 128) : null })
        const fn = FAIL_CLOSED_INGEST.has(n.reason) ? failClosed : rejected
        return fn(n.reason, { seed, requestId: typeof receipt?.requestId === 'string' ? receipt.requestId : '' })
      }
      const event = n.event
      const span = tracer.startSpan('ingest', { traceId: `trace_${event.id}`, attrs: { type: event.type, lane: event.priority } })
      const claim = idem.claim(event.idempotencyKey, event.id)
      if (!claim.claimed) {
        stats.duplicates += 1
        span.end('skipped', { reason: 'duplicate' })
        return ok('read', { eventId: event.id, duplicate: true, idempotencyKey: event.idempotencyKey, firstOwner: claim.owner ?? null, state: claim.state }, { ...envelopeExtra(event), reason: 'duplicate' })
      }
      const admit = budget.admitEvent()
      if (!admit.ok) {
        idem.release(event.idempotencyKey)
        dlq.add({ event, reason: admit.reason, detail: 'ingest' })
        span.end('fail_closed', { reason: admit.reason })
        return failClosed(admit.reason, envelopeExtra(event))
      }
      const q = enqueueEvent(event, ingestOpts)
      if (!q.ok) {
        idem.release(event.idempotencyKey)
        dlq.add({ event, reason: q.reason, detail: 'ingest' })
        span.end('fail_closed', { reason: q.reason })
        return failClosed(q.reason, envelopeExtra(event))
      }
      stats.ingested += 1
      ingestLog.push({ eventId: event.id, type: event.type, lane: q.lane, atMs: clock.now() })
      span.end('ok', { attrs: { depth: q.depth } })
      return ok('read', { eventId: event.id, duplicate: false, idempotencyKey: event.idempotencyKey, lane: q.lane, depth: q.depth }, envelopeExtra(event))
    } catch {
      return failClosed('internal_error', { seed })
    }
  }

  function ingestWebhook(rawBody, headers = {}, ingestOpts = {}) {
    try {
      const v = verifyWebhook(rawBody, headers, { secret: o.webhookSecret, now: clock.now(), seenNonces })
      if (v.status !== 'ok') {
        stats.webhooksRefused += 1
        recordAudit('webhook', { verified: false, reason: v.reason })
        return v.status === 'fail_closed' ? failClosed(v.reason, { seed }) : rejected(v.reason, { seed })
      }
      stats.webhooksVerified += 1
      const receipt = v.output.receipt
      recordAudit('webhook', { verified: true, receiptId: receipt.id, type: receipt.type })
      return ingestReceipt(receipt, ingestOpts)
    } catch {
      return failClosed('internal_error', { seed })
    }
  }

  async function processItem(pick) {
    const { event } = pick.item
    const root = tracer.startSpan(`event:${event.type}`, { traceId: `trace_${event.id}`, attrs: { lane: pick.lane, describe: describeEvent(event) } })
    const startedMs = clock.now()
    let outcome
    const clockCheck = budget.checkClock()
    if (!clockCheck.ok) {
      dlq.add({ event, reason: clockCheck.reason, detail: 'process' })
      idem.release(event.idempotencyKey)
      outcome = { eventId: event.id, type: event.type, lane: pick.lane, workflow: null, status: 'failed', reason: clockCheck.reason, failedStep: null, sagaDigest: null }
      stats.failed += 1
    } else {
      const route = router.resolve(event)
      const def = route.workflow ? workflows.get(route.workflow) : null
      if (!route.workflow) {
        stats.unrouted += 1
        recordAudit('error', { eventId: event.id, type: event.type, reason: 'unrouted' })
        idem.complete(event.idempotencyKey, { status: 'unrouted' })
        outcome = { eventId: event.id, type: event.type, lane: pick.lane, workflow: null, status: 'unrouted', reason: 'unrouted', failedStep: null, sagaDigest: null }
      } else if (!def) {
        dlq.add({ event, reason: 'unknown_workflow', workflow: route.workflow })
        idem.complete(event.idempotencyKey, { status: 'failed' })
        stats.failed += 1
        outcome = { eventId: event.id, type: event.type, lane: pick.lane, workflow: route.workflow, status: 'failed', reason: 'unknown_workflow', failedStep: null, sagaDigest: null }
      } else {
        const saga = await runSaga({
          def,
          event,
          deps: { policy, budget, retry, clock, span: root, clients, catalog, recordAudit, rng: rng.fork(`event:${event.id}`), seed, health },
        })
        outcome = {
          eventId: event.id,
          type: event.type,
          lane: pick.lane,
          workflow: def.name,
          status: saga.status,
          reason: saga.reason,
          failedStep: saga.failedStep,
          sagaDigest: saga.digest,
          steps: saga.steps.map((s) => ({ name: s.name, status: s.status, reason: s.reason, attempts: s.attempts.length })),
          results: Object.fromEntries(saga.steps.filter((s) => s.status === 'ok').map((s) => [s.name, s.output])),
        }
        if (saga.status === 'completed') {
          stats.completed += 1
          idem.complete(event.idempotencyKey, { status: 'completed', sagaDigest: saga.digest })
        } else {
          if (saga.status === 'denied') stats.denied += 1
          else if (saga.status === 'compensated') stats.compensated += 1
          else stats.failed += 1
          const entry = dlq.add({ event, reason: saga.reason, attempts: flattenAttempts(saga), workflow: def.name, step: saga.failedStep })
          if (entry?.requeueable) idem.release(event.idempotencyKey)
          else idem.complete(event.idempotencyKey, { status: saga.status, reason: saga.reason })
        }
      }
    }
    stats.processed += 1
    const final = Object.freeze({ ...outcome, startedMs, endedMs: clock.now(), forced: pick.forced })
    root.end(final.status === 'completed' ? 'ok' : final.status === 'denied' ? 'reject' : final.status === 'unrouted' ? 'skipped' : 'fail_closed', { reason: final.reason })
    outcomes.push(final)
    return final
  }

  async function step() {
    try {
      const pick = scheduler.next()
      if (!pick) return ok('read', { processed: false, outcome: null }, { seed })
      const outcome = await processItem(pick)
      return ok('read', { processed: true, outcome }, envelopeExtra(pick.item.event))
    } catch {
      return failClosed('internal_error', { seed })
    }
  }

  async function run({ maxEvents = Infinity } = {}) {
    if (running) return rejected('busy', { seed })
    running = true
    try {
      const limit = Number.isFinite(Number(maxEvents)) && Number(maxEvents) >= 0 ? Number(maxEvents) : Infinity
      let n = 0
      const ran = []
      while (n < limit) {
        const pick = scheduler.next()
        if (!pick) break
        const outcome = await processItem(pick)
        ran.push(outcome)
        n += 1
      }
      return ok('read', { processed: n, remaining: queue.total(), outcomes: ran.map((x) => ({ eventId: x.eventId, workflow: x.workflow, status: x.status, reason: x.reason })), runDigest: digest() }, { seed })
    } catch {
      return failClosed('internal_error', { seed })
    } finally {
      running = false
    }
  }

  function requeueDeadLetter(dlqSeq, { notBeforeMs } = {}) {
    try {
      const r = dlq.requeue(dlqSeq)
      if (!r.ok) {
        const fn = r.reason === 'malformed_input' ? rejected : failClosed
        return fn(r.reason, { seed })
      }
      const claim = idem.claim(r.event.idempotencyKey, r.event.id)
      if (!claim.claimed) return ok('read', { eventId: r.event.id, duplicate: true }, { ...envelopeExtra(r.event), reason: 'duplicate' })
      const q = enqueueEvent(r.event, { notBeforeMs })
      if (!q.ok) {
        idem.release(r.event.idempotencyKey)
        dlq.add({ event: r.event, reason: q.reason, detail: 'requeue' })
        return failClosed(q.reason, envelopeExtra(r.event))
      }
      return ok('read', { eventId: r.event.id, requeued: true, lane: q.lane }, envelopeExtra(r.event))
    } catch {
      return failClosed('internal_error', { seed })
    }
  }

  /** Request a live side effect directly. Always denied; recorded in the audit log. */
  function requestSideEffect(name, { humanApproved = false, requestId = '' } = {}) {
    try {
      const d = policy.decideSideEffect(name, humanApproved === true)
      recordAudit('deny', { requested: String(name), humanApproved: humanApproved === true, reason: d.reason, detail: d.detail }, requestId)
      if (d.allowed) return failClosed('internal_error', { seed, requestId })
      return failClosed(d.reason, { seed, requestId, action: 'deny' })
    } catch {
      return failClosed('internal_error', { seed })
    }
  }

  function digest() {
    const audits = audit.list()
    return sha256Hex(
      canonicalize({
        seed,
        outcomes: outcomes.map((x) => ({ eventId: x.eventId, workflow: x.workflow, status: x.status, reason: x.reason, sagaDigest: x.sagaDigest, startedMs: x.startedMs, endedMs: x.endedMs })),
        auditHead: audits.length ? audits[audits.length - 1].digest : null,
        traceDigest: tracer.digest(),
      }),
    )
  }

  function snapshot() {
    return Object.freeze({
      apiVersion: NX_API_VERSION,
      operational: false,
      seed,
      nowMs: clock.now(),
      stats: { ...stats },
      queue: queue.sizes(),
      budget: budget.snapshot(),
      scheduler: scheduler.stats(),
      dlq: { ...dlq.stats(), byReason: dlq.byReason() },
      idempotency: idem.stats(),
      policy: { ...policy.stats(), escalationAttempts: policy.escalationAttempts(), tightened: policy.tightened() },
      audit: { length: audit.length(), chain: audit.verifyChain() },
      trace: tracer.stats(),
      router: router.counts(),
      workflows: [...workflows.keys()].sort(),
      workflowErrors: workflowErrors.map((e) => ({ ...e })),
      catalog: catalog.stats(),
      digest: digest(),
    })
  }

  return Object.freeze({
    apiVersion: NX_API_VERSION,
    operational: false,
    seed,
    ingestReceipt,
    ingestWebhook,
    step,
    run,
    requeueDeadLetter,
    requestSideEffect,
    snapshot,
    digest,
    statusBoard: (boardOpts = {}) => buildStatusBoard({ snapshot: snapshot(), outcomes: outcomes.slice(), dlq: dlq.list(), ...boardOpts }),
    outcomes: () => outcomes.slice(),
    deadLetters: () => dlq.list(),
    auditEntries: () => audit.list(),
    verifyAudit: () => audit.verifyChain(),
    traces: () => tracer.list(),
    traceTree: (eventId) => tracer.tree(`trace_${eventId}`),
    schedulerHistory: () => scheduler.history(),
    ingestLog: () => ingestLog.map((x) => ({ ...x })),
    policyTable: () => policy.table(),
    clients,
    clock,
  })
}

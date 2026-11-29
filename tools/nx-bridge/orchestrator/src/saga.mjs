/**
 * Saga / workflow executor.
 *
 * A workflow is an ordered list of steps plus optional `finally` steps.
 * Each step names the capability it needs; the policy table is consulted
 * before every step. Denied mandatory steps stop the saga with
 * `denied_side_effect` (or `policy_denied`) and trigger compensation of the
 * steps that already completed, in reverse order. `finally` steps (typically
 * the audit receipt) always run, after compensation.
 *
 * Retries are inline against the logical clock and go through the retry
 * policy, which never retries http_403 or denied_side_effect.
 * Step handlers may throw; the throw is caught and becomes `step_threw`.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'

export const SAGA_STATUSES = Object.freeze(['completed', 'denied', 'failed', 'compensated'])
export const STEP_STATUSES = Object.freeze(['ok', 'reject', 'fail_closed', 'skipped', 'deny'])
const DENY_REASONS = new Set(['denied_side_effect', 'policy_denied', 'human_approval_insufficient'])
const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/

/** Structural validation; never throws. */
export function validateWorkflow(def) {
  const errors = []
  if (!def || typeof def !== 'object') return { ok: false, errors: ['not_object'] }
  if (typeof def.name !== 'string' || !NAME_RE.test(def.name)) errors.push('name')
  if (!Number.isInteger(def.version) || def.version < 1) errors.push('version')
  if (!Array.isArray(def.steps) || def.steps.length === 0) errors.push('steps')
  const seen = new Set()
  const all = [...(Array.isArray(def.steps) ? def.steps : []), ...(Array.isArray(def.finally) ? def.finally : [])]
  for (const [i, s] of all.entries()) {
    if (!s || typeof s !== 'object') {
      errors.push(`step[${i}]`)
      continue
    }
    if (typeof s.name !== 'string' || !NAME_RE.test(s.name)) errors.push(`step[${i}].name`)
    else if (seen.has(s.name)) errors.push(`step[${i}].duplicate:${s.name}`)
    else seen.add(s.name)
    if (typeof s.capability !== 'string' || !s.capability.includes('.')) errors.push(`step[${i}].capability`)
    if (typeof s.run !== 'function') errors.push(`step[${i}].run`)
    if (s.compensate !== undefined && typeof s.compensate !== 'function') errors.push(`step[${i}].compensate`)
    if (s.when !== undefined && typeof s.when !== 'function') errors.push(`step[${i}].when`)
    if (s.cost !== undefined && !(Number.isFinite(s.cost) && s.cost >= 0)) errors.push(`step[${i}].cost`)
  }
  if (def.finally !== undefined && !Array.isArray(def.finally)) errors.push('finally')
  return { ok: errors.length === 0, errors }
}

function normalizeStepResult(res) {
  if (!res || typeof res !== 'object') return { status: 'fail_closed', reason: 'malformed_input', output: null }
  const status = STEP_STATUSES.includes(res.status) ? res.status : 'fail_closed'
  const reason = typeof res.reason === 'string' ? res.reason : status === 'ok' ? 'ok' : 'malformed_input'
  const out = { status, reason, output: res.output ?? null }
  if (Number.isFinite(Number(res.retryAfterMs))) out.retryAfterMs = Number(res.retryAfterMs)
  return out
}

async function safeCall(fn, ...args) {
  try {
    return { threw: false, value: await fn(...args) }
  } catch {
    return { threw: true, value: null }
  }
}

function stepRecord(step, fields) {
  return Object.freeze({
    name: step.name,
    capability: step.capability,
    optional: step.optional === true,
    status: fields.status,
    reason: fields.reason,
    detail: fields.detail ?? null,
    attempts: Object.freeze((fields.attempts ?? []).map((a) => Object.freeze({ ...a }))),
    output: fields.output ?? null,
  })
}

/**
 * @param {object} args
 * @param {object} args.def workflow definition
 * @param {object} args.event OrchestratorEvent
 * @param {object} args.deps { policy, budget, retry, clock, tracer?, span?, ...extra exposed to steps }
 */
export async function runSaga({ def, event, deps } = {}) {
  const valid = validateWorkflow(def)
  if (!valid.ok || !event || !deps?.policy || !deps?.budget || !deps?.retry || !deps?.clock) {
    return Object.freeze({
      workflow: def?.name ?? null,
      version: def?.version ?? null,
      eventId: event?.id ?? null,
      status: 'failed',
      reason: valid.ok ? 'malformed_input' : 'unknown_workflow',
      steps: Object.freeze([]),
      compensations: Object.freeze([]),
      finallySteps: Object.freeze([]),
      startedMs: deps?.clock?.now?.() ?? 0,
      endedMs: deps?.clock?.now?.() ?? 0,
      digest: sha256Hex(canonicalize({ invalid: valid.errors })),
    })
  }
  const { policy, budget, retry, clock } = deps
  const span = deps.span?.child ? deps.span.child(`workflow:${def.name}`, { attrs: { version: def.version } }) : null
  const startedMs = clock.now()
  const results = {}
  const records = []
  const completed = []
  let failure = null
  let stepsRun = 0
  const ctx = { ...deps, event, results, workflow: def.name, saga: null }

  async function execStep(step, { mandatory }) {
    if (step.when && !(await safeCall(step.when, ctx)).value) {
      const rec = stepRecord(step, { status: 'skipped', reason: 'ok', detail: 'condition_false' })
      span?.addEvent('step.skipped', { step: step.name })
      return { rec, failed: false }
    }
    const decision = policy.decide({ capability: step.capability, humanApproved: event.humanApproved === true, requestId: event.requestId })
    if (!decision.allowed) {
      const rec = stepRecord(step, { status: 'deny', reason: decision.reason, detail: decision.detail })
      span?.addEvent('step.denied', { step: step.name, capability: step.capability, reason: decision.reason })
      return { rec, failed: mandatory && step.optional !== true, reason: decision.reason }
    }
    stepsRun += 1
    if (!budget.canRunSteps(stepsRun)) {
      const rec = stepRecord(step, { status: 'fail_closed', reason: 'budget_compute', detail: 'max_steps_per_event' })
      return { rec, failed: mandatory, reason: 'budget_compute' }
    }
    const stepSpan = span?.child ? span.child(`step:${step.name}`, { attrs: { capability: step.capability } }) : null
    const attempts = []
    let attempt = 0
    for (;;) {
      attempt += 1
      const charge = budget.charge(Number.isFinite(step.cost) ? step.cost : 1, `${def.name}.${step.name}`)
      if (!charge.ok) {
        attempts.push({ attempt, status: 'fail_closed', reason: charge.reason, atMs: clock.now() })
        stepSpan?.end('fail_closed', { reason: charge.reason })
        const rec = stepRecord(step, { status: 'fail_closed', reason: charge.reason, attempts })
        return { rec, failed: mandatory && step.optional !== true, reason: charge.reason }
      }
      clock.advance(Number.isFinite(step.durationMs) && step.durationMs >= 0 ? step.durationMs : 1)
      const call = await safeCall(step.run, ctx)
      const res = call.threw ? { status: 'fail_closed', reason: 'step_threw', output: null } : normalizeStepResult(call.value)
      attempts.push({ attempt, status: res.status, reason: res.reason, atMs: clock.now() })
      if (res.status === 'ok' || res.status === 'skipped') {
        results[step.name] = res.output
        stepSpan?.end(res.status === 'ok' ? 'ok' : 'skipped', { reason: res.reason })
        const rec = stepRecord(step, { status: res.status, reason: res.reason, attempts, output: res.output })
        return { rec, failed: false, completed: res.status === 'ok' }
      }
      const plan = retry.next({ reason: res.reason, attempt, retryAfterMs: res.retryAfterMs })
      if (plan.retry) {
        stepSpan?.addEvent('retry', { attempt, reason: res.reason, delayMs: plan.delayMs })
        clock.advance(plan.delayMs)
        continue
      }
      const finalReason = plan.reason
      stepSpan?.end(res.status === 'deny' ? 'fail_closed' : res.status, { reason: finalReason })
      const rec = stepRecord(step, { status: res.status, reason: finalReason, attempts, output: res.output, detail: plan.terminal })
      return { rec, failed: mandatory && step.optional !== true, reason: finalReason }
    }
  }

  for (const step of def.steps) {
    const r = await execStep(step, { mandatory: true })
    records.push(r.rec)
    if (r.completed) completed.push(step)
    if (r.failed) {
      failure = { reason: r.reason, step: step.name }
      break
    }
  }

  const compensations = []
  if (failure) {
    for (const step of completed.slice().reverse()) {
      if (typeof step.compensate !== 'function') continue
      const call = await safeCall(step.compensate, ctx, results[step.name])
      compensations.push(Object.freeze({ step: step.name, status: call.threw ? 'fail_closed' : 'ok', reason: call.threw ? 'step_threw' : 'ok' }))
      span?.addEvent('compensated', { step: step.name })
    }
  }

  let status = 'completed'
  let reason = 'ok'
  if (failure) {
    reason = failure.reason
    if (DENY_REASONS.has(failure.reason)) status = 'denied'
    else status = compensations.length ? 'compensated' : 'failed'
  }
  ctx.saga = Object.freeze({ status, reason, failedStep: failure?.step ?? null })

  const finallySteps = []
  for (const step of Array.isArray(def.finally) ? def.finally : []) {
    const r = await execStep(step, { mandatory: false })
    finallySteps.push(r.rec)
  }

  span?.end(status === 'completed' ? 'ok' : status === 'denied' ? 'reject' : 'fail_closed', { reason })
  const endedMs = clock.now()
  const body = {
    workflow: def.name,
    version: def.version,
    eventId: event.id,
    status,
    reason,
    failedStep: failure?.step ?? null,
    steps: records.map((r) => ({ name: r.name, status: r.status, reason: r.reason, attempts: r.attempts.length, output: r.output })),
    compensations,
    finallySteps: finallySteps.map((r) => ({ name: r.name, status: r.status, reason: r.reason })),
    startedMs,
    endedMs,
  }
  return Object.freeze({
    workflow: def.name,
    version: def.version,
    eventId: event.id,
    status,
    reason,
    failedStep: failure?.step ?? null,
    steps: Object.freeze(records),
    compensations: Object.freeze(compensations),
    finallySteps: Object.freeze(finallySteps),
    startedMs,
    endedMs,
    digest: sha256Hex(canonicalize(body)),
  })
}

/** Helper for step handlers: wrap a plain value as an ok step result. */
export function stepOk(output, reason = 'ok') {
  return { status: 'ok', reason, output: output ?? null }
}

export function stepReject(reason, output = null) {
  return { status: 'reject', reason, output }
}

export function stepFail(reason, output = null) {
  return { status: 'fail_closed', reason, output }
}

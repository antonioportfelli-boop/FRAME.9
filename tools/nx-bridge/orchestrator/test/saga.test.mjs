import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBudget } from '../src/budget.mjs'
import { createLogicalClock } from '../src/clock.mjs'
import { createPolicy } from '../src/policy.mjs'
import { createRetryPolicy } from '../src/retry.mjs'
import { createRng } from '../src/rng.mjs'
import { runSaga, stepFail, stepOk, stepReject, validateWorkflow } from '../src/saga.mjs'
import { createTracer } from '../src/trace.mjs'

const event = (extra = {}) => ({ id: 'nxr_test', type: 'github.push', requestId: 'r', humanApproved: false, requestedSideEffects: [], attrs: {}, ...extra })

function deps({ budget = {}, retry = { jitter: 'none', baseDelayMs: 10 } } = {}) {
  const clock = createLogicalClock({ startMs: 0 })
  const tracer = createTracer({ now: clock.now })
  return {
    clock,
    tracer,
    policy: createPolicy(),
    budget: createBudget(budget, clock),
    retry: createRetryPolicy(retry, createRng('saga')),
    span: tracer.startSpan('root', { traceId: 'T' }),
  }
}

const read = (name, run, extra = {}) => ({ name, capability: 'github.read', run, ...extra })

test('validateWorkflow catches structural problems', () => {
  assert.equal(validateWorkflow(null).ok, false)
  const v = validateWorkflow({ name: 'Bad Name', version: 0, steps: [{ name: 'a', capability: 'x', run: 1 }, { name: 'a', capability: 'github.read', run() {} }], finally: 'no' })
  assert.equal(v.ok, false)
  for (const e of ['name', 'version', 'step[0].capability', 'step[0].run', 'step[1].duplicate:a', 'finally']) assert.ok(v.errors.includes(e), e)
  assert.equal(validateWorkflow({ name: 'ok_flow', version: 1, steps: [read('a', () => stepOk())] }).ok, true)
  assert.ok(validateWorkflow({ name: 'ok_flow', version: 1, steps: [] }).errors.includes('steps'))
  assert.ok(validateWorkflow({ name: 'ok_flow', version: 1, steps: [read('a', () => 1, { cost: -1, when: 3, compensate: 'x' })] }).errors.length >= 3)
})

test('completed saga records each step and a digest', async () => {
  const d = deps()
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk({ x: 1 })), read('b', (ctx) => stepOk({ y: ctx.results.a.x + 1 }))] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.status, 'completed')
  assert.equal(r.reason, 'ok')
  assert.deepEqual(r.steps.map((s) => [s.name, s.status]), [['a', 'ok'], ['b', 'ok']])
  assert.deepEqual(r.steps[1].output, { y: 2 })
  assert.match(r.digest, /^[0-9a-f]{64}$/)
  assert.ok(Object.isFrozen(r))
})

test('a denied mandatory step stops the saga as denied and compensates', async () => {
  const d = deps()
  const log = []
  const def = {
    name: 'flow',
    version: 1,
    steps: [read('a', () => stepOk(1), { compensate: () => log.push('undo-a') }), { name: 'merge_it', capability: 'github.merge', run: () => stepOk('merged!') }, read('c', () => stepOk())],
  }
  const r = await runSaga({ def, event: event({ humanApproved: true }), deps: d })
  assert.equal(r.status, 'denied')
  assert.equal(r.reason, 'denied_side_effect')
  assert.equal(r.failedStep, 'merge_it')
  assert.deepEqual(r.steps.map((s) => s.name), ['a', 'merge_it'])
  assert.equal(r.steps[1].detail, 'human_approval_insufficient')
  assert.deepEqual(log, ['undo-a'])
  assert.deepEqual(r.compensations.map((c) => c.step), ['a'])
})

test('a denied optional step is skipped and the saga completes', async () => {
  const d = deps()
  const def = { name: 'flow', version: 1, steps: [{ name: 'live_ai', capability: 'openai.complete_live', optional: true, run: () => stepOk() }, read('b', () => stepOk())] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.status, 'completed')
  assert.equal(r.steps[0].status, 'deny')
})

test('transient failures retry on the logical clock and then succeed', async () => {
  const d = deps()
  let n = 0
  const def = { name: 'flow', version: 1, steps: [read('a', () => (++n < 3 ? stepFail('http_503') : stepOk('done')))] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.status, 'completed')
  assert.equal(r.steps[0].attempts.length, 3)
  // durations 1ms x3 + backoff 10 + 20
  assert.equal(d.clock.now(), 33)
})

test('http_403 is attempted exactly once', async () => {
  const d = deps()
  let calls = 0
  const def = { name: 'flow', version: 1, steps: [read('a', () => (calls++, stepFail('http_403')))] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(calls, 1)
  assert.equal(r.status, 'failed')
  assert.equal(r.reason, 'http_403')
  assert.equal(r.steps[0].detail, 'not_retryable')
})

test('a step returning deny/denied_side_effect is attempted once and denies the saga', async () => {
  const d = deps()
  let calls = 0
  const def = { name: 'flow', version: 1, steps: [read('a', () => (calls++, { status: 'deny', reason: 'denied_side_effect' }))] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(calls, 1)
  assert.equal(r.status, 'denied')
})

test('retries exhausted produces retries_exhausted', async () => {
  const d = deps({ retry: { maxAttempts: 2, jitter: 'none' } })
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepFail('transport_error'))] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.reason, 'retries_exhausted')
  assert.equal(r.steps[0].attempts.length, 2)
})

test('throwing handlers become step_threw and never escape', async () => {
  const d = deps()
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk(), { compensate: () => { throw new Error('x') } }), read('b', () => { throw new Error('boom') })] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.status, 'compensated')
  assert.equal(r.reason, 'step_threw')
  assert.deepEqual(r.compensations, [{ step: 'a', status: 'fail_closed', reason: 'step_threw' }])
})

test('non-object step results fail closed as malformed_input', async () => {
  const d = deps()
  const r = await runSaga({ def: { name: 'flow', version: 1, steps: [read('a', () => 'yes')] }, event: event(), deps: d })
  assert.equal(r.reason, 'malformed_input')
})

test('when=false skips a step without consulting the budget', async () => {
  const d = deps()
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk(), { when: () => false }), read('b', () => stepOk())] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.steps[0].status, 'skipped')
  assert.equal(r.steps[0].detail, 'condition_false')
  assert.equal(d.budget.snapshot().usedUnits, 1)
})

test('finally steps always run and see the saga status', async () => {
  const d = deps()
  let seen = null
  const def = {
    name: 'flow',
    version: 1,
    steps: [read('a', () => stepReject('catalog_miss'))],
    finally: [{ name: 'audit', capability: 'audit.append', run: (ctx) => ((seen = ctx.saga), stepOk()) }],
  }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.status, 'failed')
  assert.deepEqual({ ...seen }, { status: 'failed', reason: 'catalog_miss', failedStep: 'a' })
  assert.deepEqual(r.finallySteps.map((s) => [s.name, s.status]), [['audit', 'ok']])
})

test('compute budget exhaustion fails the step with budget_compute', async () => {
  const d = deps({ budget: { computeUnits: 3 } })
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk(), { cost: 2 }), read('b', () => stepOk(), { cost: 2 })] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.reason, 'budget_compute')
  assert.equal(r.failedStep, 'b')
})

test('maxStepsPerEvent caps executed steps', async () => {
  const d = deps({ budget: { maxStepsPerEvent: 1 } })
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk()), read('b', () => stepOk())] }
  const r = await runSaga({ def, event: event(), deps: d })
  assert.equal(r.steps[1].detail, 'max_steps_per_event')
})

test('saga spans nest under the provided root span', async () => {
  const d = deps()
  await runSaga({ def: { name: 'flow', version: 1, steps: [read('a', () => stepOk())] }, event: event(), deps: d })
  d.span.end('ok')
  const tree = d.tracer.tree('T')
  assert.equal(tree[0].children[0].span.name, 'workflow:flow')
  assert.equal(tree[0].children[0].children[0].span.name, 'step:a')
})

test('invalid definitions or deps fail without throwing', async () => {
  const r1 = await runSaga({ def: { name: 'x' }, event: event(), deps: deps() })
  assert.equal(r1.reason, 'unknown_workflow')
  const r2 = await runSaga({ def: { name: 'flow', version: 1, steps: [read('a', () => stepOk())] }, event: event(), deps: {} })
  assert.equal(r2.reason, 'malformed_input')
  const r3 = await runSaga()
  assert.equal(r3.status, 'failed')
})

test('identical inputs produce identical saga digests', async () => {
  const def = { name: 'flow', version: 1, steps: [read('a', () => stepOk({ v: 1 })), read('b', () => stepFail('http_503'), { optional: true })] }
  const a = await runSaga({ def, event: event(), deps: deps() })
  const b = await runSaga({ def, event: event(), deps: deps() })
  assert.equal(a.digest, b.digest)
  assert.equal(a.status, 'completed')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { canonicalize, provenanceDigest } from './api.mjs'
import { run, buildSimulator, Simulator, EventQueue, Rng, MODELS } from './index.mjs'
import { weightedPick } from './models.mjs'

const SIR = { model: 'sir', params: { population: 400, initialInfected: 10, beta: 300, gamma: 100, timeSpread: 3 }, horizon: 1_000_000 }
const QUEUE = {
  model: 'bounded_queue',
  params: { capacity: 4, arrivalSpread: 3, serviceSpread: 5 },
  horizon: 3000,
  script: [{ at: 200, type: 'burst', payload: { count: 12 } }, { at: 2500, type: 'close' }],
}
const req = (input, seed = 'seed-a', extra = {}) => ({ requestId: 'req-1', engine: 'simulation', input, budget: { computeUnits: 1e6, deadlineMs: 1e6, seed }, ...extra })
const digestOf = (input, seed) => {
  const sim = buildSimulator(input, seed)
  sim.run({ until: input.horizon })
  return sim.digest
}

test('rng: sfc32 stream is seed-deterministic, seed-sensitive and state-roundtrips', () => {
  const a = Rng.fromSeed('x')
  const b = Rng.fromSeed('x')
  const c = Rng.fromSeed('y')
  const sa = Array.from({ length: 64 }, () => a.u32())
  assert.deepEqual(sa, Array.from({ length: 64 }, () => b.u32()))
  assert.notDeepEqual(sa, Array.from({ length: 64 }, () => c.u32()))
  assert.ok(sa.every((x) => Number.isInteger(x) && x >= 0 && x < 2 ** 32))
  const r = Rng.fromState(JSON.parse(JSON.stringify(a.getState())))
  assert.deepEqual(Array.from({ length: 16 }, () => r.u32()), Array.from({ length: 16 }, () => a.u32()))
  assert.throws(() => Rng.fromState({ s: [1, 2, 3] }))
  assert.throws(() => Rng.fromState({ s: [1, 2, 3, 2 ** 40] }))
})

test('rng: int(n) stays in range, covers all values, rejects bad n', () => {
  const r = Rng.fromSeed('int')
  const seen = new Array(7).fill(0)
  for (let i = 0; i < 7000; i++) seen[r.int(7)]++
  assert.ok(seen.every((n) => n > 800 && n < 1200), `roughly uniform: ${seen}`)
  assert.equal(r.int(1), 0)
  for (const bad of [0, -1, 1.5, NaN, 2 ** 33]) assert.throws(() => r.int(bad), RangeError)
})

test('weightedPick: deterministic, respects zero weights, scales huge totals', () => {
  const r = Rng.fromSeed('w')
  assert.equal(weightedPick(r, [0, 0]), -1)
  for (let i = 0; i < 50; i++) assert.equal(weightedPick(r, [0, 5]), 1)
  const counts = [0, 0]
  for (let i = 0; i < 2000; i++) counts[weightedPick(r, [3e12, 1e12])]++
  assert.ok(counts[0] > counts[1] * 2, `3:1 skew kept after scaling: ${counts}`)
})

test('event queue: total order by (time, priority, seq)', () => {
  const q = new EventQueue()
  const evs = [
    { time: 5, priority: 0, seq: 0 },
    { time: 1, priority: 0, seq: 1 },
    { time: 1, priority: -1, seq: 2 },
    { time: 1, priority: 0, seq: 3 },
    { time: 0, priority: 9, seq: 4 },
  ]
  for (const e of evs) q.push(e)
  assert.deepEqual(q.toSortedArray().map((e) => e.seq), [4, 2, 1, 3, 0])
  const out = []
  while (q.size) out.push(q.pop().seq)
  assert.deepEqual(out, [4, 2, 1, 3, 0])
  assert.equal(q.pop(), undefined)
})

test('kernel: cannot schedule in the past, unknown handlers throw inside kernel, budget stops run', () => {
  const sim = buildSimulator(SIR, 's')
  sim.run({ until: 50 })
  assert.throws(() => sim.schedule(sim.now - 1, 'transition'), RangeError)
  const stop = sim.run({ maxTicks: 3 })
  assert.deepEqual(stop, { reason: 'budget_exhausted', ticks: 3 })
  const bad = new Simulator({ name: 'x', handlers: {} })
  bad.schedule(0, 'toString')
  assert.throws(() => bad.step(), TypeError)
})

test('replay: same seed + script => same trace digest; changed seed or script diverges', () => {
  for (const input of [SIR, QUEUE]) {
    const d = digestOf(input, 'seed-a')
    assert.equal(digestOf(input, 'seed-a'), d)
    assert.notEqual(digestOf(input, 'seed-b'), d, `${input.model} diverges on seed change`)
  }
  const altScript = { ...QUEUE, script: [{ at: 201, type: 'burst', payload: { count: 12 } }, QUEUE.script[1]] }
  assert.notEqual(digestOf(altScript, 'seed-a'), digestOf(QUEUE, 'seed-a'))
})

test('restore(snapshot) continues identically to a never-snapshotted run', () => {
  for (const input of [SIR, QUEUE]) {
    const model = MODELS[input.model]
    const straight = buildSimulator(input, 'seed-r')
    straight.run({ until: input.horizon })

    const first = buildSimulator(input, 'seed-r')
    first.run({ maxTicks: Math.floor(straight.ticks / 2) })
    const snap = JSON.parse(JSON.stringify(first.snapshot()))
    const resumed = Simulator.restore(model, snap)
    resumed.run({ until: input.horizon })
    first.run({ until: input.horizon }) // original object also unaffected by snapshotting

    for (const s of [resumed, first]) {
      assert.equal(s.digest, straight.digest)
      assert.equal(s.ticks, straight.ticks)
      assert.equal(s.now, straight.now)
      assert.deepEqual(s.entities, straight.entities)
      assert.deepEqual(s.rng.getState(), straight.rng.getState())
    }
    assert.deepEqual(resumed.snapshot(), straight.snapshot())
  }
  assert.throws(() => Simulator.restore(MODELS.sir, buildSimulator(QUEUE, 's').snapshot()), TypeError)
})

test('sir fixture: integer compartments conserve population and epidemic burns out', () => {
  const r = run(req(SIR))
  assert.equal(r.status, 'ok')
  const c = r.output.finalState.sir
  assert.equal(c.S + c.I + c.R, 400)
  assert.equal(c.I, 0)
  assert.equal(r.output.stopReason, 'drained')
  assert.ok(c.peakI > 10 && c.infections > 0 && c.recoveries === c.infections + 10)
  assert.ok(r.citations.some((x) => x.id === 'kermack-mckendrick-1927'))
  const vax = run(req({ ...SIR, script: [{ at: 0, type: 'vaccinate', payload: { count: 390 } }] }))
  assert.equal(vax.output.finalState.sir.infections, 0, 'vaccinating every susceptible at t=0 blocks spread')
  const imp = run(req({ ...SIR, params: { ...SIR.params, initialInfected: 0 }, script: [{ at: 10, type: 'import', payload: { count: 5 } }] }))
  assert.equal(imp.status, 'ok')
  assert.ok(imp.output.finalState.sir.recoveries >= 5)
})

test('bounded queue fixture: capacity holds, overflow dropped, customers conserved', () => {
  const r = run(req(QUEUE))
  assert.equal(r.status, 'ok')
  const q = r.output.finalState.queue
  assert.ok(q.dropped > 0, 'burst into capacity 4 must drop')
  assert.ok(q.maxWaiting <= 3)
  assert.equal(q.arrived, q.served + q.dropped + q.waiting + q.inService)
  assert.equal(q.open, false)
})

test('run(): contract fields, byte-identical on same seed, provenance recomputable, frozen', () => {
  const a = run(req(SIR))
  const b = run(req(SIR))
  assert.equal(canonicalize(a), canonicalize(b))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.equal(a.operational, false)
  assert.deepEqual(a.repro, { seed: 'seed-a', apiVersion: 'kratt-engine/v1' })
  assert.equal(a.provenanceDigest, provenanceDigest({ requestId: 'req-1', engine: 'simulation', seed: 'seed-a', input: SIR, output: a.output }))
  assert.match(a.provenanceDigest, /^[0-9a-f]{64}$/)
  assert.equal(a.evidence.kind, 'simulation_trace')
  assert.ok(a.evidence.digests.includes(a.output.traceDigest))
  assert.equal(a.evidence.artifacts[0].sha256, a.output.snapshotDigest)
  assert.equal(a.uncertainty.kind, 'qualitative')
  assert.ok(a.citations.length >= 2)
  assert.deepEqual(a.independentCriticism, ['not_run'])
  assert.ok(a.computeUnitsUsed > 0 && a.computeUnitsUsed <= 1e6 && a.computeUnitsUsed === a.output.ticks)
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.output.finalState.sir) && Object.isFrozen(a.citations[0]))
  const c = run(req(SIR, 'seed-b'))
  assert.notEqual(c.output.traceDigest, a.output.traceDigest)
  assert.notEqual(c.provenanceDigest, a.provenanceDigest)
})

test('budget overflow => reject with partial units, never a silent overrun', () => {
  const full = run(req(QUEUE)).computeUnitsUsed
  for (const budget of [{ computeUnits: 50, deadlineMs: 1e6 }, { computeUnits: 1e6, deadlineMs: 50 }, { computeUnits: 50.9, deadlineMs: 1e6 }]) {
    const r = run({ ...req(QUEUE), budget: { ...budget, seed: 's' } })
    assert.equal(r.status, 'reject')
    assert.equal(r.reason, 'budget_exhausted')
    assert.equal(r.output, null)
    assert.equal(r.computeUnitsUsed, 50)
    assert.equal(r.operational, false)
    assert.deepEqual(r.citations, [])
  }
  const exact = run({ ...req(QUEUE), budget: { computeUnits: full, deadlineMs: full, seed: 'seed-a' } })
  assert.equal(exact.status, 'ok')
  assert.equal(exact.computeUnitsUsed, full)
})

test('malformed, hostile and wrong-engine requests fail closed without throwing', () => {
  const good = req(SIR)
  const withProto = JSON.parse('{"requestId":"r","engine":"simulation","input":{"model":"sir","__proto__":{"x":1}},"budget":{"computeUnits":1,"deadlineMs":1,"seed":"s"}}')
  const getter = { ...good, get input() { throw new Error('boom') } }
  const cyclic = { ...good, input: { ...SIR } }
  cyclic.input.self = cyclic
  const proxy = new Proxy(good, { ownKeys() { throw new Error('trap') } })
  let deep = {}
  for (let i = 0; i < 20; i++) deep = { d: deep }
  class Fancy { constructor() { Object.assign(this, good) } }
  const bad = [
    undefined, null, 0, 'run', [], {}, withProto, getter, cyclic, proxy, new Fancy(),
    { ...good, engine: 'reasoning' }, { ...good, engine: 'Simulation' }, { ...good, requestId: '' },
    { ...good, budget: undefined }, { ...good, budget: { ...good.budget, computeUnits: 0 } },
    { ...good, budget: { ...good.budget, computeUnits: NaN } }, { ...good, budget: { ...good.budget, deadlineMs: Infinity } },
    { ...good, budget: { ...good.budget, seed: 7 } }, { ...good, budget: { ...good.budget, wallClock: true } },
    { ...good, humanApproved: 'yes' }, { ...good, activate: true }, { ...good, input: deep },
    { ...good, input: { ...SIR, model: 'eval' } }, { ...good, input: { ...SIR, model: 'toString' } },
    { ...good, input: { ...SIR, horizon: 0 } }, { ...good, input: { ...SIR, horizon: 1.5 } },
    { ...good, input: { ...SIR, params: { ...SIR.params, initialInfected: 401 } } },
    { ...good, input: { ...SIR, params: { ...SIR.params, beta: -1 } } },
    { ...good, input: { ...SIR, params: { ...SIR.params, extra: 1 } } },
    { ...good, input: { ...SIR, deploy: true } },
    { ...good, input: { ...SIR, script: [{ at: 1, type: 'burst', payload: { count: 1 } }] } },
    { ...good, input: { ...SIR, script: [{ at: -1, type: 'vaccinate', payload: { count: 1 } }] } },
    { ...good, input: { ...SIR, script: [{ at: 1, type: 'vaccinate', payload: { count: 1, x: 2 } }] } },
    { ...good, input: { ...QUEUE, script: [{ at: 1, type: 'close', payload: { count: 1 } }] } },
    { ...good, input: { ...SIR, script: 'vaccinate' } },
  ]
  for (const [i, r] of bad.entries()) {
    let res
    assert.doesNotThrow(() => { res = run(r) }, `case ${i}`)
    assert.equal(res.status, 'fail_closed', `case ${i}: ${res.reason}`)
    assert.equal(res.operational, false)
    assert.equal(res.output, null)
    assert.equal(res.computeUnitsUsed, 0)
    assert.ok(Object.isFrozen(res))
  }
  assert.equal(Object.prototype.x, undefined)
})

test('humanApproved/actorId never activate the engine or change the result payload', () => {
  const plain = run(req(SIR))
  const approved = run(req(SIR, 'seed-a', { humanApproved: true, actorId: 'kratt-01' }))
  assert.equal(approved.status, 'ok')
  assert.equal(approved.operational, false)
  assert.deepEqual(approved.output, plain.output)
})

test('source is offline: no env, network, child processes, eval or wall clock', () => {
  const dir = new URL('./', import.meta.url)
  const banned = [/process\.env/, /child_process/, /\beval\s*\(/, /new Function/, /\bfetch\s*\(/, /node:(net|http|https|dgram|dns|tls|worker_threads)/, /Date\.now|new Date|performance\.now|setTimeout|setInterval/, /Math\.random/, /writeFile|appendFile/]
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) {
    const src = readFileSync(new URL(f, dir), 'utf8')
    for (const re of banned) assert.equal(re.test(src), false, `${f} matches ${re}`)
  }
})

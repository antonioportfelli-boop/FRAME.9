import test from 'node:test'
import assert from 'node:assert/strict'
import { run, runEqualBudget, ENGINE } from '../index.mjs'
import { canonicalize } from '../api.mjs'
import { parseProblem } from '../language.mjs'
import { checkFarkas, checkTree, checkSolution } from '../certificate.mjs'
import { parseRational } from '../rational.mjs'

const budget = (computeUnits = 10_000, seed = 'seed-a', deadlineMs = 10_000) => ({ computeUnits, deadlineMs, seed })
const req = (input, b = budget(), extra = {}) => ({ requestId: 'req-1', engine: ENGINE, input, budget: b, ...extra })
const intVar = (name, lo = 0, hi = 10) => ({ name, lo, hi, type: 'integer' })

// Textbook ILP: LP relaxation optimum (9/4, 15/4) = 165/4, integer optimum (0, 5) = 40.
const KNOWN = {
  variables: [intVar('x'), intVar('y')],
  constraints: ['cap: x + y <= 6', 'mix: 5x + 9y <= 45'],
  objectives: [{ id: 'profit', sense: 'max', expr: '5x + 8y' }],
}

function assertEnvelope(r) {
  assert.equal(r.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
  assert.match(r.provenanceDigest, /^[0-9a-f]{64}$/)
  assert.ok(Array.isArray(r.evidence.statements) && Array.isArray(r.evidence.digests) && Array.isArray(r.evidence.artifacts))
  assert.ok(Array.isArray(r.uncertainty.notes))
  assert.ok(Array.isArray(r.citations))
  assert.equal(r.repro.apiVersion, 'kratt-engine/v1')
  assert.ok(Object.isFrozen(r))
}

test('known fixture optimum is found under a sufficient budget (branching required)', () => {
  const r = run(req(KNOWN))
  assertEnvelope(r)
  assert.equal(r.status, 'ok')
  assert.equal(r.output.outcome, 'optimal')
  assert.deepEqual(r.output.solution.values, { x: '0', y: '5' })
  assert.equal(r.output.solution.objectives[0].value, '40')
  assert.ok(r.output.nodesRecorded > 1, 'LP relaxation is fractional so B&B must branch')
  assert.ok(r.citations.length >= 3 && r.citations.every((c) => c.id && c.source && c.locator))
  assert.equal(r.repro.seed, 'seed-a')
  assert.ok(r.computeUnitsUsed > 0 && r.computeUnitsUsed <= 10_000)
  assert.ok(Object.isFrozen(r.output.solution.values))
})

test('both search strategies and every seed agree on the optimum value', () => {
  for (const strategy of ['best_first', 'depth_first']) {
    for (const branching of ['most_fractional', 'first_fractional']) {
      for (const seed of ['a', 'b', 'c']) {
        const r = run(req({ ...KNOWN, search: { strategy, branching } }, budget(10_000, seed)))
        assert.equal(r.status, 'ok', `${strategy}/${branching}/${seed}`)
        assert.equal(r.output.solution.objectives[0].value, '40')
      }
    }
  }
})

test('same seed + input => byte-identical result; seed recorded in repro', () => {
  const a = run(req({ ...KNOWN, search: { strategy: 'depth_first' } }, budget(10_000, 'repro')))
  const b = run(req({ ...KNOWN, search: { strategy: 'depth_first' } }, budget(10_000, 'repro')))
  assert.equal(canonicalize(a), canonicalize(b))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  const c = run(req({ ...KNOWN, search: { strategy: 'depth_first' } }, budget(10_000, 'other')))
  assert.notEqual(a.provenanceDigest, c.provenanceDigest)
})

test('exact continuous LP, min sense, constants, object-form terms and equality rows', () => {
  const lp = run(req({
    variables: [{ name: 'x', lo: 0, hi: 10 }, { name: 'y', lo: 0, hi: 10 }],
    constraints: ['x + 2y <= 4', { id: 'c2', terms: { x: 3, y: 1 }, op: '<=', rhs: 6 }],
    objectives: [{ id: 'f', sense: 'max', expr: 'x + y' }],
  }))
  assert.equal(lp.status, 'ok')
  assert.deepEqual(lp.output.solution.values, { x: '8/5', y: '6/5' })
  assert.equal(lp.output.solution.objectives[0].value, '14/5')
  const mn = run(req({
    variables: [intVar('a', -5, 5), intVar('b', -5, 5)],
    constraints: [{ id: 'sum', expr: 'a + b = 3' }, 'a - b >= 1.5'],
    objectives: [{ id: 'cost', sense: 'min', terms: { a: 2, b: '1/2' }, constant: 10 }],
  }))
  assert.equal(mn.status, 'ok')
  // a + b = 3, a - b >= 1.5 => a >= 2.25 => a = 3, b = 0 minimises 2a + b/2 (a=3,b=0 -> 16)
  assert.deepEqual(mn.output.solution.values, { a: '3', b: '0' })
  assert.equal(mn.output.solution.objectives[0].value, '16')
})

test('feasibility mode (no objective) returns a re-checked feasible point', () => {
  const r = run(req({ variables: [intVar('x', 0, 9), intVar('y', 0, 9)], constraints: ['3x + 5y = 22'] }))
  assert.equal(r.status, 'ok')
  assert.equal(r.output.outcome, 'feasible')
  const { x, y } = r.output.solution.values
  assert.equal(3 * Number(x) + 5 * Number(y), 22)
})

test('LP-infeasible problem returns a verified Farkas certificate, not ok', () => {
  const input = { variables: [intVar('x', 0, 3), intVar('y', 0, 3)], constraints: ['need: x + y >= 10', 'x - y <= 1'], objectives: [{ id: 'f', sense: 'max', expr: 'x' }] }
  const r = run(req(input))
  assertEnvelope(r)
  assert.equal(r.status, 'reject')
  assert.equal(r.output.outcome, 'infeasible')
  assert.equal(r.output.certificate.verified, true)
  const p = parseProblem(input)
  assert.equal(checkTree(p, r.output.certificate).ok, true)
  const leaf = r.output.certificate.nodes[0]
  const box = { lo: p.vars.map((v) => v.lo), hi: p.vars.map((v) => v.hi) }
  assert.equal(checkFarkas(p, leaf.certificate, box).ok, true)
  // tampering: flipping the sign or scaling to zero must not verify
  const flipped = { multipliers: Object.fromEntries(Object.entries(leaf.certificate.multipliers).map(([k, v]) => [k, v.startsWith('-') ? v.slice(1) : `-${v}`])) }
  assert.equal(checkFarkas(p, flipped, box).ok, false)
  assert.equal(checkFarkas(p, { multipliers: {} }, box).ok, false)
})

test('integer-infeasible (LP-feasible) problem returns a verified branch-and-bound tree certificate', () => {
  const input = { variables: [intVar('x', 0, 5), intVar('y', 0, 5)], constraints: ['parity: 2x + 2y = 3'], objectives: [{ id: 'f', sense: 'min', expr: 'x' }] }
  const r = run(req(input))
  assert.equal(r.status, 'reject')
  assert.equal(r.output.outcome, 'infeasible')
  const cert = r.output.certificate
  assert.ok(cert.nodes.length >= 3 && cert.leaves >= 2)
  const p = parseProblem(input)
  assert.equal(checkTree(p, cert).ok, true)
  // drop a leaf => tree no longer covers the domain
  const broken = { nodes: cert.nodes.filter((n, i) => i !== cert.nodes.length - 1) }
  assert.equal(checkTree(p, broken).ok, false)
  // empty integer domain at the root is certified too
  const empty = run(req({ variables: [{ name: 'z', lo: 0.2, hi: 0.8, type: 'integer' }] }))
  assert.equal(empty.status, 'reject')
  assert.equal(empty.output.certificate.nodes[0].outcome, 'empty_domain')
})

test('tight budget returns reject with best-so-far and evidence, never a fake optimum', () => {
  const full = run(req(KNOWN)).computeUnitsUsed
  let sawBestSoFar = false
  for (let cu = 1; cu < full; cu++) {
    const r = run(req(KNOWN, budget(cu)))
    assertEnvelope(r)
    assert.equal(r.status, 'reject', `cu=${cu}`)
    assert.equal(r.output.outcome, 'budget_exhausted')
    assert.equal(r.output.optimalityProven, false)
    assert.ok(r.computeUnitsUsed <= cu, 'never silently exceed')
    assert.equal(r.output.accounting.exhaustedBy, 'compute_units')
    assert.ok(r.evidence.statements.some((s) => /NOT a proven optimum/.test(s)))
    if (r.output.bestSoFar) {
      sawBestSoFar = true
      assert.ok(Number(r.output.bestSoFar.objectives[0].approx) <= 40)
      assert.equal(checkSolution(parseProblem(KNOWN), Object.values(r.output.bestSoFar.values).map(parseRational)).ok, true)
      assert.equal(r.uncertainty.kind, 'interval')
      assert.ok(r.uncertainty.bounds.hi >= 40)
    }
  }
  assert.ok(sawBestSoFar, 'some tight budget must expose a best-so-far incumbent')
  const ok = run(req(KNOWN, budget(full)))
  assert.equal(ok.status, 'ok')
})

test('logical deadline is a tick budget too (no wall clock)', () => {
  const r = run(req(KNOWN, budget(10_000, 's', 3)))
  assert.equal(r.status, 'reject')
  assert.equal(r.output.accounting.exhaustedBy, 'deadline_ms')
  assert.ok(r.output.accounting.logicalMsUsed <= 3)
})

test('two-objective Pareto front matches brute-force enumeration', () => {
  const input = {
    variables: [intVar('x', 0, 4), intVar('y', 0, 4)],
    constraints: ['x + y <= 5', '2x + y <= 8'],
    objectives: [{ id: 'gain', sense: 'max', expr: '3x + y' }, { id: 'risk', sense: 'min', expr: 'x - 2y' }],
  }
  const r = run(req(input))
  assert.equal(r.status, 'ok')
  assert.equal(r.output.outcome, 'front_complete')
  const pts = []
  for (let x = 0; x <= 4; x++) for (let y = 0; y <= 4; y++) if (x + y <= 5 && 2 * x + y <= 8) pts.push([3 * x + y, x - 2 * y])
  const dominated = (a) => pts.some((b) => b[0] >= a[0] && b[1] <= a[1] && (b[0] > a[0] || b[1] < a[1]))
  const truth = [...new Set(pts.filter((a) => !dominated(a)).map((a) => a.join(',')))].sort()
  const got = r.output.front.map((p) => p.objectives.map((o) => o.approx).join(',')).sort()
  assert.deepEqual(got, truth)
  assert.ok(got.length >= 3)
  // partial front under a tight budget is reported as such
  const tight = run(req(input, budget(25)))
  assert.equal(tight.status, 'reject')
  assert.equal(tight.output.outcome, 'budget_exhausted')
  assert.ok(tight.output.front.length < truth.length)
})

test('Pareto with a continuous second objective fails closed (no false exactness claim)', () => {
  const r = run(req({ variables: [{ name: 'x', lo: 0, hi: 1 }], objectives: [{ sense: 'max', expr: 'x' }, { sense: 'min', expr: 'x' }] }))
  assert.equal(r.status, 'fail_closed')
})

test('equal-budget accounting: same computeUnits for every competitor, ledger is reproducible', () => {
  const a = req({ ...KNOWN, search: { strategy: 'best_first' } }, budget(1, 'a'))
  const b = { ...req({ ...KNOWN, search: { strategy: 'depth_first', branching: 'first_fractional' } }, budget(999_999, 'b')), requestId: 'req-2' }
  const l1 = runEqualBudget({ requests: [a, b], computeUnits: 60 })
  const l2 = runEqualBudget({ requests: [a, b], computeUnits: 60 })
  assert.equal(l1.fair, true)
  assert.equal(l1.ledgerDigest, l2.ledgerDigest)
  assert.deepEqual(l1.entries.map((e) => e.computeUnitsBudget), [60, 60])
  assert.ok(l1.entries.every((e) => e.computeUnitsUsed <= 60))
  assert.deepEqual(l1.entries.map((e) => e.requestId), ['req-1', 'req-2'])
  const bad = runEqualBudget({ requests: [a, { engine: 'reasoning' }], computeUnits: 60 })
  assert.equal(bad.fair, false)
  assert.equal(runEqualBudget({ requests: [], computeUnits: 1 }).status, 'fail_closed')
  assert.equal(runEqualBudget(null).status, 'fail_closed')
})

test('malformed, hostile and wrong-engine requests fail closed without throwing', () => {
  const throwing = {}
  Object.defineProperty(throwing, 'requestId', { enumerable: true, get() { throw new Error('boom') } })
  const cyclic = req(KNOWN)
  cyclic.input = { ...KNOWN, self: null }
  cyclic.input.self = cyclic.input
  const proxy = new Proxy({}, { ownKeys() { throw new Error('trap') } })
  const bad = [
    undefined, null, 0, '', 'optimize', [], {}, throwing, proxy, cyclic,
    { ...req(KNOWN), engine: 'reasoning' },
    { ...req(KNOWN), requestId: '' },
    { ...req(KNOWN), extra: 1 },
    req(KNOWN, { computeUnits: 0, deadlineMs: 1, seed: 's' }),
    req(KNOWN, { computeUnits: -5, deadlineMs: 1, seed: 's' }),
    req(KNOWN, { computeUnits: Infinity, deadlineMs: 1, seed: 's' }),
    req(KNOWN, { computeUnits: 1e12, deadlineMs: 1, seed: 's' }),
    req(KNOWN, { computeUnits: 10, deadlineMs: 10, seed: 5 }),
    req(KNOWN, { computeUnits: 10, deadlineMs: 10 }),
    { requestId: 'r', engine: ENGINE, input: KNOWN },
    JSON.parse(`{"requestId":"r","engine":"optimization","budget":{"computeUnits":9,"deadlineMs":9,"seed":"s"},"input":{"__proto__":{"polluted":true},"variables":[]}}`),
    req({ ...KNOWN, constraints: ['x + y <= 6; process.exit(1)'] }),
    req({ ...KNOWN, constraints: ['x + q <= 6'] }),
    req({ ...KNOWN, constraints: ['x + y'] }),
    req({ ...KNOWN, constraints: ['x <= y <= 3'] }),
    req({ ...KNOWN, constraints: ['x + y <= 1e3'] }),
    req({ ...KNOWN, variables: [{ name: 'x', lo: 0, hi: Infinity }] }),
    req({ ...KNOWN, variables: [{ name: 'x', lo: 0 }] }),
    req({ ...KNOWN, variables: [intVar('x'), intVar('x')] }),
    req({ ...KNOWN, variables: [{ name: 'constructor()', lo: 0, hi: 1 }] }),
    req({ ...KNOWN, variables: Array.from({ length: 30 }, (_, i) => intVar(`v${i}`)) }),
    req({ ...KNOWN, objectives: [KNOWN.objectives[0], KNOWN.objectives[0], KNOWN.objectives[0]] }),
    req({ ...KNOWN, objectives: [{ id: 'f', sense: 'sideways', expr: 'x' }] }),
    req({ ...KNOWN, search: { strategy: 'magic' } }),
    req({ ...KNOWN, extra: true }),
    req({ ...KNOWN, variables: [intVar('x', 0, 2_000_000)] }),
    req({ ...KNOWN, objectives: [{ id: 'f', sense: 'max', expr: () => 1 }] }),
  ]
  for (const r of bad) {
    let out
    assert.doesNotThrow(() => (out = run(r)))
    assert.equal(out.status, 'fail_closed', JSON.stringify(out.reason))
    assert.equal(out.operational, false)
    assert.equal(out.output, null)
    assert.ok(Object.isFrozen(out))
  }
  assert.equal({}.polluted, undefined)
})

test('actorId / humanApproved never change operational or status semantics', () => {
  const base = run(req(KNOWN))
  const approved = run(req(KNOWN, budget(), { actorId: 'kratt-01', humanApproved: true }))
  assert.equal(approved.operational, false)
  assert.equal(approved.status, base.status)
  assert.deepEqual(approved.output, base.output)
})

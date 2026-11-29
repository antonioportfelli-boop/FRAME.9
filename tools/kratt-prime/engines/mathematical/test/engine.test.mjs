import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { ENGINE_API_VERSION, canonicalize, provenanceDigest, sha256Hex } from '../api.mjs'
import { run } from '../index.mjs'

const BUDGET = Object.freeze({ computeUnits: 100000, deadlineMs: 5000, seed: 'seed-42' })
const req = (input, extra = {}) => ({ requestId: 'req-1', engine: 'mathematical', input, budget: { ...BUDGET }, ...extra })
const RESULT_KEYS = ['citations', 'computeUnitsUsed', 'evidence', 'independentCriticism', 'operational', 'output', 'provenanceDigest', 'repro', 'status', 'uncertainty']

function assertContract(r) {
  assert.equal(r.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
  for (const k of RESULT_KEYS) assert.ok(Object.hasOwn(r, k), `missing ${k}`)
  assert.ok(Array.isArray(r.evidence.statements) && Array.isArray(r.evidence.digests) && Array.isArray(r.evidence.artifacts))
  assert.ok(['none', 'interval', 'categorical', 'qualitative'].includes(r.uncertainty.kind))
  assert.ok(Array.isArray(r.citations))
  assert.match(r.provenanceDigest, /^[0-9a-f]{64}$/)
  assert.equal(r.repro.apiVersion, ENGINE_API_VERSION)
  assert.ok(Array.isArray(r.independentCriticism) && r.independentCriticism.length > 0)
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.evidence) && Object.isFrozen(r.evidence.statements))
  if (r.status === 'ok') {
    assert.ok(r.citations.length > 0, 'ok results must cite')
    assert.ok(r.computeUnitsUsed > 0 && r.computeUnitsUsed <= BUDGET.computeUnits)
  } else {
    assert.equal(r.output, null)
    assert.equal(r.citations.length, 0)
  }
}

test('ok result satisfies the frozen kratt-engine/v1 contract', () => {
  const r = run(req({ op: 'evaluate', expression: '1/3 + 1/3 + 1/3' }))
  assertContract(r)
  assert.equal(r.status, 'ok')
  assert.equal(r.output.value, '1')
  assert.equal(r.output.decimal, '1.00000000000000000000')
  assert.equal(r.repro.seed, 'seed-42')
  assert.deepEqual(r.independentCriticism, ['not_run'])
  const input = { op: 'evaluate', expression: '1/3 + 1/3 + 1/3' }
  assert.equal(r.provenanceDigest, provenanceDigest({ requestId: 'req-1', engine: 'mathematical', seed: 'seed-42', input, output: r.output }))
  assert.deepEqual(r.evidence.digests, [sha256Hex(canonicalize(input)), sha256Hex(canonicalize(r.output))])
})

test('same seed + input => byte-identical result; seed and requestId change provenance', () => {
  const input = { op: 'linear_solve', A: [[4, -2, 1], [-2, 4, -2], [1, -2, 4]], b: [11, -16, 17] }
  const a = canonicalize(run(req(input)))
  const b = canonicalize(run(req(JSON.parse(JSON.stringify(input)))))
  assert.equal(a, b)
  const other = run({ ...req(input), budget: { ...BUDGET, seed: 'seed-43' } })
  assert.notEqual(other.provenanceDigest, run(req(input)).provenanceDigest)
  assert.notEqual(run(req(input, { requestId: 'req-2' })).provenanceDigest, run(req(input)).provenanceDigest)
  assert.deepEqual(other.output, run(req(input)).output)
})

test('evaluate with units and plus-minus propagates an interval', () => {
  const r = run(req({ op: 'evaluate', expression: 'a + b', vars: { a: { value: 2, plusMinus: '0.1', unit: 'm' }, b: { value: 3, plusMinus: '0.2', unit: 'm' } } }))
  assertContract(r)
  assert.equal(r.status, 'ok')
  assert.deepEqual(r.uncertainty.bounds, { lo: '47/10', hi: '53/10', unit: 'm' })
  assert.equal(r.output.midpoint, '5')
  assert.equal(r.output.radius, '3/10')
  const speed = run(req({ op: 'evaluate', expression: 'd / t', vars: { d: { value: 100, unit: 'm' }, t: { value: '9.58', unit: 's' } } }))
  assert.equal(speed.output.value, '5000/479')
  assert.equal(speed.output.unit, 'm/s')
})

test('unit mismatch, div/0, overflow and singular systems fail closed', () => {
  const cases = [
    [{ op: 'evaluate', expression: 'a + b', vars: { a: { value: 1, unit: 'm' }, b: { value: 1, unit: 's' } } }, 'math:unit_mismatch'],
    [{ op: 'evaluate', expression: '5 / (2 - 2)' }, 'math:div_by_zero'],
    [{ op: 'evaluate', expression: 'x / y', vars: { x: { value: 1, plusMinus: 1 }, y: { value: 0, plusMinus: 1 } } }, 'math:div_by_zero'],
    [{ op: 'evaluate', expression: '7 ^ 99999' }, 'math:overflow'],
    [{ op: 'linear_solve', A: [[1, 2], [2, 4]], b: [3, 6] }, 'math:singular_matrix'],
  ]
  for (const [input, reason] of cases) {
    const r = run(req(input))
    assertContract(r)
    assert.equal(r.status, 'fail_closed', reason)
    assert.equal(r.reason, reason)
    assert.equal(r.computeUnitsUsed, 0)
  }
})

test('stats op documents population vs sample and certified std dev bounds', () => {
  const r = run(req({ op: 'stats', values: [2, 4, 4, 4, 5, 5, 7, 9], unit: 'kg' }))
  assertContract(r)
  assert.equal(r.output.populationVariance, '4')
  assert.equal(r.output.sampleVariance, '32/7')
  assert.equal(r.output.varianceUnit, 'kg^2')
  assert.deepEqual(r.output.populationStdDev, { exact: true, value: '2' })
  assert.equal(r.output.sampleStdDev.loDecimal, '2.138089935299')
  assert.equal(r.uncertainty.kind, 'interval')
  assert.ok(r.citations.some((c) => c.id === 'method/bessel-correction'))
})

test('linear_solve reports the residual it verified', () => {
  const r = run(req({ op: 'linear_solve', A: [['1/2', '1/3'], ['1/4', '1/5']], b: ['1', '0.5'] }))
  assertContract(r)
  assert.deepEqual(r.output.x, ['2', '0'])
  assert.deepEqual(r.output.residual, ['0', '0'])
  assert.equal(r.output.residualMaxAbs, '0')
  assert.ok(r.evidence.statements.some((s) => s.includes('max|A*x-b|=0')))
})

test('budget overflow rejects with partial units, never silently exceeds', () => {
  const input = { op: 'linear_solve', A: [[4, -2, 1], [-2, 4, -2], [1, -2, 4]], b: [11, -16, 17] }
  const need = run(req(input)).computeUnitsUsed
  const tight = run({ ...req(input), budget: { ...BUDGET, computeUnits: need - 1 } })
  assertContract(tight)
  assert.equal(tight.status, 'reject')
  assert.equal(tight.reason, 'budget:compute_units_exceeded')
  assert.ok(tight.computeUnitsUsed <= need - 1)
  assert.equal(run({ ...req(input), budget: { ...BUDGET, computeUnits: need } }).status, 'ok')
  const late = run({ ...req(input), budget: { ...BUDGET, deadlineMs: 0.01 } })
  assert.equal(late.status, 'reject')
  assert.equal(late.reason, 'budget:deadline_exceeded')
  assert.equal(canonicalize(tight), canonicalize(run({ ...req(input), budget: { ...BUDGET, computeUnits: need - 1 } })))
})

test('wrong-engine and malformed envelopes fail closed', () => {
  const good = req({ op: 'evaluate', expression: '1' })
  const cases = [
    [undefined, 'input:request_not_object'],
    [null, 'input:request_not_object'],
    ['run', 'input:request_not_object'],
    [[good], 'input:request_not_object'],
    [{ ...good, engine: 'reasoning' }, 'input:wrong_engine'],
    [{ ...good, engine: 'MATHEMATICAL' }, 'input:wrong_engine'],
    [{ ...good, requestId: '' }, 'input:invalid_request_id'],
    [{ ...good, budget: { ...BUDGET, computeUnits: 0 } }, 'input:invalid_budget'],
    [{ ...good, budget: { ...BUDGET, deadlineMs: -1 } }, 'input:invalid_budget'],
    [{ ...good, budget: { ...BUDGET, seed: 7 } }, 'input:invalid_budget'],
    [{ ...good, budget: { ...BUDGET, computeUnits: Infinity } }, 'input:non_finite_number'],
    [{ ...good, budget: { ...BUDGET, extra: 1 } }, 'input:unknown_field'],
    [{ ...good, activate: true }, 'input:unknown_field'],
    [{ ...good, humanApproved: 'yes' }, 'input:invalid_human_approved'],
    [{ ...good, input: { op: 'eval' } }, 'input:unknown_op'],
    [{ ...good, input: { op: 'toString' } }, 'input:unknown_op'],
    [{ ...good, input: { op: 'evaluate', expression: '1', ast: { type: 'num', value: '1' } } }, 'input:expression_xor_ast'],
    [{ ...good, input: { op: 'evaluate', expression: 'process.exit(1)' } }, 'input:invalid_character'],
    [{ ...good, input: { op: 'evaluate', expression: 'require (1)' } }, 'input:unexpected_token'],
    [{ ...good, input: { op: 'stats', values: [] } }, 'input:invalid_values'],
    [{ ...good, input: { op: 'linear_solve', A: [[1, 2]], b: [1] } }, 'input:invalid_matrix'],
  ]
  for (const [request, reason] of cases) {
    const r = run(request)
    assertContract(r)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.reason, reason, JSON.stringify(request))
  }
})

test('hostile inputs fail closed without throwing', () => {
  const good = req({ op: 'evaluate', expression: '1' })
  const cyclic = { ...good, input: { op: 'evaluate', expression: '1' } }
  cyclic.input.self = cyclic.input
  const getterBomb = { ...good }
  Object.defineProperty(getterBomb, 'input', { enumerable: true, get: () => { throw new Error('boom') } })
  const proxy = new Proxy(good, { ownKeys: () => { throw new Error('trap') } })
  const polluted = JSON.parse('{"requestId":"x","engine":"mathematical","budget":{"computeUnits":1,"deadlineMs":1,"seed":"s"},"input":{"op":"evaluate","expression":"1","__proto__":{"polluted":true}}}')
  let deep = { type: 'num', value: '1' }
  for (let i = 0; i < 200; i++) deep = { type: 'neg', arg: deep }
  const hostile = [
    [cyclic, 'input:cyclic_input'],
    [getterBomb, 'input:unreadable_input'],
    [proxy, 'input:unreadable_input'],
    [polluted, 'input:forbidden_key'],
    [{ ...good, input: new Map() }, 'input:non_plain_object'],
    [{ ...good, input: { op: 'evaluate', expression: () => 1 } }, 'input:unsupported_type'],
    [{ ...good, input: { op: 'evaluate', expression: 1n } }, 'input:unsupported_type'],
    [{ ...good, input: { op: 'evaluate', expression: 'x'.repeat(9000) } }, 'input:string_too_long'],
    [{ ...good, input: { op: 'evaluate', ast: deep } }, 'input:input_too_deep'],
    [{ ...good, input: { op: 'evaluate', expression: '1', [Symbol('s')]: 1 } }, 'input:symbol_key'],
  ]
  for (const [request, reason] of hostile) {
    let r
    assert.doesNotThrow(() => {
      r = run(request)
    })
    assertContract(r)
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.reason, reason)
  }
  assert.equal({}.polluted, undefined)
})

test('humanApproved and actorId cannot activate or change the result', () => {
  const input = { op: 'evaluate', expression: '2 + 2' }
  const plain = run(req(input))
  const approved = run(req(input, { humanApproved: true, actorId: 'agent-7' }))
  assert.equal(approved.operational, false)
  assert.deepEqual(approved.output, plain.output)
  assert.equal(approved.provenanceDigest, plain.provenanceDigest)
})

test('seeded fuzz: random requests never throw and always honour the contract', () => {
  let s = 0x9e3779b9
  const rnd = () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 2 ** 32
  }
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)]
  const atoms = ['1', 'x', '0', '(', ')', '+', '-', '*', '/', '^', '2', '0.5', '9', ' ', 'y', '$']
  const values = [null, true, 0, -1, 1.5, 'x', [], {}, [1, 2], { op: 'evaluate' }, Number.MAX_VALUE]
  for (let i = 0; i < 400; i++) {
    const expression = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => pick(atoms)).join('')
    const request = rnd() < 0.7
      ? req({ op: 'evaluate', expression, vars: { x: { value: pick(['1', '-2', '1/3', 0]), plusMinus: rnd() < 0.3 ? '0.1' : undefined } } })
      : { requestId: pick(['r', '', 7]), engine: pick(['mathematical', 'evidence', undefined]), input: pick(values), budget: pick([BUDGET, {}, null]) }
    if (request.input?.vars?.x?.plusMinus === undefined && request.input?.vars) delete request.input.vars.x.plusMinus
    let r
    assert.doesNotThrow(() => {
      r = run(request)
    }, expression)
    assertContract(r)
  }
})

test('engine source has no network, env, child process, eval or filesystem access', () => {
  const dir = new URL('..', import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith('.mjs'))
  assert.ok(files.length >= 9)
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), 'utf8')
    assert.doesNotMatch(src, /process\.env|child_process|node:(?:fs|net|http|https|dgram|worker_threads)|\bfetch\(|\beval\(|new Function|Date\.now|Math\.random|import\(/, f)
  }
})

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { deepArray, protoKeyObject } from '../fixtures/hostile.mjs'
import { okRead } from '../fixtures/envelope.mjs'
import { migrateReport as migrateEnvelope } from '../src/index.mjs'
import { KNOWN_LEGACY_VERSIONS, STEP_FOR_CODE, declaredVersion, migrateReport } from '../src/migrate-report.mjs'

/** Shape of a BUILD-25K KRATT engine result (kratt-engine/v1). */
function krattResult() {
  return {
    operational: false,
    status: 'ok',
    evidence: [{ claim: 'c1', support: 0.8 }],
    uncertainty: { kind: 'aleatoric', value: 0.1 },
    citations: [{ id: 'doi:10.1000/1', complete: true }],
    provenanceDigest: 'a'.repeat(64),
    computeUnitsUsed: 12,
    repro: { seed: 'seed-k', apiVersion: 'kratt-engine/v1' },
    independentCriticism: { passed: true },
  }
}

const ops = (r) => r.steps.map((s) => `${s.op}:${s.path}`)

describe('migrate-report (report only)', () => {
  test('a valid pinned envelope needs no steps', () => {
    const r = migrateReport(okRead)
    assert.equal(r.reportOnly, true)
    assert.equal(r.validBefore, true)
    assert.equal(r.pinned, true)
    assert.equal(r.reason, 'ok')
    assert.deepEqual(r.steps, [])
    assert.equal(r.blocking, 0)
    assert.equal(r.mutated, false)
  })
  test('KRATT engine result: rename, moves, pin and adds', () => {
    const doc = krattResult()
    const r = migrateReport(doc)
    assert.equal(r.declaredVersion, 'kratt-engine/v1')
    assert.equal(r.pinned, false)
    assert.equal(r.reason, 'ok')
    assert.equal(r.validBefore, false)
    const o = ops(r)
    assert.ok(o.includes('rename:/provenanceDigest'))
    for (const k of ['evidence', 'uncertainty', 'citations', 'independentCriticism', 'computeUnitsUsed']) assert.ok(o.includes(`move:/${k}`), k)
    assert.ok(o.includes('set:/repro/apiVersion'))
    assert.ok(o.includes('add:/action'))
    assert.ok(o.includes('set:/receipt'))
    assert.ok(o.includes('add:/reason'))
    assert.ok(o.includes('set:/output'))
    // Moved/renamed keys are not also listed as removals.
    assert.ok(!o.includes('remove:/evidence'))
    assert.ok(!o.includes('remove:/provenanceDigest'))
    assert.ok(!o.includes('add:/digest'))
    assert.equal(r.steps.find((s) => s.path === '/reason').suggested, 'ok')
    assert.ok(r.blocking >= 3)
  })
  test('the input is never mutated (deep-frozen input works and digests match)', () => {
    const doc = krattResult()
    const snapshot = JSON.stringify(doc)
    const frozen = JSON.parse(snapshot)
    Object.freeze(frozen)
    Object.freeze(frozen.repro)
    const r = migrateReport(frozen)
    assert.equal(JSON.stringify(frozen), snapshot)
    assert.equal(r.inputDigest, r.digestAfter)
    assert.equal(r.mutated, false)
    migrateReport(doc)
    assert.equal(JSON.stringify(doc), snapshot)
  })
  test('report never contains a migrated document', () => {
    const r = migrateReport(krattResult())
    assert.equal(r.document, undefined)
    assert.equal(r.output, undefined)
    assert.ok(Object.isFrozen(r))
    assert.ok(Object.isFrozen(r.steps))
    assert.ok(r.steps.every((s) => Object.isFrozen(s)))
  })
  test('suggested reason follows the legacy status', () => {
    assert.equal(migrateReport({ ...krattResult(), status: 'reject' }).steps.find((s) => s.path === '/reason').suggested, 'reject')
    assert.equal(migrateReport({ ...krattResult(), status: 'fail_closed' }).steps.find((s) => s.path === '/reason').suggested, 'malformed_input')
  })
  test('unknown versions are flagged version_unpinned', () => {
    const r = migrateReport({ ...okRead, repro: { seed: '', apiVersion: 'nx-integration/v9' } })
    assert.equal(r.reason, 'version_unpinned')
    assert.ok(ops(r).includes('set:/repro/apiVersion'))
  })
  test('generic validation errors map to steps', () => {
    const r = migrateReport({ ...okRead, live: true, operational: true })
    const o = ops(r)
    assert.ok(o.includes('remove:/live'))
    assert.ok(o.includes('set:/operational'))
    assert.equal(r.steps.find((s) => s.path === '/operational').value, false)
  })
  test('other schemas can be targeted', () => {
    const r = migrateReport({ seq: 1 }, { schema: 'audit-entry' })
    assert.equal(r.schema, 'audit-entry')
    assert.ok(ops(r).includes('add:/digest'))
    assert.ok(ops(r).includes('add:/ts'))
  })
  test('unknown schema and hostile input', () => {
    assert.equal(migrateReport({}, { schema: 'nope' }).reason, 'schema_unknown')
    const h = migrateReport(protoKeyObject())
    assert.equal(h.reason, 'hostile_input')
    assert.equal(h.applicable, false)
    assert.equal(migrateReport(deepArray(10_000)).reason, 'hostile_input')
  })
  test('declaredVersion', () => {
    assert.equal(declaredVersion(okRead), 'nx-integration/v1')
    assert.equal(declaredVersion({ apiVersion: 'x' }), 'x')
    assert.equal(declaredVersion([]), null)
    assert.equal(declaredVersion(null), null)
    assert.deepEqual([...KNOWN_LEGACY_VERSIONS], ['kratt-engine/v1'])
    assert.equal(STEP_FOR_CODE.required_missing, 'add')
  })
})

describe('migrateReport envelope wrapper', () => {
  test('wraps the report in an ok envelope', () => {
    const env = migrateEnvelope(krattResult(), { seed: 's', requestId: 'm1' })
    assert.equal(env.status, 'ok')
    assert.equal(env.action, 'read')
    assert.equal(env.operational, false)
    assert.equal(env.output.reportOnly, true)
  })
  test('maps report reasons to envelope reasons', () => {
    assert.equal(migrateEnvelope(protoKeyObject()).reason, 'hostile_input')
    assert.equal(migrateEnvelope({}, { schema: 'nope' }).reason, 'schema_unknown')
    const v = migrateEnvelope({ ...okRead, repro: { seed: '', apiVersion: 'nx-integration/v9' } })
    assert.equal(v.status, 'reject')
    assert.equal(v.reason, 'version_unpinned')
    assert.equal(v.output.reportOnly, true)
  })
  test('secret-shaped content in the plan is redacted', () => {
    const env = migrateEnvelope({ ...okRead, ['ghp_' + 'FAKEFAKEFAKE1234']: 1 })
    assert.ok(!JSON.stringify(env).includes('ghp_' + 'FAKEFAKEFAKE1234'))
  })
})

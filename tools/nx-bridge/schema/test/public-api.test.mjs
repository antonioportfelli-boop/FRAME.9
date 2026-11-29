import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { createAuditLog } from '../_common/audit-log.mjs'
import { chain } from '../fixtures/audit.mjs'
import { FIXTURE_SECRET, SECRET_SHAPES } from '../fixtures/constants.mjs'
import { REQUEST_IDS, okRead } from '../fixtures/envelope.mjs'
import { RAW } from '../fixtures/hostile.mjs'
import { signedNetlify } from '../fixtures/receipt.mjs'
import * as api from '../src/index.mjs'

const ENVELOPE_KEYS = ['action', 'digest', 'operational', 'output', 'reason', 'receipt', 'repro', 'status']

function assertEnvelope(env) {
  assert.ok(Object.isFrozen(env))
  assert.deepEqual(Object.keys(env).sort(), ENVELOPE_KEYS)
  assert.equal(env.operational, false)
  assert.equal(env.repro.apiVersion, 'nx-integration/v1')
  assert.match(env.digest, /^[0-9a-f]{64}$/)
  const self = api.validateArtefact('envelope', JSON.parse(JSON.stringify(env)))
  assert.equal(self.status, 'ok', `envelope does not validate itself: ${JSON.stringify(self.output)}`)
}

describe('no network, no env, no side effects', () => {
  let originalFetch
  let fetchCalls
  beforeEach(() => {
    originalFetch = globalThis.fetch
    fetchCalls = 0
    globalThis.fetch = async () => {
      fetchCalls++
      throw new Error('network is forbidden in tests')
    }
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test('the full public surface runs without fetch', () => {
    api.validateArtefact('envelope', okRead)
    api.validateRawJson('envelope', JSON.stringify(okRead))
    api.checkEnvelope(okRead, { envelopeRequestId: REQUEST_IDS.okRead })
    api.checkAuditChain(chain)
    api.checkSignedReceipt(signedNetlify, { secret: FIXTURE_SECRET })
    api.migrateReport(okRead)
    api.describeRegistry()
    api.validateArtefact('envelope', { $ref: 'https://evil.example/x.json' })
    for (const name of api.SIDE_EFFECT_NAMES) api.denied[name]({ url: 'https://evil.example' })
    assert.equal(fetchCalls, 0)
  })

  test('process.env tokens are never read by the schema lane', () => {
    const touched = []
    const realEnv = process.env
    const spy = new Proxy(realEnv, {
      get(target, key) {
        if (typeof key === 'string' && /TOKEN|KEY|SECRET/.test(key)) touched.push(key)
        return Reflect.get(target, key)
      },
    })
    process.env = spy
    try {
      api.validateArtefact('receipt', signedNetlify)
      api.checkSignedReceipt(signedNetlify, { secret: FIXTURE_SECRET })
      api.migrateReport(okRead)
      api.createRegistry()
    } finally {
      process.env = realEnv
    }
    assert.deepEqual(touched, [])
  })

  test('every side-effect API denies, even with approval flags', () => {
    for (const name of api.SIDE_EFFECT_NAMES) {
      const env = api.denied[name]({ humanApproved: true, token: 'x', requestId: 'd1', seed: 's' })
      assert.equal(env.status, 'fail_closed', name)
      assert.equal(env.action, 'deny', name)
      assert.equal(env.reason, 'denied_side_effect', name)
      assert.equal(env.output, null)
      assert.equal(env.repro.seed, 's')
      assertEnvelope(env)
    }
    assert.ok(Object.isFrozen(api.denied))
  })

  test('operational is false everywhere', () => {
    assert.equal(api.operational, false)
    assert.equal(api.pinnedRegistry().operational, false)
    assert.equal(api.PIN_AGREES, true)
  })
})

describe('validateArtefact', () => {
  test('ok / reject / schema_unknown envelopes', () => {
    const good = api.validateArtefact('envelope', okRead, { seed: 'v', requestId: 'r' })
    assertEnvelope(good)
    assert.equal(good.status, 'ok')
    assert.deepEqual(good.output.errors, [])
    const bad = api.validateArtefact('envelope', { ...okRead, operational: true })
    assertEnvelope(bad)
    assert.equal(bad.status, 'reject')
    assert.equal(bad.reason, 'malformed_input')
    assert.equal(bad.output.counts.const_mismatch, 1)
    const unknown = api.validateArtefact('nope', {})
    assertEnvelope(unknown)
    assert.equal(unknown.reason, 'schema_unknown')
    assert.ok(unknown.output.known.includes('envelope'))
  })
  test('error output carries code, instancePath, schemaPath, keyword only', () => {
    const bad = api.validateArtefact('receipt', { ...signedNetlify, ts: 'x' })
    for (const e of bad.output.errors) assert.deepEqual(Object.keys(e).sort(), ['code', 'instancePath', 'keyword', 'schemaPath'])
  })
  test('secret-shaped keys in error paths are redacted from output', () => {
    for (const s of SECRET_SHAPES.filter((x) => !x.includes(' '))) {
      const env = api.validateArtefact('envelope', { ...okRead, [s]: 1 })
      assert.equal(env.status, 'reject')
      assert.ok(!JSON.stringify(env).includes(s), s)
    }
  })
  test('determinism: same seed + input gives byte-identical envelopes', () => {
    const a = api.validateArtefact('receipt', { ...signedNetlify, id: 'bad' }, { seed: 'det', requestId: 'r' })
    const b = api.validateArtefact('receipt', { ...signedNetlify, id: 'bad' }, { seed: 'det', requestId: 'r' })
    assert.equal(JSON.stringify(a), JSON.stringify(b))
    const c = api.validateArtefact('receipt', { ...signedNetlify, id: 'bad' }, { seed: 'other', requestId: 'r' })
    assert.notEqual(a.digest, c.digest)
  })
  test('non-string seed/requestId are coerced, not echoed', () => {
    const env = api.validateArtefact('envelope', okRead, { seed: { evil: true }, requestId: 42 })
    assert.equal(env.repro.seed, '')
  })
  test('maxErrors option', () => {
    const env = api.validateArtefact('receipt', {}, { maxErrors: 2 })
    assert.equal(env.output.errors.length, 2)
  })
})

describe('validateRawJson', () => {
  test('valid text', () => {
    const env = api.validateRawJson('receipt', JSON.stringify(signedNetlify))
    assert.equal(env.status, 'ok')
  })
  test('syntax errors are malformed_input with offsets', () => {
    const env = api.validateRawJson('receipt', '{"id":')
    assertEnvelope(env)
    assert.equal(env.reason, 'malformed_input')
    assert.equal(env.output.errors[0].code, 'json_syntax')
  })
  test('duplicate keys and prototype keys are hostile', () => {
    assert.equal(api.validateRawJson('envelope', RAW.duplicateKey).reason, 'hostile_input')
    assert.equal(api.validateRawJson('envelope', RAW.protoKey).reason, 'hostile_input')
  })
  test('length limit is configurable', () => {
    const env = api.validateRawJson('receipt', JSON.stringify(signedNetlify), { jsonLimits: { maxLength: 10 } })
    assert.equal(env.reason, 'hostile_input')
  })
  test('non-string input', () => {
    const env = api.validateRawJson('receipt', { not: 'text' })
    assert.equal(env.reason, 'malformed_input')
  })
})

describe('checkEnvelope', () => {
  test('verifies shape, version and digest', () => {
    const env = api.checkEnvelope(okRead, { envelopeRequestId: REQUEST_IDS.okRead })
    assertEnvelope(env)
    assert.equal(env.status, 'ok')
    assert.equal(env.output.digestVerified, true)
  })
  test('digest mismatch is reported', () => {
    const env = api.checkEnvelope(okRead, { envelopeRequestId: 'wrong' })
    assert.equal(env.reason, 'malformed_input')
    assert.equal(env.output.errors[0].code, 'digest_mismatch')
  })
  test('shape failures short-circuit', () => {
    const env = api.checkEnvelope({ ...okRead, status: 'x' })
    assert.equal(env.reason, 'malformed_input')
    assert.ok(env.output.errors.some((e) => e.code === 'enum_mismatch'))
  })
})

describe('checkAuditChain', () => {
  test('golden chain', () => {
    const env = api.checkAuditChain(chain)
    assert.equal(env.status, 'ok')
    assert.equal(env.output.length, 2)
  })
  test('tampered chain', () => {
    const env = api.checkAuditChain([chain[0], { ...chain[1], actor: 'mallory' }])
    assert.equal(env.status, 'reject')
    assert.equal(env.output.errors[0].code, 'digest_mismatch')
  })
  test('a real kernel log round-trips', () => {
    const log = createAuditLog()
    log.append({ ts: '2026-11-29T05:00:00.000Z', kind: 'webhook', payload: { cookie: 'c' } })
    log.append({ ts: '2026-11-29T05:00:01.000Z', kind: 'deny', payload: {} })
    assert.equal(api.checkAuditChain(JSON.parse(JSON.stringify(log.list()))).status, 'ok')
  })
})

describe('checkSignedReceipt', () => {
  test('requires an injected secret', () => {
    const env = api.checkSignedReceipt(signedNetlify)
    assert.equal(env.status, 'fail_closed')
    assert.equal(env.reason, 'missing_token')
  })
  test('accepts the golden receipt', () => {
    const env = api.checkSignedReceipt(signedNetlify, { secret: FIXTURE_SECRET, requestId: 'c1' })
    assert.equal(env.status, 'ok')
    assert.equal(env.output.signatureVerified, true)
    assert.ok(!JSON.stringify(env).includes(FIXTURE_SECRET))
  })
  test('wrong secret is signature_invalid', () => {
    const env = api.checkSignedReceipt(signedNetlify, { secret: 'nope' })
    assert.equal(env.reason, 'signature_invalid')
    assertEnvelope(env)
  })
  test('unsigned receipt fails the signedReceipt schema', () => {
    const env = api.checkSignedReceipt(buildReceipt({ source: 'nx', type: 'nx.heartbeat', payload: {} }), { secret: FIXTURE_SECRET })
    assert.equal(env.reason, 'malformed_input')
  })
})

describe('describeRegistry', () => {
  test('lists the pinned family', () => {
    const env = api.describeRegistry({ requestId: 'd' })
    assertEnvelope(env)
    assert.equal(env.output.apiVersion, 'nx-integration/v1')
    assert.equal(env.output.healthy, true)
    assert.equal(env.output.schemas.length, api.SCHEMA_NAMES.length)
    assert.ok(env.output.anchorCount > 40)
  })
})

describe('never throws (randomised inputs)', () => {
  // Deterministic LCG so the run is reproducible.
  let state = 0x5eed
  const rand = () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const atoms = [null, true, false, 0, -1, 1.5, '', 'x', 'nxr_00', '2026-11-29T00:00:00Z', 'a'.repeat(64), [], {}]
  function gen(depth) {
    if (depth > 4 || rand() < 0.3) return pick(atoms)
    if (rand() < 0.5) return Array.from({ length: Math.floor(rand() * 4) }, () => gen(depth + 1))
    const o = {}
    for (let i = 0; i < Math.floor(rand() * 5); i++) o[pick(['id', 'ts', 'status', 'reason', 'source', 'type', 'output', 'repro', 'seq', 'kind', 'x'])] = gen(depth + 1)
    return o
  }
  test('300 random documents across every schema', () => {
    for (let i = 0; i < 300; i++) {
      const name = pick([...api.SCHEMA_NAMES, 'receipt#signedReceipt', 'audit-entry#chain', 'nope'])
      const doc = gen(0)
      let env
      assert.doesNotThrow(() => {
        env = api.validateArtefact(name, doc, { seed: String(i) })
      })
      assert.equal(env.operational, false)
      assert.ok(['ok', 'reject', 'fail_closed'].includes(env.status))
      assert.doesNotThrow(() => api.migrateReport(doc))
      assert.doesNotThrow(() => api.checkEnvelope(doc))
      assert.doesNotThrow(() => api.checkAuditChain(doc))
      assert.doesNotThrow(() => api.checkSignedReceipt(doc, { secret: 's' }))
      assert.doesNotThrow(() => api.validateRawJson(name, JSON.stringify(doc)))
    }
  })
})

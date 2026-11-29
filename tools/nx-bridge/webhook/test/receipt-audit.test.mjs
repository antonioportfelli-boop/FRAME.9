import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAuditLog } from '../_common/audit-log.mjs'
import { canonicalize, hmacSha256Hex } from '../_common/integration-api.mjs'
import { verifyWebhook as kernelVerifyWebhook } from '../_common/webhook-receipt.mjs'
import { pushPayload } from '../fixtures/github.mjs'
import { makeHarness, makeMemorySink } from '../fixtures/harness.mjs'
import { deployPayload } from '../fixtures/netlify.mjs'
import { createWebhookAudit, hexDigest, kindFor, sanitizeDetail } from '../src/audit.mjs'
import { fixedClock } from '../src/clock.mjs'
import { syntheticSecret } from '../src/mock-emitter.mjs'
import {
  createReceiptFactory,
  deepFreeze,
  deriveReceiptId,
  deriveReceiptNonce,
  receiptSigningInput,
  RECEIPT_ID_RE,
  unsignedView,
  verifyReceipt,
} from '../src/receipt.mjs'

const SECRET = syntheticSecret('receipt-unit')
const TS = '2026-11-29T04:30:00.000Z'

function build(over = {}) {
  const f = createReceiptFactory({ secret: SECRET, seed: 's1' })
  return f.build({
    ts: TS,
    source: 'github',
    type: 'github.push',
    refs: { repo: 'antonioportfelli-boop/FRAME.9', ref: 'refs/heads/Forge.-9' },
    requestId: 'delivery-1',
    fields: { repo: 'antonioportfelli-boop/FRAME.9' },
    event: 'push',
    nonce: 'delivery-1',
    ...over,
  })
}

describe('receipt factory', () => {
  it('builds a contract-shaped, deeply frozen receipt', () => {
    const { ok, receipt } = build()
    assert.equal(ok, true)
    for (const k of ['id', 'ts', 'source', 'type', 'action', 'status', 'repo', 'ref', 'siteId', 'deployId', 'previewUrl', 'requestId', 'seed', 'payloadRedacted', 'signature', 'nonce']) {
      assert.ok(Object.prototype.hasOwnProperty.call(receipt, k), k)
    }
    assert.match(receipt.id, RECEIPT_ID_RE)
    assert.equal(receipt.signature.alg, 'hmac-sha256')
    assert.match(receipt.signature.hex, /^[0-9a-f]{64}$/)
    assert.ok(Object.isFrozen(receipt))
    assert.ok(Object.isFrozen(receipt.payloadRedacted))
    assert.ok(Object.isFrozen(receipt.payloadRedacted.fields))
    assert.ok(Object.isFrozen(receipt.signature))
  })

  it('signs exactly the unsigned fields { id, ts, source, type, payloadRedacted, nonce }', () => {
    const { receipt } = build()
    assert.deepEqual(Object.keys(unsignedView(receipt)).sort(), ['id', 'nonce', 'payloadRedacted', 'source', 'ts', 'type'])
    assert.equal(receipt.signature.hex, hmacSha256Hex(SECRET, canonicalize(unsignedView(receipt))))
    assert.equal(receiptSigningInput(receipt).includes('"signature"'), false)
  })

  it('is deterministic for the same seed and nonce', () => {
    assert.equal(JSON.stringify(build().receipt), JSON.stringify(build().receipt))
  })

  it('derives different ids for different seeds, sources or nonces', () => {
    const ids = new Set([deriveReceiptId('a', 'github', 'n'), deriveReceiptId('b', 'github', 'n'), deriveReceiptId('a', 'nx', 'n'), deriveReceiptId('a', 'github', 'm')])
    assert.equal(ids.size, 4)
    assert.notEqual(deriveReceiptNonce('github', 'n'), deriveReceiptNonce('nx', 'n'))
  })

  it('redacts secret-shaped keys and values inside payloadRedacted', () => {
    const { receipt } = build({ fields: { note: 'Bearer abc.def', apiKey: 'x', nested: { password: 'p' } } })
    const text = JSON.stringify(receipt)
    assert.equal(text.includes('Bearer abc'), false)
    assert.equal(receipt.payloadRedacted.fields.apiKey, '[REDACTED]')
    assert.equal(receipt.payloadRedacted.fields.nested.password, '[REDACTED]')
  })

  it('mirrors top-level fields into the signed payload', () => {
    const { receipt } = build()
    assert.equal(receipt.payloadRedacted.mirrors.repo, receipt.repo)
    assert.equal(receipt.payloadRedacted.mirrors.ref, receipt.ref)
    assert.equal(receipt.payloadRedacted.mirrors.seed, 's1')
  })

  it('refuses to build without a secret or with invalid enums', () => {
    assert.equal(createReceiptFactory({}).build({ ts: TS, source: 'github', type: 'github.push', nonce: 'n' }).code, 'missing_token')
    assert.equal(build({ source: 'gitlab' }).code, 'malformed_input')
    assert.equal(build({ type: 'github.issue' }).code, 'malformed_input')
    assert.equal(build({ action: 'merge' }).code, 'malformed_input')
    assert.equal(build({ status: 'maybe' }).code, 'malformed_input')
    assert.equal(build({ ts: 'yesterday' }).code, 'malformed_input')
    assert.equal(build({ nonce: '' }).code, 'malformed_input')
  })

  it('deepFreeze tolerates primitives and already-frozen values', () => {
    assert.equal(deepFreeze(3), 3)
    const o = Object.freeze({ a: {} })
    deepFreeze(o)
    assert.equal(Object.isFrozen(o.a), false)
  })
})

describe('verifyReceipt', () => {
  it('accepts a fresh receipt as object or JSON text', () => {
    const { receipt } = build()
    assert.equal(verifyReceipt(receipt, SECRET).ok, true)
    assert.equal(verifyReceipt(JSON.stringify(receipt), SECRET).ok, true)
  })

  it('rejects any change to a signed field', () => {
    const { receipt } = build()
    for (const mutate of [
      (r) => (r.ts = '2026-11-29T04:31:00.000Z'),
      (r) => (r.type = 'github.pull_request'),
      (r) => (r.source = 'nx'),
      (r) => (r.payloadRedacted.fields.repo = 'evil/repo'),
      (r) => (r.nonce = deriveReceiptNonce('github', 'other')),
    ]) {
      const copy = JSON.parse(JSON.stringify(receipt))
      mutate(copy)
      assert.equal(verifyReceipt(copy, SECRET).ok, false)
    }
  })

  it('rejects tampering with unsigned top-level mirrors', () => {
    const { receipt } = build()
    for (const [k, v] of [
      ['repo', 'evil/repo'],
      ['ref', 'refs/heads/main'],
      ['status', 'ok2'],
      ['action', 'deny'],
      ['seed', 'other'],
      ['requestId', 'r2'],
    ]) {
      const copy = JSON.parse(JSON.stringify(receipt))
      copy[k] = v
      const r = verifyReceipt(copy, SECRET)
      assert.equal(r.ok, false, k)
      assert.match(r.detail, new RegExp(`mirror ${k}`))
    }
  })

  it('rejects stripped or replaced signatures', () => {
    const { receipt } = build()
    const stripped = JSON.parse(JSON.stringify(receipt))
    delete stripped.signature
    assert.equal(verifyReceipt(stripped, SECRET).code, 'signature_invalid')
    const replaced = JSON.parse(JSON.stringify(receipt))
    replaced.signature.hex = hmacSha256Hex(syntheticSecret('attacker'), receiptSigningInput(replaced))
    assert.equal(verifyReceipt(replaced, SECRET).code, 'signature_invalid')
    const alg = JSON.parse(JSON.stringify(receipt))
    alg.signature.alg = 'none'
    assert.equal(verifyReceipt(alg, SECRET).code, 'signature_invalid')
  })

  it('rejects malformed input without throwing', () => {
    for (const v of [null, 1, 'not json', '[]', [], {}, { id: 'nxr_x' }]) assert.equal(verifyReceipt(v, SECRET).ok, false)
    assert.equal(verifyReceipt(build().receipt, '').code, 'missing_token')
  })

  it('is verifiable by the shared kernel verifyWebhook (wire compatibility)', () => {
    const { receipt } = build()
    const seen = new Set()
    const r = kernelVerifyWebhook(JSON.stringify(receipt), { 'x-nx-signature': receipt.signature.hex }, { secret: SECRET, now: Date.parse(TS), seenNonces: seen })
    assert.equal(r.status, 'ok')
    assert.equal(r.operational, false)
    const replay = kernelVerifyWebhook(JSON.stringify(receipt), { 'x-nx-signature': receipt.signature.hex }, { secret: SECRET, now: Date.parse(TS), seenNonces: seen })
    assert.equal(replay.reason, 'replay')
  })
})

describe('handler receipts', () => {
  it('handler receipts verify with the configured receipt secret', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const r = h.handler.handle(d.raw, d.headers)
    assert.equal(r.status, 'ok')
    assert.equal(verifyReceipt(r.receipt, h.receiptSecret).ok, true)
    assert.equal(verifyReceipt(r.receipt, h.secrets.netlify).ok, false)
  })

  it('receipts never contain the raw signature header or secrets', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    const r = h.handler.handle(d.raw, d.headers)
    const text = JSON.stringify(r)
    assert.equal(text.includes(d.headers['X-Hub-Signature-256'].slice(7)), false)
    for (const s of Object.values(h.secrets)) assert.equal(text.includes(s), false)
    assert.equal(text.includes(h.receiptSecret), false)
  })
})

describe('audit integration', () => {
  it('appends one hash-chained entry per delivery, success or failure', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    h.handler.handle(d.raw, d.headers)
    h.handler.handle(d.raw, d.headers)
    h.handler.handle('x', {})
    const entries = h.handler.auditEntries()
    assert.equal(entries.length, 3)
    assert.deepEqual(
      entries.map((e) => e.kind),
      ['webhook', 'deny', 'deny'],
    )
    assert.deepEqual(
      entries.map((e) => e.payloadRedacted.reason),
      ['ok', 'replay', 'unknown_source'],
    )
    assert.deepEqual(h.handler.verifyAuditChain(), { ok: true, breakAt: 0, length: 3 })
  })

  it('stores only hex digests, never raw body, signature or nonce', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    h.handler.handle(d.raw, d.headers)
    const e = h.auditSink.entries[0]
    const text = JSON.stringify(e)
    assert.equal(e.payloadRedacted.bodySha256, hexDigest(Buffer.from(d.raw)))
    assert.equal(e.payloadRedacted.signatureSha256, hexDigest(d.headers['X-Hub-Signature-256']))
    assert.equal(e.payloadRedacted.nonceSha256, hexDigest(d.deliveryId))
    assert.equal(text.includes(d.headers['X-Hub-Signature-256']), false)
    assert.equal(text.includes('refs/heads/Forge.-9'), false)
    for (const s of Object.values(h.secrets)) assert.equal(text.includes(s), false)
  })

  it('records digests for rejected forgeries too', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload(), secret: syntheticSecret('attacker') })
    h.handler.handle(d.raw, d.headers)
    const p = h.auditSink.entries[0].payloadRedacted
    assert.equal(p.reason, 'signature_invalid')
    assert.match(p.bodySha256, /^[0-9a-f]{64}$/)
    assert.match(p.signatureSha256, /^[0-9a-f]{64}$/)
    assert.equal(p.nonceSha256, null)
  })

  it('detects tampering with a stored entry', () => {
    const h = makeHarness()
    for (let i = 0; i < 3; i += 1) {
      const d = h.emitter.github({ payload: pushPayload() })
      h.handler.handle(d.raw, d.headers)
    }
    const forged = { ...h.auditSink.entries[1], payloadRedacted: { ...h.auditSink.entries[1].payloadRedacted, reason: 'replay' } }
    h.auditSink.entries[1] = forged
    assert.deepEqual(h.handler.verifyAuditChain(), { ok: false, breakAt: 2 })
  })

  it('a throwing audit sink never turns into a throw or an accept', () => {
    const sink = {
      list: () => [],
      append() {
        throw new Error('disk full')
      },
    }
    const h = makeHarness({ handlerOptions: { auditSink: sink } })
    const d = h.emitter.github({ payload: pushPayload() })
    const r = h.handler.handle(d.raw, d.headers)
    assert.equal(r.status, 'ok')
    assert.equal(h.handler.stats().reasons.audit_error, 1)
  })

  it('kindFor and sanitizeDetail behave as documented', () => {
    assert.equal(kindFor('ok', 'ok'), 'webhook')
    assert.equal(kindFor('fail_closed', 'internal_error'), 'error')
    assert.equal(kindFor('reject', 'rate_limited'), 'deny')
    assert.equal(sanitizeDetail('a"b<script>\n'), 'a?b<script>?')
    assert.equal(sanitizeDetail('x'.repeat(500)).length, 160)
    assert.equal(sanitizeDetail(null), null)
  })

  it('createWebhookAudit drops non-hex digests', () => {
    const sink = makeMemorySink()
    const audit = createWebhookAudit({ sink, clock: fixedClock(TS) })
    audit.record({ status: 'ok', reason: 'ok', bodySha256: 'raw body here', signatureSha256: 'sha256=abc', nonceSha256: 'nonce' })
    const p = sink.entries[0].payloadRedacted
    assert.equal(p.bodySha256, null)
    assert.equal(p.signatureSha256, null)
    assert.equal(p.nonceSha256, null)
    assert.equal(sink.entries[0].ts, TS)
  })

  it('copied kernel audit log still verifies independently', () => {
    const log = createAuditLog()
    log.append({ ts: TS, actor: 'a', kind: 'webhook', payload: { token: 'should-redact' } })
    assert.equal(log.list()[0].payloadRedacted.token, '[REDACTED]')
    assert.equal(log.verifyChain().ok, true)
  })
})

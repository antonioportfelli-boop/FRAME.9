import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pushPayload } from '../fixtures/github.mjs'
import { makeHarness, T0, testSecrets } from '../fixtures/harness.mjs'
import { deployPayload } from '../fixtures/netlify.mjs'
import { heartbeat } from '../fixtures/nx.mjs'
import { completionEvent } from '../fixtures/openai.mjs'
import { manualClock } from '../src/clock.mjs'
import { createWebhookHandler } from '../src/handler.mjs'
import { handle as convenienceHandle, operational } from '../src/index.mjs'
import { createMockEmitter, setHeader, syntheticSecret } from '../src/mock-emitter.mjs'
import { createNonceStore } from '../src/nonce-store.mjs'
import { REASON_CODES, statusFor } from '../src/reasons.mjs'

function send(h, d, opts) {
  return h.handler.handle(d.raw, d.headers, opts)
}

function allSources(h) {
  return {
    github: h.emitter.github({ payload: pushPayload() }),
    netlify: h.emitter.netlify({ payload: deployPayload() }),
    openai: h.emitter.openai({ payload: completionEvent() }),
    nx: h.emitter.nx({ payload: heartbeat() }),
  }
}

describe('envelope contract', () => {
  it('every result is a frozen envelope with operational:false and a known reason', () => {
    const h = makeHarness()
    const results = [...Object.values(allSources(h)).map((d) => send(h, d)), h.handler.handle(null, null), h.handler.handle('x', { 'x-nx-signature': 'y' })]
    for (const r of results) {
      assert.ok(Object.isFrozen(r))
      assert.equal(r.operational, false)
      assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status))
      assert.ok(['read', 'preview_meta', 'complete', 'deny'].includes(r.action))
      assert.ok(REASON_CODES.includes(r.reason), r.reason)
      assert.equal(r.status, statusFor(r.reason))
      assert.equal(r.repro.apiVersion, 'nx-integration/v1')
      assert.equal(r.repro.seed, 'harness')
      assert.match(r.digest, /^[0-9a-f]{64}$/)
    }
  })

  it('accepted deliveries from all four sources produce receipts of the expected type', () => {
    const h = makeHarness()
    const types = Object.fromEntries(Object.entries(allSources(h)).map(([k, d]) => [k, send(h, d).receipt.type]))
    assert.deepEqual(types, { github: 'github.push', netlify: 'netlify.deploy_preview', openai: 'openai.completion', nx: 'nx.heartbeat' })
  })

  it('failures carry no receipt and no output beyond retry hints', () => {
    const h = makeHarness()
    const r = h.handler.handle('{}', { 'x-nx-signature': 'sha256=00', 'content-type': 'application/json' })
    assert.equal(r.receipt, null)
    assert.equal(r.output, null)
  })

  it('package-level operational flag is false', () => {
    assert.equal(operational, false)
    assert.equal(makeHarness().handler.operational, false)
  })
})

describe('determinism', () => {
  it('same seed, clock and deliveries give byte-identical envelopes', () => {
    const run = () => {
      const h = makeHarness({ seed: 'det' })
      return Object.values(allSources(h)).map((d) => JSON.stringify(send(h, d)))
    }
    assert.deepEqual(run(), run())
  })

  it('a different seed changes receipt ids and digests but not verdicts', () => {
    const a = makeHarness({ seed: 'A' })
    const b = makeHarness({ seed: 'B' })
    const ra = send(a, a.emitter.nx({ payload: heartbeat(), nonce: 'fixednonce_0000000001' }))
    const rb = send(b, b.emitter.nx({ payload: heartbeat(), nonce: 'fixednonce_0000000001' }))
    assert.equal(ra.reason, rb.reason)
    assert.notEqual(ra.receipt.id, rb.receipt.id)
    assert.notEqual(ra.digest, rb.digest)
  })
})

describe('fail-closed on missing secrets', () => {
  for (const source of ['github', 'netlify', 'openai', 'nx']) {
    it(`${source}: no secret configured -> fail_closed missing_token`, () => {
      const secrets = testSecrets()
      delete secrets[source]
      const h = makeHarness({ handlerOptions: { secrets }, emitterSecrets: testSecrets() })
      const r = send(h, allSources(h)[source])
      assert.equal(r.status, 'fail_closed')
      assert.equal(r.reason, 'missing_token')
      assert.equal(r.receipt, null)
    })
  }

  it('too-short secrets are treated as missing', () => {
    const h = makeHarness({ handlerOptions: { secrets: { ...testSecrets(), nx: 'short' } } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'missing_token')
  })

  it('missing receipt secret fails closed even with a valid signature', () => {
    const h = makeHarness({ handlerOptions: { receiptSecret: undefined } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'missing_token')
  })

  it('a handler with no config at all fails closed', () => {
    const handler = createWebhookHandler()
    const e = createMockEmitter({ secrets: testSecrets(), clock: manualClock(Date.now()) })
    const d = e.nx({ payload: heartbeat() })
    assert.equal(handler.handle(d.raw, d.headers).reason, 'missing_token')
  })

  it('NX_WEBHOOK_SECRET from an injected env object is used for every source', () => {
    const shared = syntheticSecret('env-shared')
    const env = { NX_WEBHOOK_SECRET: shared }
    const clock = manualClock(T0)
    const handler = createWebhookHandler({ env, clock })
    const e = createMockEmitter({ secrets: { nx: shared, github: shared }, clock })
    const d = e.nx({ payload: heartbeat() })
    assert.equal(handler.handle(d.raw, d.headers).status, 'ok')
    const desc = handler.stats().secrets
    assert.equal(desc.nx.origin, 'NX_WEBHOOK_SECRET')
    assert.equal(desc.env.present, true)
    assert.equal(JSON.stringify(desc).includes(shared), false)
  })

  it('stats expose fingerprints, never secrets', () => {
    const h = makeHarness()
    const text = JSON.stringify(h.handler.stats())
    for (const s of Object.values(h.secrets)) assert.equal(text.includes(s), false)
    assert.match(h.handler.stats().secrets.github.fingerprint, /^[0-9a-f]{12}$/)
  })
})

describe('rate limiting, body cap and content type', () => {
  it('rate limits per source and reports retryAfterMs', () => {
    const h = makeHarness({ handlerOptions: { rateLimits: { nx: { capacity: 2, refillPerSecond: 1 } } } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).status, 'ok')
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).status, 'ok')
    const r = send(h, h.emitter.nx({ payload: heartbeat() }))
    assert.equal(r.reason, 'rate_limited')
    assert.equal(r.status, 'reject')
    assert.equal(r.output.retryAfterMs, 1000)
    assert.equal(send(h, h.emitter.github({ payload: pushPayload() })).status, 'ok')
    h.clock.advance(1000)
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).status, 'ok')
  })

  it('forged deliveries consume rate-limit tokens before any HMAC work', () => {
    const h = makeHarness({ handlerOptions: { rateLimits: { nx: { capacity: 1, refillPerSecond: 0 } } } })
    send(h, h.emitter.nx({ payload: heartbeat(), secret: syntheticSecret('attacker') }))
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'rate_limited')
  })

  it('enforces a global body cap', () => {
    const h = makeHarness({ handlerOptions: { maxBodyBytes: 64 } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'body_too_large')
  })

  it('enforces per-source body caps', () => {
    const h = makeHarness({ handlerOptions: { maxBodyBytes: { github: 100 } } })
    assert.equal(send(h, h.emitter.github({ payload: pushPayload() })).reason, 'body_too_large')
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).status, 'ok')
  })

  it('rejects wrong or missing content types', () => {
    const h = makeHarness()
    assert.equal(send(h, setHeader(h.emitter.nx({ payload: heartbeat() }), 'content-type', 'text/plain')).reason, 'unsupported_media_type')
    const d = h.emitter.nx({ payload: heartbeat() })
    const headers = { ...d.headers }
    delete headers['content-type']
    assert.equal(h.handler.handle(d.raw, headers).reason, 'unsupported_media_type')
  })

  it('rejects a content-length that disagrees with the body', () => {
    const h = makeHarness()
    const d = setHeader(h.emitter.nx({ payload: heartbeat() }), 'content-length', '3')
    assert.equal(send(h, d).reason, 'malformed_input')
  })

  it('accepts a matching content-length', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    assert.equal(send(h, setHeader(d, 'content-length', String(Buffer.byteLength(d.raw)))).status, 'ok')
  })

  it('rejects empty and non-UTF-8 bodies', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    assert.equal(h.handler.handle('', d.headers).reason, 'body_empty')
    assert.equal(h.handler.handle(Buffer.from([0xff, 0xfe]), d.headers).reason, 'invalid_utf8')
  })
})

describe('source routing', () => {
  it('expectedSource rejects foreign provider headers', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.nx({ payload: heartbeat() }), { expectedSource: 'github' })
    assert.equal(r.reason, 'source_mismatch')
  })

  it('expectedSource turns a fully stripped delivery into signature_invalid', () => {
    const h = makeHarness()
    const r = h.handler.handle('{}', { 'content-type': 'application/json' }, { expectedSource: 'github' })
    assert.equal(r.reason, 'signature_invalid')
    assert.equal(r.status, 'fail_closed')
  })

  it('unknown expectedSource is malformed', () => {
    const h = makeHarness()
    assert.equal(h.handler.handle('{}', {}, { expectedSource: 'gitlab' }).reason, 'malformed_input')
  })

  it('ambiguous signature families fail closed', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    assert.equal(h.handler.handle(d.raw, { ...d.headers, 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }).reason, 'ambiguous_source')
  })

  it('a delivery with no provider headers is unknown_source', () => {
    const h = makeHarness()
    assert.equal(h.handler.handle('{}', { 'content-type': 'application/json' }).reason, 'unknown_source')
  })
})

describe('nonce store integration', () => {
  it('nonce store full -> fail_closed nonce_store_full', () => {
    const h = makeHarness({ handlerOptions: { nonceStore: createNonceStore({ capacity: 1 }) } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).status, 'ok')
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'nonce_store_full')
  })

  it('nonces are only consumed after signature and window checks pass', () => {
    const h = makeHarness()
    const good = h.emitter.nx({ payload: heartbeat(), nonce: 'shared_nonce_value_01' })
    const forged = h.emitter.nx({ payload: heartbeat(), nonce: 'shared_nonce_value_01', secret: syntheticSecret('attacker') })
    assert.equal(send(h, forged).reason, 'signature_invalid')
    assert.equal(send(h, good).status, 'ok')
  })

  it('a stale delivery does not burn its nonce', () => {
    const h = makeHarness()
    const stale = h.emitter.nx({ payload: heartbeat(), nonce: 'nonce_stale_000000001', timestamp: String(Math.floor(T0 / 1000) - 3600) })
    assert.equal(send(h, stale).reason, 'timestamp_window')
    assert.equal(h.handler.stats().nonce.size, 0)
  })

  it('a verified delivery with an unsupported event still consumes its nonce', () => {
    const h = makeHarness()
    const d = h.emitter.github({ event: 'ping', payload: { zen: 'x' } })
    send(h, d)
    assert.equal(send(h, d).reason, 'replay')
  })

  it('a shared nonce store protects multiple handler instances', () => {
    const store = createNonceStore()
    const a = makeHarness({ handlerOptions: { nonceStore: store } })
    const b = makeHarness({ handlerOptions: { nonceStore: store } })
    const d = a.emitter.nx({ payload: heartbeat() })
    assert.equal(send(a, d).status, 'ok')
    assert.equal(send(b, d).reason, 'replay')
  })
})

describe('configuration', () => {
  it('custom window and skew are honoured', () => {
    const h = makeHarness({ handlerOptions: { windowMs: 10_000, futureSkewMs: 1_000 } })
    const old = h.emitter.nx({ payload: heartbeat(), timestamp: String(Math.floor(T0 / 1000) - 11) })
    assert.equal(send(h, old).reason, 'timestamp_window')
    const ahead = h.emitter.nx({ payload: heartbeat(), timestamp: String(Math.floor(T0 / 1000) + 2) })
    assert.equal(send(h, ahead).reason, 'timestamp_window')
  })

  it('invalid window config falls back to defaults', () => {
    const h = makeHarness({ handlerOptions: { windowMs: -1, futureSkewMs: 'x' } })
    const d = h.emitter.nx({ payload: heartbeat(), timestamp: String(Math.floor(T0 / 1000) - 299) })
    assert.equal(send(h, d).status, 'ok')
  })

  it('GitHub can be made to require a timestamp (relay mode) and then fails without one', () => {
    const h = makeHarness({ handlerOptions: { requireTimestamp: { github: true } } })
    assert.equal(send(h, h.emitter.github({ payload: pushPayload() })).reason, 'timestamp_missing')
  })

  it('the timestamp requirement cannot be disabled for openai or nx', () => {
    const h = makeHarness({ handlerOptions: { requireTimestamp: { nx: false, openai: false } } })
    const d = h.emitter.nx({ payload: heartbeat() })
    const headers = { ...d.headers }
    delete headers['x-nx-timestamp']
    assert.equal(h.handler.handle(d.raw, headers).reason, 'timestamp_missing')
  })

  it('a broken clock fails closed as internal_error', () => {
    const h = makeHarness({ handlerOptions: { clock: { now: () => Number.NaN } } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'internal_error')
  })

  it('stats count reasons', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    send(h, d)
    send(h, d)
    assert.deepEqual(h.handler.stats().reasons, { ok: 1, replay: 1 })
    assert.equal(h.handler.stats().auditLength, 2)
  })
})

describe('never throws', () => {
  it('survives hostile raw and header inputs', () => {
    const h = makeHarness()
    const hostileHeaders = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('trap')
        },
      },
    )
    const raws = [undefined, null, 0, NaN, {}, [], Symbol('x'), () => 1, new Map(), Buffer.alloc(0), '\u0000', '{'.repeat(10000)]
    const headersList = [undefined, null, 'str', 5, [], ['a'], hostileHeaders, { 'x-nx-signature': ['a', 'b'] }]
    for (const raw of raws) {
      for (const headers of headersList) {
        const r = h.handler.handle(raw, headers)
        assert.equal(r.operational, false)
        assert.notEqual(r.status, 'ok')
      }
    }
  })

  it('survives a nonce store that throws', () => {
    const store = {
      checkAndRecord() {
        throw new Error('store down')
      },
      stats: () => ({}),
    }
    const h = makeHarness({ handlerOptions: { nonceStore: store } })
    const r = send(h, h.emitter.nx({ payload: heartbeat() }))
    assert.equal(r.reason, 'internal_error')
    assert.equal(r.status, 'fail_closed')
  })

  it('survives a rate limiter that throws', () => {
    const rateLimiter = {
      take() {
        throw new Error('x')
      },
      stats: () => ({}),
    }
    const h = makeHarness({ handlerOptions: { rateLimiter } })
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat() })).reason, 'internal_error')
  })

  it('treats a non-object config as empty and fails closed', () => {
    const handler = createWebhookHandler('nonsense')
    const r = handler.handle('{}', { 'x-nx-signature': 'x', 'content-type': 'application/json' })
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.reason, 'missing_token')
  })
})

describe('convenience handle()', () => {
  it('fails closed without config', () => {
    assert.equal(convenienceHandle('{}', {}).reason, 'missing_token')
  })

  it('keeps one handler (and nonce store) per config object', () => {
    const clock = manualClock(T0)
    const secrets = testSecrets('conv')
    const config = { secrets, receiptSecret: syntheticSecret('conv:receipt'), clock }
    const e = createMockEmitter({ secrets, clock })
    const d = e.nx({ payload: heartbeat() })
    assert.equal(convenienceHandle(d.raw, d.headers, config).status, 'ok')
    assert.equal(convenienceHandle(d.raw, d.headers, config).reason, 'replay')
  })

  it('applies config.route as expectedSource', () => {
    const clock = manualClock(T0)
    const secrets = testSecrets('conv2')
    const e = createMockEmitter({ secrets, clock })
    const d = e.nx({ payload: heartbeat() })
    const r = convenienceHandle(d.raw, d.headers, { secrets, receiptSecret: syntheticSecret('conv2:r'), clock, route: 'github' })
    assert.equal(r.reason, 'source_mismatch')
  })
})

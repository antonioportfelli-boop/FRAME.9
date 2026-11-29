import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { makeHarness, testSecrets } from '../fixtures/harness.mjs'
import { denyRequest, heartbeat } from '../fixtures/nx.mjs'
import { completionEvent } from '../fixtures/openai.mjs'
import { replaceBody, setHeader, stripHeader, syntheticSecret, syntheticWhsec, withDuplicateKey } from '../src/mock-emitter.mjs'
import { nxSigningInput, verifyNx } from '../src/verify/nx.mjs'
import { openaiKeyBytes, parseSignatureList, verifyOpenai } from '../src/verify/openai.mjs'

function send(h, d) {
  return h.handler.handle(d.raw, d.headers)
}

describe('OpenAI (mock, Standard Webhooks): valid deliveries', () => {
  it('accepts a signed response.completed event', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.openai({ payload: completionEvent() }))
    assert.equal(r.status, 'ok')
    assert.equal(r.action, 'complete')
    assert.equal(r.receipt.type, 'openai.completion')
    assert.equal(r.output.fields.source, 'mock')
  })

  it('accepts when one of several v1 signatures matches (key rotation)', () => {
    const h = makeHarness()
    const stale = `v1,${Buffer.alloc(32, 7).toString('base64')}`
    assert.equal(send(h, h.emitter.openai({ payload: completionEvent(), extraSignatures: [stale] })).status, 'ok')
  })

  it('ignores unknown signature versions next to a valid v1', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.openai({ payload: completionEvent(), extraSignatures: ['v1a,AAAA'] })).status, 'ok')
  })

  it('accepts a plain (non-whsec) secret as UTF-8 key bytes', () => {
    const plain = syntheticSecret('plain-openai')
    const base = testSecrets()
    const h2 = makeHarness({ emitterSecrets: { ...base, openai: plain }, handlerOptions: { secrets: { ...base, openai: plain } } })
    assert.equal(send(h2, h2.emitter.openai({ payload: completionEvent() })).status, 'ok')
  })
})

describe('OpenAI: attacks', () => {
  it('missing signature fails closed', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.openai({ payload: completionEvent() }), 'webhook-signature')).reason, 'signature_invalid')
  })

  it('wrong key fails', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.openai({ payload: completionEvent(), secret: syntheticWhsec('attacker') })).reason, 'signature_invalid')
  })

  it('timestamp header replaced to refresh a stale delivery fails the MAC', () => {
    const h = makeHarness()
    const d = h.emitter.openai({ payload: completionEvent() })
    h.clock.advance(10 * 60 * 1000)
    const fresh = String(Math.floor(h.clock.now() / 1000))
    assert.equal(send(h, setHeader(d, 'webhook-timestamp', fresh)).reason, 'signature_invalid')
  })

  it('id header replaced to dodge replay detection fails the MAC', () => {
    const h = makeHarness()
    const d = h.emitter.openai({ payload: completionEvent() })
    assert.equal(send(h, d).status, 'ok')
    assert.equal(send(h, setHeader(d, 'webhook-id', 'msg_brandnew0001')).reason, 'signature_invalid')
  })

  it('body swap fails', () => {
    const h = makeHarness()
    const d = h.emitter.openai({ payload: completionEvent() })
    assert.equal(send(h, replaceBody(d, JSON.stringify(completionEvent({ type: 'response.failed' })))).reason, 'signature_invalid')
  })

  it('only non-v1 signatures fails', () => {
    const h = makeHarness()
    const d = h.emitter.openai({ payload: completionEvent() })
    assert.equal(send(h, setHeader(d, 'webhook-signature', 'v2,AAAA')).reason, 'signature_invalid')
  })

  it('missing id / timestamp are reported precisely', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.openai({ payload: completionEvent() }), 'webhook-id')).reason, 'nonce_missing')
    assert.equal(send(h, stripHeader(h.emitter.openai({ payload: completionEvent() }), 'webhook-timestamp')).reason, 'timestamp_missing')
    assert.equal(send(h, setHeader(h.emitter.openai({ payload: completionEvent() }), 'webhook-timestamp', '17e8')).reason, 'timestamp_missing')
  })

  it('replay fails closed; stale and future timestamps are rejected', () => {
    const h = makeHarness()
    const d = h.emitter.openai({ payload: completionEvent() })
    send(h, d)
    assert.equal(send(h, d).reason, 'replay')
    const old = h.emitter.openai({ payload: completionEvent(), timestampSec: Math.floor(h.clock.now() / 1000) - 301 })
    assert.equal(send(h, old).reason, 'timestamp_window')
    const future = h.emitter.openai({ payload: completionEvent(), timestampSec: Math.floor(h.clock.now() / 1000) + 301 })
    assert.equal(send(h, future).reason, 'timestamp_window')
  })

  it('duplicate "type" key in a signed body is rejected', () => {
    const h = makeHarness()
    const raw = withDuplicateKey(JSON.stringify(completionEvent()), 'type', 'response.failed')
    assert.equal(send(h, h.emitter.openai({ rawBody: raw })).reason, 'duplicate_key')
  })

  it('a malformed whsec secret fails closed as missing_token', () => {
    const h = makeHarness({ handlerOptions: { secrets: { ...testSecrets(), openai: 'whsec_!!!!notbase64!!!!' } } })
    assert.equal(send(h, h.emitter.openai({ payload: completionEvent() })).reason, 'missing_token')
  })
})

describe('OpenAI helpers (unit)', () => {
  it('openaiKeyBytes decodes whsec_ and rejects short keys', () => {
    assert.equal(openaiKeyBytes(syntheticWhsec('k')).length, 32)
    assert.equal(openaiKeyBytes('whsec_YWJj'), null)
    assert.equal(openaiKeyBytes(''), null)
    assert.equal(openaiKeyBytes(null), null)
  })

  it('parseSignatureList handles multiple entries and limits', () => {
    const one = Buffer.alloc(32, 1).toString('base64')
    assert.equal(parseSignatureList(`v1,${one} v1,${one}`).v1.length, 2)
    assert.equal(parseSignatureList('').ok, false)
    assert.equal(parseSignatureList('v1').ok, false)
    assert.equal(parseSignatureList('v1,@@@').ok, false)
    assert.equal(parseSignatureList(Array.from({ length: 9 }, () => `v1,${one}`).join(' ')).ok, false)
  })

  it('verifyOpenai signs id.timestamp.body exactly', () => {
    const key = openaiKeyBytes(syntheticWhsec('unit'))
    const bytes = Buffer.from('{"a":1}')
    const sig = createHmac('sha256', key).update('msg_1.1764390600.').update(bytes).digest('base64')
    const headers = { signature: `v1,${sig}`, id: 'msg_1', timestamp: '1764390600' }
    const r = verifyOpenai({ bytes, headers, secret: syntheticWhsec('unit') })
    assert.equal(r.ok, true)
    assert.equal(r.timestampMs, 1764390600000)
    assert.equal(r.nonce, 'msg_1')
  })
})

describe('nx: valid deliveries', () => {
  it('accepts a heartbeat', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.nx({ payload: heartbeat() }))
    assert.equal(r.status, 'ok')
    assert.equal(r.receipt.type, 'nx.heartbeat')
  })

  it('accepts an ISO-8601 timestamp header', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat(), timestamp: '2026-11-29T06:30:00+02:00' })).status, 'ok')
  })

  it('uses x-nx-request-id when present and well-formed', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.nx({ payload: heartbeat(), requestId: 'req-42' }))
    assert.equal(r.receipt.requestId, 'req-42')
  })

  it('deny events are receipted as nx.deny and answered denied_side_effect', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.nx({ event: 'deny', payload: denyRequest() }))
    assert.equal(r.status, 'reject')
    assert.equal(r.reason, 'denied_side_effect')
    assert.equal(r.action, 'deny')
    assert.equal(r.receipt.type, 'nx.deny')
    assert.equal(r.output.operational, false)
  })
})

describe('nx: header binding attacks', () => {
  it('event header swap (heartbeat -> deny) breaks the MAC', () => {
    const h = makeHarness()
    assert.equal(send(h, setHeader(h.emitter.nx({ payload: heartbeat() }), 'x-nx-event', 'deny')).reason, 'signature_invalid')
  })

  it('nonce header swap breaks the MAC', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    send(h, d)
    assert.equal(send(h, setHeader(d, 'x-nx-nonce', 'nxnonce_ffffffffffffffffffffffff')).reason, 'signature_invalid')
  })

  it('timestamp header refresh breaks the MAC', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    h.clock.advance(3_600_000)
    assert.equal(send(h, setHeader(d, 'x-nx-timestamp', String(Math.floor(h.clock.now() / 1000)))).reason, 'signature_invalid')
  })

  it('missing pieces are reported precisely', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.nx({ payload: heartbeat() }), 'x-nx-signature')).reason, 'signature_invalid')
    assert.equal(send(h, stripHeader(h.emitter.nx({ payload: heartbeat() }), 'x-nx-timestamp')).reason, 'timestamp_missing')
    assert.equal(send(h, stripHeader(h.emitter.nx({ payload: heartbeat() }), 'x-nx-nonce')).reason, 'nonce_missing')
    assert.equal(send(h, stripHeader(h.emitter.nx({ payload: heartbeat() }), 'x-nx-event')).reason, 'malformed_input')
  })

  it('short or oddly-charactered nonces are refused', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat(), nonce: 'short' })).reason, 'nonce_missing')
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat(), nonce: 'has spaces in it ok?' })).reason, 'nonce_missing')
  })

  it('signed but unparseable timestamp is refused', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat(), timestamp: 'tomorrow-ish' })).reason, 'timestamp_missing')
  })

  it('signed but unknown event is unsupported', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.nx({ payload: heartbeat(), event: 'deploy' })).reason, 'unsupported_event')
  })

  it('replay and clock skew', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    assert.equal(send(h, d).status, 'ok')
    assert.equal(send(h, d).reason, 'replay')
    const ahead = h.emitter.nx({ payload: heartbeat(), timestamp: String(Math.floor(h.clock.now() / 1000) + 400) })
    assert.equal(send(h, ahead).reason, 'timestamp_window')
    const behind = h.emitter.nx({ payload: heartbeat(), timestamp: String(Math.floor(h.clock.now() / 1000) - 400) })
    assert.equal(send(h, behind).reason, 'timestamp_window')
  })

  it('replay after the window closes is still refused by the window', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    send(h, d)
    h.clock.advance(10 * 60 * 1000 + 1)
    assert.equal(send(h, d).reason, 'timestamp_window')
  })
})

describe('verifyNx (unit)', () => {
  const secret = syntheticSecret('unit:nx')
  const bytes = Buffer.from('{"agentId":"a","seq":0,"status":"up"}')
  const ts = '1764390600'
  const nonce = 'nonce_0123456789abcdef'
  const sig = createHmac('sha256', secret).update(nxSigningInput(ts, nonce, 'heartbeat')).update(bytes).digest('hex')

  it('signing input layout is stable', () => {
    assert.equal(nxSigningInput('1', 'n', 'e'), 'nx-v1\n1\nn\ne\n')
  })

  it('verifies a hand-built signature', () => {
    const r = verifyNx({ bytes, headers: { signature: `sha256=${sig}`, timestamp: ts, nonce, event: 'heartbeat', requestId: null }, secret })
    assert.equal(r.ok, true)
    assert.equal(r.requestId, nonce)
  })

  it('ignores a malformed request id and falls back to the nonce', () => {
    const r = verifyNx({ bytes, headers: { signature: `sha256=${sig}`, timestamp: ts, nonce, event: 'heartbeat', requestId: 'bad id with spaces' }, secret })
    assert.equal(r.requestId, nonce)
  })
})

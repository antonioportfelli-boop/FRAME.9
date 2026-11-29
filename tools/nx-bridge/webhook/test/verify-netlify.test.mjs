import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { makeHarness } from '../fixtures/harness.mjs'
import { deployPayload, SITES } from '../fixtures/netlify.mjs'
import { base64urlEncode } from '../src/encoding.mjs'
import { replaceBody, setHeader, stripHeader, syntheticSecret, withDuplicateKey } from '../src/mock-emitter.mjs'
import { verifyNetlify } from '../src/verify/netlify.mjs'

function send(h, d) {
  return h.handler.handle(d.raw, d.headers)
}

function forge({ header, claims, secret }) {
  const h64 = base64urlEncode(typeof header === 'string' ? header : JSON.stringify(header))
  const p64 = base64urlEncode(typeof claims === 'string' ? claims : JSON.stringify(claims))
  const sig = createHmac('sha256', secret).update(`${h64}.${p64}`).digest('base64url')
  return `${h64}.${p64}.${sig}`
}

describe('Netlify: valid deliveries', () => {
  it('accepts a deploy-preview notification', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.netlify({ payload: deployPayload() }))
    assert.equal(r.status, 'ok')
    assert.equal(r.action, 'preview_meta')
    assert.equal(r.receipt.type, 'netlify.deploy_preview')
    assert.equal(r.receipt.siteId, SITES.krattFabric.siteId)
    assert.equal(r.receipt.deployId, SITES.krattFabric.deployId)
    assert.equal(r.receipt.previewUrl, 'https://deploy-preview-52--kratt-fabric.netlify.app/')
  })

  it('accepts production deploys as netlify.deploy', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.netlify({ payload: deployPayload({ site: SITES.apex, context: 'production' }) }))
    assert.equal(r.receipt.type, 'netlify.deploy')
  })

  it('falls back to payload updated_at when the token has no iat', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.netlify({ payload: deployPayload(), includeIat: false }))
    assert.equal(r.status, 'ok')
  })

  it('rejects when neither iat nor updated_at is available', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.netlify({ payload: deployPayload({ updatedAt: null }), includeIat: false }))
    assert.equal(r.reason, 'timestamp_missing')
  })

  it('accepts an optional exp in the future', () => {
    const h = makeHarness()
    const exp = Math.floor(h.clock.now() / 1000) + 60
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), exp })).status, 'ok')
  })
})

describe('Netlify: JWS attacks', () => {
  it('missing X-Webhook-Signature fails closed', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.netlify({ payload: deployPayload() }), 'x-webhook-signature')).reason, 'signature_invalid')
  })

  it('alg none is a downgrade', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.netlify({ payload: deployPayload(), alg: 'none' }))
    assert.equal(r.reason, 'signature_downgrade')
  })

  it('alg NONE (case variant) is a downgrade', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const token = forge({ header: { alg: 'NONE' }, claims: { iss: 'netlify', sha256: 'x' }, secret: h.secrets.netlify })
    assert.equal(send(h, setHeader(d, 'x-webhook-signature', token)).reason, 'signature_downgrade')
  })

  for (const alg of ['HS512', 'RS256', 'ES256', 'hs256']) {
    it(`alg ${alg} is refused`, () => {
      const h = makeHarness()
      assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), alg })).reason, 'signature_invalid')
    })
  }

  it('token signed with another key fails', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), secret: syntheticSecret('attacker') })).reason, 'signature_invalid')
  })

  it('valid token with a swapped body fails on the sha256 claim', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const other = JSON.stringify(deployPayload({ state: 'error' }))
    assert.equal(send(h, replaceBody(d, other)).reason, 'signature_invalid')
  })

  it('wrong issuer fails', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), iss: 'not-netlify' })).reason, 'signature_invalid')
  })

  it('bad sha256 claim format fails', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), bodyHash: 'ABC' })).reason, 'signature_invalid')
  })

  it('expired token fails the window', () => {
    const h = makeHarness()
    const exp = Math.floor(h.clock.now() / 1000) - 1
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), exp })).reason, 'timestamp_window')
  })

  it('crit header is refused', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const sha = JSON.parse(Buffer.from(d.token.split('.')[1], 'base64url')).sha256
    const token = forge({ header: { alg: 'HS256', crit: ['b64'] }, claims: { iss: 'netlify', sha256: sha }, secret: h.secrets.netlify })
    assert.equal(send(h, setHeader(d, 'x-webhook-signature', token)).reason, 'signature_invalid')
  })

  it('duplicate keys in claims are refused even when correctly signed', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const sha = JSON.parse(Buffer.from(d.token.split('.')[1], 'base64url')).sha256
    const token = forge({ header: { alg: 'HS256' }, claims: `{"iss":"evil","iss":"netlify","sha256":"${sha}"}`, secret: h.secrets.netlify })
    assert.equal(send(h, setHeader(d, 'x-webhook-signature', token)).reason, 'duplicate_key')
  })

  it('duplicate alg in the JWS header is refused', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    const token = forge({ header: '{"alg":"none","alg":"HS256"}', claims: { iss: 'netlify' }, secret: h.secrets.netlify })
    assert.equal(send(h, setHeader(d, 'x-webhook-signature', token)).reason, 'duplicate_key')
  })

  const shapes = ['a.b', 'a.b.c.d', '..', 'x', 'eyJhbGciOiJIUzI1NiJ9..sig', 'eyJhbGciOiJIUzI1NiJ9.e30.!!!', 'eyJhbGciOiJIUzI1NiJ9=.e30.c2ln']
  for (const t of shapes) {
    it(`malformed compact JWS ${JSON.stringify(t)} fails`, () => {
      const h = makeHarness()
      assert.equal(send(h, setHeader(h.emitter.netlify({ payload: deployPayload() }), 'x-webhook-signature', t)).reason, 'signature_invalid')
    })
  }

  it('truncated signature segment fails', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    assert.equal(send(h, setHeader(d, 'x-webhook-signature', d.token.slice(0, -4))).reason, 'signature_invalid')
  })
})

describe('Netlify: replay, skew and events', () => {
  it('replaying the same token fails closed', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    assert.equal(send(h, d).status, 'ok')
    assert.equal(send(h, d).reason, 'replay')
  })

  it('stale iat is outside the window', () => {
    const h = makeHarness()
    const d = h.emitter.netlify({ payload: deployPayload() })
    h.clock.advance(5 * 60 * 1000 + 1000)
    assert.equal(send(h, d).reason, 'timestamp_window')
  })

  it('future iat beyond skew is rejected', () => {
    const h = makeHarness()
    const iat = Math.floor(h.clock.now() / 1000) + 600
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), iat })).reason, 'timestamp_window')
  })

  it('unknown x-netlify-event values are rejected', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.netlify({ payload: deployPayload(), event: 'site_deleted' })).reason, 'unsupported_event')
  })

  it('validly signed body with duplicate state keys is rejected', () => {
    const h = makeHarness()
    const raw = withDuplicateKey(JSON.stringify(deployPayload()), 'state', 'error')
    assert.equal(send(h, h.emitter.netlify({ rawBody: raw })).reason, 'duplicate_key')
  })
})

describe('verifyNetlify (unit)', () => {
  const secret = syntheticSecret('unit:netlify')
  const bytes = Buffer.from('{"x":1}')
  const sha = createHash('sha256').update(bytes).digest('hex')

  it('returns iat as timestampMs and a jws-derived nonce', () => {
    const token = forge({ header: { alg: 'HS256', typ: 'JWT' }, claims: { iss: 'netlify', sha256: sha, iat: 1764390600 }, secret })
    const r = verifyNetlify({ bytes, headers: { signature: token, event: null }, secret, nowMs: 1764390600000 })
    assert.equal(r.ok, true)
    assert.equal(r.timestampMs, 1764390600000)
    assert.match(r.nonce, /^jws:[0-9a-f]{64}$/)
  })

  it('rejects a non-integer iat', () => {
    const token = forge({ header: { alg: 'HS256' }, claims: { iss: 'netlify', sha256: sha, iat: 1.5 }, secret })
    assert.equal(verifyNetlify({ bytes, headers: { signature: token, event: null }, secret, nowMs: 0 }).code, 'signature_invalid')
  })

  it('rejects a bad typ', () => {
    const token = forge({ header: { alg: 'HS256', typ: 'JOSE+JSON' }, claims: { iss: 'netlify', sha256: sha }, secret })
    assert.equal(verifyNetlify({ bytes, headers: { signature: token, event: null }, secret, nowMs: 0 }).code, 'signature_invalid')
  })
})

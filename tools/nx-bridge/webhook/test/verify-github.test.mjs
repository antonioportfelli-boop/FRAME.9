import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { pullRequestPayload, pushPayload, workflowRunPayload } from '../fixtures/github.mjs'
import { makeHarness } from '../fixtures/harness.mjs'
import { duplicateHeader, flipBodyByte, replaceBody, setHeader, stripHeader, syntheticSecret, withDuplicateKey } from '../src/mock-emitter.mjs'
import { verifyGithub } from '../src/verify/github.mjs'

function send(h, d, opts) {
  return h.handler.handle(d.raw, d.headers, opts)
}

describe('GitHub: valid deliveries', () => {
  it('accepts a signed push and returns a github.push receipt', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.github({ payload: pushPayload() }))
    assert.equal(r.status, 'ok')
    assert.equal(r.reason, 'ok')
    assert.equal(r.operational, false)
    assert.equal(r.receipt.type, 'github.push')
    assert.equal(r.receipt.repo, 'antonioportfelli-boop/FRAME.9')
    assert.equal(r.receipt.ref, 'refs/heads/Forge.-9')
  })

  it('accepts pull_request and workflow_run', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.github({ event: 'pull_request', payload: pullRequestPayload() })).receipt.type, 'github.pull_request')
    assert.equal(send(h, h.emitter.github({ event: 'workflow_run', payload: workflowRunPayload() })).receipt.type, 'github.workflow_run')
  })

  it('accepts form-encoded deliveries signed over the encoded body', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload(), contentType: 'form' })
    assert.ok(d.raw.startsWith('payload='))
    assert.equal(send(h, d).status, 'ok')
  })

  it('accepts Buffer bodies and rawHeaders arrays', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    const raw = Object.entries(d.headers).flat()
    assert.equal(h.handler.handle(Buffer.from(d.raw), raw).status, 'ok')
  })

  it('accepts a delivery whose sha1 header is also present alongside sha256', () => {
    const h = makeHarness()
    const d = setHeader(h.emitter.github({ payload: pushPayload() }), 'X-Hub-Signature', 'sha1=0000000000000000000000000000000000000000')
    assert.equal(send(h, d).status, 'ok')
  })

  it('does not rely on any GitHub timestamp and records no window failure', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    h.clock.advance(6 * 60 * 60 * 1000)
    assert.equal(send(h, d).status, 'ok')
  })
})

describe('GitHub: signature attacks', () => {
  it('strip: missing X-Hub-Signature-256 fails closed', () => {
    const h = makeHarness()
    const r = send(h, stripHeader(h.emitter.github({ payload: pushPayload() }), 'x-hub-signature-256'))
    assert.equal(r.status, 'fail_closed')
    assert.equal(r.reason, 'signature_invalid')
    assert.equal(r.receipt, null)
  })

  it('downgrade: sha1-only is refused', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    const sha1 = `sha1=${createHmac('sha1', h.secrets.github).update(d.raw).digest('hex')}`
    const r = send(h, setHeader(stripHeader(d, 'x-hub-signature-256'), 'X-Hub-Signature', sha1))
    assert.equal(r.reason, 'signature_downgrade')
    assert.equal(r.status, 'fail_closed')
  })

  it('replace: signature from an attacker key fails', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload(), secret: syntheticSecret('attacker') })
    assert.equal(send(h, d).reason, 'signature_invalid')
  })

  it('replace: valid signature of a different body fails', () => {
    const h = makeHarness()
    const a = h.emitter.github({ payload: pushPayload() })
    const b = h.emitter.github({ payload: pushPayload({ ref: 'refs/heads/main' }) })
    assert.equal(send(h, replaceBody(a, b.raw)).reason, 'signature_invalid')
  })

  it('body tamper: a single flipped bit fails', () => {
    const h = makeHarness()
    assert.equal(send(h, flipBodyByte(h.emitter.github({ payload: pushPayload() }))).reason, 'signature_invalid')
  })

  it('whitespace re-serialisation of the body fails (bytes are signed, not JSON)', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    assert.equal(send(h, replaceBody(d, JSON.stringify(JSON.parse(d.raw), null, 2))).reason, 'signature_invalid')
  })

  const malformed = ['sha256=', 'sha256=XYZ', 'SHA256=' + 'a'.repeat(64), 'sha256=' + 'A'.repeat(64), 'sha256=' + 'a'.repeat(63), 'sha256=' + 'a'.repeat(65), 'sha512=' + 'a'.repeat(64), 'a'.repeat(64)]
  for (const sig of malformed) {
    it(`malformed header ${JSON.stringify(sig.slice(0, 20))} fails`, () => {
      const h = makeHarness()
      assert.equal(send(h, setHeader(h.emitter.github({ payload: pushPayload() }), 'X-Hub-Signature-256', sig)).reason, 'signature_invalid')
    })
  }

  it('upper-cased hex of the correct digest is rejected (exact format only)', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    const upper = d.headers['X-Hub-Signature-256'].replace(/[a-f]/g, (c) => c.toUpperCase()).replace('SHA256', 'sha256')
    assert.equal(send(h, setHeader(d, 'X-Hub-Signature-256', upper)).reason, 'signature_invalid')
  })

  it('duplicate signature header (case variant) fails closed before verification', () => {
    const h = makeHarness()
    const d = duplicateHeader(h.emitter.github({ payload: pushPayload() }), 'X-Hub-Signature-256', 'sha256=' + '0'.repeat(64))
    assert.equal(send(h, d).reason, 'header_duplicate')
  })

  it('duplicate event header fails closed', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    assert.equal(h.handler.handle(d.raw, { ...d.headers, 'x-github-event': 'workflow_run' }).reason, 'header_duplicate')
  })
})

describe('GitHub: metadata and replay', () => {
  it('replay of the same delivery id fails closed', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    assert.equal(send(h, d).status, 'ok')
    const r = send(h, d)
    assert.equal(r.reason, 'replay')
    assert.equal(r.status, 'fail_closed')
  })

  it('replay is still caught 23 hours later (24h delivery-id retention)', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    send(h, d)
    h.clock.advance(23 * 60 * 60 * 1000)
    assert.equal(send(h, d).reason, 'replay')
  })

  it('retention window is configurable', () => {
    const h = makeHarness({ handlerOptions: { githubNonceTtlMs: 1000 } })
    const d = h.emitter.github({ payload: pushPayload() })
    send(h, d)
    h.clock.advance(1000)
    assert.equal(send(h, d).status, 'ok')
  })

  it('missing delivery id fails closed as nonce_missing', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.github({ payload: pushPayload() }), 'x-github-delivery')).reason, 'nonce_missing')
  })

  it('malformed delivery id fails closed', () => {
    const h = makeHarness()
    assert.equal(send(h, setHeader(h.emitter.github({ payload: pushPayload() }), 'X-GitHub-Delivery', 'short')).reason, 'nonce_missing')
  })

  it('event header cannot be swapped without detection by the normaliser', () => {
    const h = makeHarness()
    const d = setHeader(h.emitter.github({ payload: pushPayload() }), 'X-GitHub-Event', 'pull_request')
    assert.equal(send(h, d).reason, 'schema_invalid')
  })

  it('missing event header is malformed', () => {
    const h = makeHarness()
    assert.equal(send(h, stripHeader(h.emitter.github({ payload: pushPayload() }), 'x-github-event')).reason, 'malformed_input')
  })

  it('unsupported events (ping, issues) are rejected after verification', () => {
    const h = makeHarness()
    const r = send(h, h.emitter.github({ event: 'ping', payload: { zen: 'Keep it logically awesome.', hook_id: 1 } }))
    assert.equal(r.reason, 'unsupported_event')
    assert.equal(r.status, 'reject')
    assert.equal(send(h, h.emitter.github({ event: 'issues', payload: { action: 'opened' } })).reason, 'unsupported_event')
  })
})

describe('GitHub: JSON confusion', () => {
  it('validly-signed body with duplicate "ref" keys is rejected', () => {
    const h = makeHarness()
    const raw = withDuplicateKey(JSON.stringify(pushPayload()), 'ref', 'refs/heads/main')
    const r = send(h, h.emitter.github({ rawBody: raw }))
    assert.equal(r.reason, 'duplicate_key')
    assert.equal(r.status, 'fail_closed')
  })

  it('validly-signed form body with a duplicated payload field is rejected', () => {
    const h = makeHarness()
    const json = encodeURIComponent(JSON.stringify(pushPayload()))
    const r = send(h, h.emitter.github({ rawBody: `payload=${json}&payload=${json}`, contentType: 'form' }))
    assert.equal(r.reason, 'duplicate_key')
  })

  it('validly-signed __proto__ payload is rejected', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.github({ rawBody: '{"__proto__":{"admin":true}}' })).reason, 'prototype_key')
  })

  it('validly-signed non-JSON body is rejected', () => {
    const h = makeHarness()
    assert.equal(send(h, h.emitter.github({ rawBody: 'not json' })).reason, 'json_invalid')
  })
})

describe('verifyGithub (unit)', () => {
  const secret = syntheticSecret('unit:github')
  const bytes = Buffer.from('{"a":1}')
  const sig = `sha256=${createHmac('sha256', secret).update(bytes).digest('hex')}`
  const base = { signature: sig, legacySignature: null, delivery: '72d3162e-cc78-11e3-81ab-4c9367dc0958', event: 'push' }

  it('returns nonce, event and no timestamp', () => {
    const r = verifyGithub({ bytes, headers: base, secret })
    assert.equal(r.ok, true)
    assert.equal(r.nonce, base.delivery)
    assert.equal(r.event, 'push')
    assert.equal(r.timestampMs, null)
  })

  it('rejects upper-case event names', () => {
    assert.equal(verifyGithub({ bytes, headers: { ...base, event: 'Push' }, secret }).code, 'malformed_input')
  })

  it('checks the signature before metadata', () => {
    assert.equal(verifyGithub({ bytes, headers: { ...base, signature: 'sha256=' + '0'.repeat(64), delivery: null }, secret }).code, 'signature_invalid')
  })
})

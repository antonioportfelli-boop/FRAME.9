/**
 * Property-style adversarial tests. A small deterministic PRNG drives
 * mutations of valid deliveries; the invariant is always the same: a mutated
 * delivery is never accepted, never throws, and never yields a receipt.
 * These are verifier robustness tests against our own mock, not exploits.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pullRequestPayload, pushPayload, workflowRunPayload } from '../fixtures/github.mjs'
import { makeHarness } from '../fixtures/harness.mjs'
import { deployPayload } from '../fixtures/netlify.mjs'
import { denyRequest, heartbeat } from '../fixtures/nx.mjs'
import { completionEvent } from '../fixtures/openai.mjs'
import { parseStrictJson } from '../src/strict-json.mjs'

function prng(seed) {
  let s = seed >>> 0
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

function deliveries(h) {
  return [
    h.emitter.github({ payload: pushPayload() }),
    h.emitter.github({ event: 'pull_request', payload: pullRequestPayload() }),
    h.emitter.github({ event: 'workflow_run', payload: workflowRunPayload(), contentType: 'form' }),
    h.emitter.netlify({ payload: deployPayload() }),
    h.emitter.openai({ payload: completionEvent() }),
    h.emitter.nx({ payload: heartbeat() }),
  ]
}

function mutateBody(raw, rnd) {
  const buf = Buffer.from(raw, 'utf8')
  const kind = Math.floor(rnd() * 5)
  const i = Math.floor(rnd() * buf.length)
  switch (kind) {
    case 0:
      buf[i] ^= 1 << Math.floor(rnd() * 7)
      return buf
    case 1:
      return Buffer.concat([buf.subarray(0, i), buf.subarray(i + 1)])
    case 2:
      return Buffer.concat([buf.subarray(0, i), Buffer.from(' '), buf.subarray(i)])
    case 3:
      return buf.subarray(0, Math.max(1, i))
    default:
      return Buffer.concat([buf, Buffer.from('\n')])
  }
}

function mutateHeaderValue(value, rnd) {
  const chars = Array.from(value)
  const i = Math.floor(rnd() * chars.length)
  const alphabet = 'abcdef0123456789ABCDEF=,._-'
  const c = alphabet[Math.floor(rnd() * alphabet.length)]
  if (chars[i] === c) chars[i] = c === 'a' ? 'b' : 'a'
  else chars[i] = c
  return chars.join('')
}

const SIGNED_HEADERS = ['x-hub-signature-256', 'x-webhook-signature', 'webhook-signature', 'webhook-id', 'webhook-timestamp', 'x-nx-signature', 'x-nx-nonce', 'x-nx-timestamp', 'x-nx-event']

describe('adversarial: random body mutations are never accepted', () => {
  it('500 mutated bodies across all sources', () => {
    const rnd = prng(0xc0ffee)
    for (let round = 0; round < 84; round += 1) {
      const h = makeHarness({ seed: `adv-body-${round}` })
      for (const d of deliveries(h)) {
        const raw = mutateBody(d.raw, rnd)
        if (Buffer.from(d.raw).equals(Buffer.from(raw))) continue
        const r = h.handler.handle(raw, d.headers)
        assert.notEqual(r.status, 'ok', `round ${round}`)
        assert.equal(r.receipt, null)
        assert.equal(r.operational, false)
      }
    }
  })
})

describe('adversarial: random signed-header mutations are never accepted', () => {
  it('300 single-character header mutations', () => {
    const rnd = prng(0xbadc0de)
    let mutated = 0
    for (let round = 0; round < 60; round += 1) {
      const h = makeHarness({ seed: `adv-hdr-${round}` })
      for (const d of deliveries(h)) {
        const names = Object.keys(d.headers).filter((k) => SIGNED_HEADERS.includes(k.toLowerCase()))
        const name = names[Math.floor(rnd() * names.length)]
        const value = mutateHeaderValue(d.headers[name], rnd)
        const r = h.handler.handle(d.raw, { ...d.headers, [name]: value })
        mutated += 1
        assert.notEqual(r.status, 'ok', `${name}: ${value}`)
        assert.equal(r.receipt, null)
      }
    }
    assert.ok(mutated >= 300)
  })
})

describe('adversarial: cross-delivery splicing', () => {
  it('headers of one delivery never authenticate the body of another', () => {
    const h = makeHarness({ seed: 'splice' })
    const a = deliveries(h)
    const b = deliveries(h)
    for (let i = 0; i < a.length; i += 1) {
      for (let j = 0; j < b.length; j += 1) {
        const r = h.handler.handle(b[j].raw, a[i].headers)
        if (a[i].raw === b[j].raw) continue
        assert.notEqual(r.status, 'ok', `${i}<-${j}`)
      }
    }
  })

  it('secrets are not interchangeable between sources', () => {
    const h = makeHarness({ seed: 'cross-secret' })
    const wrong = makeHarness({ seed: 'cross-secret', emitterSecrets: { github: h.secrets.nx, netlify: h.secrets.github, openai: h.secrets.nx, nx: h.secrets.netlify } })
    for (const d of deliveries(wrong)) assert.notEqual(h.handler.handle(d.raw, d.headers).status, 'ok')
  })
})

describe('adversarial: replay storms', () => {
  it('each valid delivery is accepted exactly once', () => {
    const h = makeHarness({ seed: 'storm' })
    const ds = deliveries(h)
    let ok = 0
    for (let k = 0; k < 5; k += 1) {
      for (const d of ds) if (h.handler.handle(d.raw, d.headers).status === 'ok') ok += 1
    }
    assert.equal(ok, ds.length)
    assert.equal(h.handler.stats().reasons.replay, ds.length * 4)
  })

  it('replays interleaved with clock movement stay rejected inside retention', () => {
    const h = makeHarness({ seed: 'storm2' })
    const d = h.emitter.nx({ payload: heartbeat() })
    assert.equal(h.handler.handle(d.raw, d.headers).status, 'ok')
    for (let t = 0; t < 10; t += 1) {
      h.clock.advance(29_000)
      const r = h.handler.handle(d.raw, d.headers)
      assert.ok(['replay', 'timestamp_window'].includes(r.reason), r.reason)
    }
  })
})

describe('adversarial: JSON confusion corpus (signed, so only the parser can reject)', () => {
  const corpus = [
    ['duplicate key', '{"agentId":"a","agentId":"b","seq":1,"status":"up"}', 'duplicate_key'],
    ['escaped duplicate', '{"agentId":"a","\\u0061gentId":"b","seq":1,"status":"up"}', 'duplicate_key'],
    ['nested duplicate', '{"agentId":"a","seq":1,"status":"up","checks":{"x":"pass","x":"fail"}}', 'duplicate_key'],
    ['proto key', '{"__proto__":{"status":"up"},"agentId":"a","seq":1,"status":"up"}', 'prototype_key'],
    ['constructor key', '{"constructor":{"prototype":{}},"agentId":"a","seq":1,"status":"up"}', 'prototype_key'],
    ['unsafe integer', '{"agentId":"a","seq":9007199254740993,"status":"up"}', 'number_unsafe'],
    ['trailing comma', '{"agentId":"a","seq":1,"status":"up",}', 'json_invalid'],
    ['comment', '{"agentId":"a",/*x*/"seq":1,"status":"up"}', 'json_invalid'],
    ['lone surrogate escape', '{"agentId":"\\ud800","seq":1,"status":"up"}', 'json_invalid'],
    ['two documents', '{"agentId":"a","seq":1,"status":"up"}{"agentId":"b"}', 'json_invalid'],
    ['deep nesting', `{"agentId":"a","seq":1,"status":"up","x":${'['.repeat(80)}${']'.repeat(80)}}`, 'json_too_deep'],
  ]
  for (const [name, raw, expected] of corpus) {
    it(`${name} -> ${expected}`, () => {
      const h = makeHarness({ seed: `corpus-${name}` })
      const d = h.emitter.nx({ rawBody: raw })
      const r = h.handler.handle(d.raw, d.headers)
      assert.equal(r.reason, expected)
      assert.notEqual(r.status, 'ok')
    })
  }

  it('JSON.parse alone would have accepted the duplicate-key case (why strict parsing matters)', () => {
    assert.equal(JSON.parse('{"a":1,"a":2}').a, 2)
    assert.equal(parseStrictJson('{"a":1,"a":2}').code, 'duplicate_key')
  })
})

describe('adversarial: random JSON round-trip agrees with JSON.parse', () => {
  function randomValue(rnd, depth) {
    const pick = Math.floor(rnd() * (depth > 3 ? 4 : 6))
    switch (pick) {
      case 0:
        return null
      case 1:
        return rnd() < 0.5
      case 2:
        return Math.floor(rnd() * 2 ** 40) - 2 ** 39
      case 3:
        return Array.from({ length: Math.floor(rnd() * 6) }, () => String.fromCodePoint(32 + Math.floor(rnd() * 0x2000))).join('')
      case 4:
        return Array.from({ length: Math.floor(rnd() * 4) }, () => randomValue(rnd, depth + 1))
      default: {
        const o = {}
        const n = Math.floor(rnd() * 4)
        for (let i = 0; i < n; i += 1) o[`k${i}_${Math.floor(rnd() * 100)}`] = randomValue(rnd, depth + 1)
        return o
      }
    }
  }

  it('400 random documents parse identically', () => {
    const rnd = prng(42)
    for (let i = 0; i < 400; i += 1) {
      const text = JSON.stringify(randomValue(rnd, 0))
      const r = parseStrictJson(text)
      assert.equal(r.ok, true, text)
      assert.deepEqual(r.value, JSON.parse(text))
    }
  })
})

describe('adversarial: side-effect requests never become accepted actions', () => {
  it('every denied side effect via every carrier field is refused', () => {
    const h = makeHarness({ seed: 'side' })
    const effects = ['deploy', 'publish', 'rollback', 'merge', 'push_main', 'force_push', 'create_release', 'set_env', 'delete_site', 'enable_integration', 'live_openai', 'github_write']
    for (const effect of effects) {
      for (const field of ['requestedAction', 'command', 'sideEffect']) {
        const d = h.emitter.nx({ event: 'deny', payload: denyRequest({ requestedAction: undefined, [field]: effect }) })
        const r = h.handler.handle(d.raw, d.headers)
        assert.equal(r.reason, 'denied_side_effect', `${field}=${effect}`)
        assert.equal(r.receipt.type, 'nx.deny')
      }
    }
  })
})

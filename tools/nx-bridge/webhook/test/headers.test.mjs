import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  HEADER_MAPS,
  MAX_HEADER_COUNT,
  MAX_HEADER_VALUE_LENGTH,
  SECURITY_HEADERS,
  detectSource,
  normalizeHeaders,
  pickHeaders,
  securityDuplicates,
} from '../src/headers.mjs'

function mapOf(obj) {
  const r = normalizeHeaders(obj)
  assert.equal(r.ok, true, JSON.stringify(r))
  return r.map
}

describe('header maps', () => {
  it('maps GitHub signature, event and delivery headers', () => {
    assert.equal(HEADER_MAPS.github.signature, 'x-hub-signature-256')
    assert.equal(HEADER_MAPS.github.event, 'x-github-event')
    assert.equal(HEADER_MAPS.github.delivery, 'x-github-delivery')
    assert.equal(HEADER_MAPS.github.legacySignature, 'x-hub-signature')
  })

  it('maps Netlify JWS, OpenAI and nx signature headers', () => {
    assert.equal(HEADER_MAPS.netlify.signature, 'x-webhook-signature')
    assert.equal(HEADER_MAPS.nx.signature, 'x-nx-signature')
    assert.equal(HEADER_MAPS.openai.signature, 'webhook-signature')
  })

  it('treats every mapped header except user-agent as security-relevant', () => {
    assert.ok(SECURITY_HEADERS.includes('x-hub-signature-256'))
    assert.ok(SECURITY_HEADERS.includes('x-nx-nonce'))
    assert.ok(SECURITY_HEADERS.includes('content-type'))
    assert.ok(!SECURITY_HEADERS.includes('user-agent'))
  })

  it('all header names are lower-case', () => {
    for (const m of Object.values(HEADER_MAPS)) for (const v of Object.values(m)) assert.equal(v, v.toLowerCase())
  })
})

describe('normalizeHeaders input shapes', () => {
  it('lower-cases plain object keys', () => {
    const m = mapOf({ 'X-GitHub-Event': 'push', 'Content-Type': 'application/json' })
    assert.equal(m.get('x-github-event'), 'push')
    assert.equal(m.get('content-type'), 'application/json')
  })

  it('accepts a flat rawHeaders array', () => {
    assert.equal(mapOf(['X-Nx-Event', 'heartbeat', 'Content-Type', 'application/json']).get('x-nx-event'), 'heartbeat')
  })

  it('accepts [name, value] pairs', () => {
    const m = mapOf([
      ['X-Nx-Event', 'deny'],
      ['X-Nx-Nonce', 'abc'],
    ])
    assert.equal(m.get('x-nx-nonce'), 'abc')
  })

  it('accepts a Headers instance', () => {
    assert.equal(mapOf(new Headers({ 'X-GitHub-Event': 'push' })).get('x-github-event'), 'push')
  })

  it('stringifies numbers and trims whitespace', () => {
    const m = mapOf({ 'Content-Length': 42, 'X-GitHub-Event': '  push  ' })
    assert.equal(m.get('content-length'), '42')
    assert.equal(m.get('x-github-event'), 'push')
  })

  it('treats null/undefined headers as empty', () => {
    assert.equal(normalizeHeaders(undefined).map.size, 0)
    assert.equal(normalizeHeaders(null).map.size, 0)
  })

  it('skips null and undefined values', () => {
    assert.equal(mapOf({ a: undefined, b: null, c: 'x' }).size, 1)
  })
})

describe('normalizeHeaders rejects hostile input', () => {
  it('rejects non-object headers', () => {
    assert.equal(normalizeHeaders('x-a: 1').code, 'malformed_input')
    assert.equal(normalizeHeaders(42).code, 'malformed_input')
  })

  it('rejects odd-length raw arrays', () => {
    assert.equal(normalizeHeaders(['a', '1', 'b']).code, 'malformed_input')
  })

  it('rejects names with illegal characters', () => {
    assert.equal(normalizeHeaders({ 'x a': '1' }).code, 'header_invalid')
    assert.equal(normalizeHeaders({ 'x:a': '1' }).code, 'header_invalid')
    assert.equal(normalizeHeaders({ '': '1' }).code, 'header_invalid')
  })

  it('rejects CR/LF, NUL and DEL in values (header splitting)', () => {
    assert.equal(normalizeHeaders({ 'x-nx-event': 'heartbeat\r\nx-nx-event: deny' }).code, 'header_invalid')
    assert.equal(normalizeHeaders({ 'x-nx-event': 'a\u0000b' }).code, 'header_invalid')
    assert.equal(normalizeHeaders({ 'x-nx-event': 'a\u007fb' }).code, 'header_invalid')
  })

  it('allows horizontal tab inside values', () => {
    assert.equal(normalizeHeaders({ 'x-a': 'a\tb' }).ok, true)
  })

  it('rejects over-long values', () => {
    assert.equal(normalizeHeaders({ 'x-a': 'a'.repeat(MAX_HEADER_VALUE_LENGTH + 1) }).code, 'header_invalid')
    assert.equal(normalizeHeaders({ 'x-a': 'a'.repeat(MAX_HEADER_VALUE_LENGTH) }).ok, true)
  })

  it('rejects too many headers', () => {
    const many = {}
    for (let i = 0; i <= MAX_HEADER_COUNT; i += 1) many[`x-h${i}`] = '1'
    assert.equal(normalizeHeaders(many).code, 'header_invalid')
  })

  it('rejects object values', () => {
    assert.equal(normalizeHeaders({ 'x-a': { toString: () => 'x' } }).code, 'header_invalid')
  })

  it('survives a Proxy whose traps throw', () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('boom')
        },
      },
    )
    assert.equal(normalizeHeaders(hostile).code, 'malformed_input')
  })

  it('survives a getter that throws', () => {
    const h = {}
    Object.defineProperty(h, 'x-nx-event', {
      enumerable: true,
      get() {
        throw new Error('boom')
      },
    })
    assert.equal(normalizeHeaders(h).code, 'malformed_input')
  })
})

describe('duplicate detection', () => {
  it('records case-variant duplicates and keeps the first value', () => {
    const r = normalizeHeaders({ 'X-Hub-Signature-256': 'sha256=a', 'x-hub-signature-256': 'sha256=b' })
    assert.deepEqual(r.duplicates, ['x-hub-signature-256'])
    assert.equal(r.map.get('x-hub-signature-256'), 'sha256=a')
  })

  it('records array-valued duplicates', () => {
    assert.deepEqual(normalizeHeaders({ 'x-nx-nonce': ['n1', 'n2'] }).duplicates, ['x-nx-nonce'])
  })

  it('records raw array duplicates', () => {
    assert.deepEqual(normalizeHeaders(['X-GitHub-Delivery', 'a', 'x-github-delivery', 'b']).duplicates, ['x-github-delivery'])
  })

  it('securityDuplicates ignores harmless duplicates', () => {
    assert.deepEqual(securityDuplicates(['accept', 'x-nx-nonce', 'user-agent']), ['x-nx-nonce'])
  })
})

describe('detectSource', () => {
  it('detects each provider from its signature header', () => {
    assert.equal(detectSource(mapOf({ 'x-hub-signature-256': 's' })).source, 'github')
    assert.equal(detectSource(mapOf({ 'x-webhook-signature': 's' })).source, 'netlify')
    assert.equal(detectSource(mapOf({ 'webhook-signature': 's' })).source, 'openai')
    assert.equal(detectSource(mapOf({ 'x-nx-signature': 's' })).source, 'nx')
  })

  it('attributes a stripped signature to its provider by hint headers', () => {
    assert.equal(detectSource(mapOf({ 'x-github-event': 'push' })).source, 'github')
    assert.equal(detectSource(mapOf({ 'x-nx-event': 'heartbeat' })).source, 'nx')
    assert.equal(detectSource(mapOf({ 'webhook-id': 'm' })).source, 'openai')
    assert.equal(detectSource(mapOf({ 'x-netlify-event': 'deploy_created' })).source, 'netlify')
  })

  it('legacy sha1 header alone still identifies GitHub', () => {
    assert.equal(detectSource(mapOf({ 'x-hub-signature': 'sha1=x' })).source, 'github')
  })

  it('reports ambiguous signature families', () => {
    assert.equal(detectSource(mapOf({ 'x-hub-signature-256': 'a', 'x-nx-signature': 'b' })).code, 'ambiguous_source')
  })

  it('reports ambiguous hint families when no signature is present', () => {
    assert.equal(detectSource(mapOf({ 'x-github-event': 'push', 'x-nx-event': 'deny' })).code, 'ambiguous_source')
  })

  it('signature header wins over a foreign hint header', () => {
    assert.equal(detectSource(mapOf({ 'x-nx-signature': 's', 'x-github-event': 'push' })).source, 'nx')
  })

  it('unknown when no provider headers are present', () => {
    assert.equal(detectSource(mapOf({ 'content-type': 'application/json' })).code, 'unknown_source')
  })

  it('route expectation overrides absence of headers', () => {
    assert.deepEqual(detectSource(mapOf({}), 'github'), { ok: true, source: 'github', viaRoute: true })
  })

  it('route expectation rejects foreign headers', () => {
    assert.equal(detectSource(mapOf({ 'x-nx-signature': 's' }), 'github').code, 'source_mismatch')
  })
})

describe('pickHeaders', () => {
  it('returns null for absent mapped headers', () => {
    const p = pickHeaders(mapOf({ 'x-github-event': 'push' }), 'github')
    assert.equal(p.event, 'push')
    assert.equal(p.signature, null)
    assert.equal(p.delivery, null)
  })

  it('returns an empty object for an unknown source', () => {
    assert.deepEqual(pickHeaders(mapOf({}), 'gitlab'), {})
  })
})

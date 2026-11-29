import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkContentLength, DEFAULT_MAX_BODY_BYTES, readRawBody } from '../src/body.mjs'
import { ALLOWED_MEDIA_TYPES, checkContentType, parseContentType } from '../src/content-type.mjs'
import { base64Decode, base64urlDecode, base64urlEncode, isLowerHex } from '../src/encoding.mjs'

describe('parseContentType', () => {
  it('parses essence and parameters', () => {
    const r = parseContentType('Application/JSON; Charset=UTF-8')
    assert.equal(r.ok, true)
    assert.equal(r.essence, 'application/json')
    assert.deepEqual(r.params, { charset: 'UTF-8' })
  })

  it('handles quoted parameter values with escapes and semicolons', () => {
    const r = parseContentType('application/json; profile="a;b\\"c"; charset=utf-8')
    assert.equal(r.params.profile, 'a;b"c')
    assert.equal(r.params.charset, 'utf-8')
  })

  it('tolerates empty parameter segments', () => {
    assert.equal(parseContentType('application/json;;charset=utf-8;').ok, true)
  })

  const bad = [
    '',
    '   ',
    'json',
    '/json',
    'application/',
    'appli cation/json',
    'application/json; charset',
    'application/json; =x',
    'application/json; profile="unterminated',
    'application/json; charset=utf-8; charset=latin1',
  ]
  for (const v of bad) {
    it(`rejects ${JSON.stringify(v)}`, () => assert.equal(parseContentType(v).ok, false))
  }

  it('rejects non-strings', () => {
    assert.equal(parseContentType(null).ok, false)
    assert.equal(parseContentType(['application/json']).ok, false)
  })
})

describe('checkContentType per source', () => {
  it('allows JSON for every source', () => {
    for (const src of Object.keys(ALLOWED_MEDIA_TYPES)) assert.equal(checkContentType(src, 'application/json').ok, true)
  })

  it('allows form encoding only for GitHub', () => {
    const r = checkContentType('github', 'application/x-www-form-urlencoded')
    assert.equal(r.ok, true)
    assert.equal(r.form, true)
    for (const src of ['netlify', 'openai', 'nx']) {
      assert.equal(checkContentType(src, 'application/x-www-form-urlencoded').code, 'unsupported_media_type')
    }
  })

  it('accepts utf-8 and utf8 charsets, rejects others', () => {
    assert.equal(checkContentType('nx', 'application/json; charset=utf-8').ok, true)
    assert.equal(checkContentType('nx', 'application/json; charset=UTF8').ok, true)
    assert.equal(checkContentType('nx', 'application/json; charset=utf-16').code, 'unsupported_media_type')
    assert.equal(checkContentType('nx', 'application/json; charset=iso-8859-1').code, 'unsupported_media_type')
  })

  it('rejects missing, text/plain, multipart and json-lookalikes', () => {
    for (const v of [null, undefined, 'text/plain', 'multipart/form-data; boundary=x', 'application/json5', 'application/jsonp', 'text/json']) {
      assert.equal(checkContentType('github', v).code, 'unsupported_media_type', String(v))
    }
  })

  it('rejects unknown sources', () => {
    assert.equal(checkContentType('gitlab', 'application/json').ok, false)
  })

  it('honours a custom allow-list', () => {
    assert.equal(checkContentType('nx', 'application/vnd.nx+json', { nx: ['application/vnd.nx+json'] }).ok, true)
  })
})

describe('readRawBody', () => {
  it('accepts strings, Buffers, Uint8Arrays and ArrayBuffers with identical bytes', () => {
    const text = '{"k":"välue"}'
    const expected = Buffer.from(text, 'utf8')
    const views = [text, Buffer.from(text), new Uint8Array(expected), expected.buffer.slice(expected.byteOffset, expected.byteOffset + expected.length)]
    for (const v of views) {
      const r = readRawBody(v)
      assert.equal(r.ok, true)
      assert.ok(r.bytes.equals(expected))
      assert.equal(r.text, text)
      assert.equal(r.length, expected.length)
    }
  })

  it('respects Uint8Array offsets', () => {
    const backing = Buffer.from('xx{"a":1}yy')
    const view = new Uint8Array(backing.buffer, backing.byteOffset + 2, 7)
    assert.equal(readRawBody(view).text, '{"a":1}')
  })

  it('enforces the byte cap on encoded length, not code units', () => {
    assert.equal(readRawBody('é'.repeat(6), { maxBytes: 11 }).code, 'body_too_large')
    assert.equal(readRawBody('é'.repeat(5), { maxBytes: 10 }).ok, true)
  })

  it('rejects over-cap strings before encoding them', () => {
    assert.equal(readRawBody('x'.repeat(DEFAULT_MAX_BODY_BYTES + 1)).code, 'body_too_large')
  })

  it('rejects over-cap buffers', () => {
    assert.equal(readRawBody(Buffer.alloc(11, 0x61), { maxBytes: 10 }).code, 'body_too_large')
  })

  it('rejects empty bodies', () => {
    assert.equal(readRawBody('').code, 'body_empty')
    assert.equal(readRawBody(Buffer.alloc(0)).code, 'body_empty')
  })

  it('rejects malformed UTF-8 byte sequences', () => {
    for (const bytes of [[0xc3], [0xff, 0x7b], [0xed, 0xa0, 0x80], [0xc0, 0xaf], [0xf8, 0x88, 0x80, 0x80, 0x80]]) {
      assert.equal(readRawBody(Buffer.from(bytes)).code, 'invalid_utf8', JSON.stringify(bytes))
    }
  })

  it('rejects a UTF-8 byte-order mark', () => {
    assert.equal(readRawBody(Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d])).code, 'invalid_utf8')
  })

  it('rejects strings with lone surrogates', () => {
    assert.equal(readRawBody('{"a":"\ud800"}').code, 'invalid_utf8')
    assert.equal(readRawBody('\udfff').code, 'invalid_utf8')
  })

  it('accepts astral characters in strings', () => {
    assert.equal(readRawBody('"😀"').ok, true)
  })

  it('rejects unsupported raw types', () => {
    for (const v of [undefined, null, 1, {}, [1, 2], new Set()]) assert.equal(readRawBody(v).code, 'malformed_input')
  })
})

describe('checkContentLength', () => {
  it('passes when absent or matching', () => {
    assert.equal(checkContentLength(null, 10).ok, true)
    assert.equal(checkContentLength('10', 10).ok, true)
  })

  it('rejects mismatches (truncation / smuggling)', () => {
    assert.equal(checkContentLength('9', 10).code, 'malformed_input')
  })

  it('rejects non-decimal values', () => {
    for (const v of ['-1', '1e3', '0x10', ' 10', '10, 10', '9999999999999999']) {
      assert.equal(checkContentLength(v, 10).code, 'header_invalid', v)
    }
  })
})

describe('encoding helpers', () => {
  it('round-trips base64url', () => {
    for (const s of ['a', 'ab', 'abc', '{"alg":"HS256"}', '\u00ff\u00fe']) {
      assert.equal(base64urlDecode(base64urlEncode(s)).toString('utf8'), s)
    }
  })

  it('rejects padded, standard-alphabet and non-canonical base64url', () => {
    assert.equal(base64urlDecode('YQ=='), null)
    assert.equal(base64urlDecode('a+b/'), null)
    assert.equal(base64urlDecode('YR'), null)
    assert.equal(base64urlDecode('a'), null)
    assert.equal(base64urlDecode(42), null)
  })

  it('decodes canonical padded base64 only', () => {
    assert.equal(base64Decode('YWJj').toString(), 'abc')
    assert.equal(base64Decode('YQ==').toString(), 'a')
    assert.equal(base64Decode('YQ'), null)
    assert.equal(base64Decode('YR=='), null)
    assert.equal(base64Decode('Y Q=='), null)
    assert.equal(base64Decode(''), null)
  })

  it('isLowerHex checks charset and optional length', () => {
    assert.equal(isLowerHex('00ff'), true)
    assert.equal(isLowerHex('00FF'), false)
    assert.equal(isLowerHex('00ff', 4), true)
    assert.equal(isLowerHex('00ff', 6), false)
    assert.equal(isLowerHex(null), false)
  })
})

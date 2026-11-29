import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractFormField, parseStrictJson } from '../src/strict-json.mjs'

function code(text, opts) {
  const r = parseStrictJson(text, opts)
  return r.ok ? 'ok' : r.code
}

describe('parseStrictJson: accepts RFC 8259 JSON', () => {
  const valid = [
    ['null', null],
    ['true', true],
    ['false', false],
    ['0', 0],
    ['-0', -0],
    ['12.5e3', 12500],
    ['-1.25E-2', -0.0125],
    ['"plain"', 'plain'],
    ['"esc \\" \\\\ \\/ \\b \\f \\n \\r \\t"', 'esc " \\ / \b \f \n \r \t'],
    ['"\\u00e9\\u4e2d"', 'é中'],
    ['"\\ud83d\\ude00"', '😀'],
    ['"😀 raw pair"', '😀 raw pair'],
    ['[]', []],
    ['{}', {}],
    [' \t\r\n{ "a" : [ 1 , 2 , { "b" : null } ] } \n', { a: [1, 2, { b: null }] }],
    ['{"a":{"a":{"a":1}}}', { a: { a: { a: 1 } } }],
    [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
    [String(Number.MIN_SAFE_INTEGER), Number.MIN_SAFE_INTEGER],
  ]
  for (const [text, expected] of valid) {
    it(`parses ${JSON.stringify(text).slice(0, 40)}`, () => {
      const r = parseStrictJson(text)
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.deepEqual(r.value, expected)
    })
  }

  it('agrees with JSON.parse on a large realistic document', () => {
    const doc = { list: Array.from({ length: 200 }, (_, i) => ({ i, s: `v${i}`, f: i / 7, b: i % 2 === 0, n: null })) }
    const text = JSON.stringify(doc)
    assert.deepEqual(parseStrictJson(text).value, JSON.parse(text))
  })

  it('same key in sibling objects is not a duplicate', () => {
    assert.equal(code('[{"id":1},{"id":2}]'), 'ok')
    assert.equal(code('{"a":{"id":1},"b":{"id":2}}'), 'ok')
  })

  it('returns plain objects whose prototype is Object.prototype', () => {
    const r = parseStrictJson('{"x":1}')
    assert.equal(Object.getPrototypeOf(r.value), Object.prototype)
  })
})

describe('parseStrictJson: duplicate keys (JSON confusion)', () => {
  it('rejects a duplicate top-level key and reports its offset', () => {
    const r = parseStrictJson('{"ref":"refs/heads/feature","ref":"refs/heads/main"}')
    assert.equal(r.ok, false)
    assert.equal(r.code, 'duplicate_key')
    assert.equal(r.detail, 'ref')
    assert.equal(r.offset, 28)
  })

  it('rejects a duplicate nested key', () => {
    assert.equal(code('{"repository":{"full_name":"a/b","full_name":"evil/b"}}'), 'duplicate_key')
  })

  it('rejects duplicates inside arrays of objects', () => {
    assert.equal(code('[{"x":1,"x":1}]'), 'duplicate_key')
  })

  it('detects duplicates written with different escapes of the same key', () => {
    assert.equal(code('{"action":"opened","\\u0061ction":"closed"}'), 'duplicate_key')
  })

  it('treats differently-cased keys as distinct', () => {
    assert.equal(code('{"Ref":1,"ref":2}'), 'ok')
  })
})

describe('parseStrictJson: prototype keys', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    it(`rejects ${key}`, () => {
      assert.equal(code(`{"${key}":{"polluted":true}}`), 'prototype_key')
      assert.equal(code(`{"a":[{"${key}":1}]}`), 'prototype_key')
    })
  }

  it('rejects an escaped __proto__ key', () => {
    assert.equal(code('{"\\u005f_proto__":{}}'), 'prototype_key')
  })

  it('never pollutes Object.prototype', () => {
    parseStrictJson('{"__proto__":{"pwned":1}}')
    assert.equal({}.pwned, undefined)
  })
})

describe('parseStrictJson: rejects non-strict input', () => {
  const invalid = [
    '',
    '   ',
    '\ufeff{}',
    '{}x',
    '{} {}',
    "{'a':1}",
    '{a:1}',
    '{"a":1,}',
    '[1,]',
    '[1 2]',
    '{"a" 1}',
    'NaN',
    'Infinity',
    '-Infinity',
    '01',
    '1.',
    '.5',
    '-',
    '+1',
    '0x10',
    '1e',
    '"unterminated',
    '"tab\there"',
    '"\\x41"',
    '"\\u12"',
    '"\\ud800"',
    '"\\udc00"',
    '"\\ud800\\u0041"',
    '"\ud800"',
    '"\udc00x"',
    '// comment\n{}',
    '{"a":1 /* c */}',
    'tru',
    'nul',
    '[true false]',
    'undefined',
  ]
  for (const text of invalid) {
    it(`rejects ${JSON.stringify(text)}`, () => {
      assert.equal(code(text), 'json_invalid')
    })
  }

  it('rejects non-string input', () => {
    for (const v of [undefined, null, 1, {}, [], Buffer.from('{}')]) assert.equal(parseStrictJson(v).ok, false)
  })
})

describe('parseStrictJson: numeric safety', () => {
  it('rejects integers outside the safe range', () => {
    assert.equal(code('9007199254740993'), 'number_unsafe')
    assert.equal(code('{"id":-9007199254740993}'), 'number_unsafe')
  })

  it('allows unsafe integers when explicitly opted in', () => {
    assert.equal(code('9007199254740993', { allowUnsafeIntegers: true }), 'ok')
  })

  it('rejects overflowing exponents', () => {
    assert.equal(code('1e400'), 'number_unsafe')
  })

  it('accepts large but finite fractional values', () => {
    assert.equal(code('1.5e300'), 'ok')
  })
})

describe('parseStrictJson: resource limits', () => {
  it('enforces the depth limit', () => {
    assert.equal(code('['.repeat(65) + ']'.repeat(65)), 'json_too_deep')
    assert.equal(code('['.repeat(64) + ']'.repeat(64)), 'ok')
  })

  it('honours a custom depth limit', () => {
    assert.equal(code('{"a":{"b":{}}}', { maxDepth: 2 }), 'json_too_deep')
    assert.equal(code('{"a":{"b":{}}}', { maxDepth: 3 }), 'ok')
  })

  it('enforces the node limit', () => {
    const many = `[${Array.from({ length: 50 }, () => '0').join(',')}]`
    assert.equal(code(many, { maxNodes: 10 }), 'json_too_deep')
    assert.equal(code(many, { maxNodes: 51 }), 'ok')
  })

  it('handles a 100k-element array without stack growth', () => {
    const big = `[${Array.from({ length: 100_000 }, (_, i) => i).join(',')}]`
    const r = parseStrictJson(big)
    assert.equal(r.ok, true)
    assert.equal(r.value.length, 100_000)
  })
})

describe('extractFormField', () => {
  it('extracts and decodes the payload field', () => {
    const json = JSON.stringify({ a: 'b c&d=e' })
    assert.deepEqual(extractFormField(`payload=${encodeURIComponent(json)}`, 'payload'), { ok: true, value: json })
  })

  it('decodes + as space', () => {
    assert.equal(extractFormField('payload=a+b', 'payload').value, 'a b')
  })

  it('rejects a repeated payload field', () => {
    assert.equal(extractFormField('payload=%7B%7D&payload=%7B%22x%22%3A1%7D', 'payload').code, 'duplicate_key')
  })

  it('rejects extra fields that could be read by a different consumer', () => {
    assert.equal(extractFormField('payload=%7B%7D&ref=main', 'payload').code, 'json_invalid')
  })

  it('rejects a missing payload field', () => {
    assert.equal(extractFormField('other=1', 'payload').code, 'json_invalid')
  })

  it('rejects malformed percent-encoding', () => {
    assert.equal(extractFormField('payload=%E0%A4%A', 'payload').code, 'json_invalid')
  })

  it('rejects non-string bodies', () => {
    assert.equal(extractFormField(null, 'payload').ok, false)
  })
})

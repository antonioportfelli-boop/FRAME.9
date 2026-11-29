import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createValidator, indexSchemas, resolveUri } from '../src/validator.mjs'

const codes = (r) => r.errors.map((e) => e.code)
const BASE = 'https://nx-bridge.invalid/test/'

const root = {
  $id: `${BASE}root.json`,
  type: 'object',
  properties: {
    id: { $ref: '#/$defs/id' },
    when: { $ref: '#when' },
    child: { $ref: 'child.json' },
    childAnchor: { $ref: 'child.json#leaf' },
    sibling: { $ref: 'sub/inner.json' },
    escaped: { $ref: '#/$defs/a~1b' },
    encoded: { $ref: '#/$defs/with%20space' },
  },
  $defs: {
    id: { type: 'string', minLength: 3 },
    when: { $anchor: 'when', type: 'string', format: 'date-time' },
    'a/b': { const: 'slash' },
    'with space': { const: 'space' },
    embedded: {
      $id: 'sub/inner.json',
      type: 'integer',
      $defs: { local: { $anchor: 'local', const: 7 } },
    },
  },
}

const childDoc = {
  $id: `${BASE}child.json`,
  type: 'object',
  required: ['n'],
  properties: { n: { type: 'integer' }, leafy: { $ref: '#leaf' } },
  $defs: { leaf: { $anchor: 'leaf', type: 'boolean' } },
}

const v = createValidator({ schemas: [root, childDoc] })

describe('$ref resolution', () => {
  test('JSON pointer refs inside a document', () => {
    assert.equal(v.validate(root, { id: 'abc' }).valid, true)
    const r = v.validate(root, { id: 'a' })
    assert.deepEqual(codes(r), ['string_too_short'])
    assert.equal(r.errors[0].instancePath, '/id')
    assert.equal(r.errors[0].schemaPath, `${BASE}root.json#/$defs/id/minLength`)
  })
  test('anchor refs inside a document', () => {
    assert.equal(v.validate(root, { when: '2026-11-29T06:24:00+02:00' }).valid, true)
    assert.deepEqual(codes(v.validate(root, { when: 'yesterday' })), ['format_invalid'])
  })
  test('relative refs to another registered document', () => {
    assert.equal(v.validate(root, { child: { n: 1 } }).valid, true)
    assert.deepEqual(codes(v.validate(root, { child: {} })), ['required_missing'])
  })
  test('cross-document anchor', () => {
    assert.equal(v.validate(root, { childAnchor: true }).valid, true)
    assert.deepEqual(codes(v.validate(root, { childAnchor: 'yes' })), ['type_mismatch'])
  })
  test('anchor resolves against the document that contains the ref', () => {
    assert.equal(v.validate(`${BASE}child.json`, { n: 1, leafy: false }).valid, true)
    assert.deepEqual(codes(v.validate(`${BASE}child.json`, { n: 1, leafy: 1 })), ['type_mismatch'])
  })
  test('embedded $id creates a new resource with its own base', () => {
    assert.equal(v.validate(root, { sibling: 4 }).valid, true)
    assert.deepEqual(codes(v.validate(root, { sibling: 'x' })), ['type_mismatch'])
    assert.equal(v.validate(`${BASE}sub/inner.json`, 3).valid, true)
    assert.equal(v.validate(`${BASE}sub/inner.json#local`, 7).valid, true)
    assert.deepEqual(codes(v.validate(`${BASE}sub/inner.json#local`, 8)), ['const_mismatch'])
  })
  test('pointer escapes ~1 and percent-encoding', () => {
    assert.equal(v.validate(root, { escaped: 'slash' }).valid, true)
    assert.equal(v.validate(root, { encoded: 'space' }).valid, true)
    assert.deepEqual(codes(v.validate(root, { escaped: 'x' })), ['const_mismatch'])
  })
  test('validating by URI string and by pointer fragment', () => {
    assert.equal(v.validate(`${BASE}root.json#/$defs/id`, 'abcd').valid, true)
    assert.equal(v.validate(`${BASE}root.json#when`, '2026-01-01T00:00:00Z').valid, true)
  })
  test('has() and ids()', () => {
    assert.equal(v.has(`${BASE}root.json`), true)
    assert.equal(v.has(`${BASE}root.json#when`), true)
    assert.equal(v.has(`${BASE}root.json#nope`), false)
    assert.ok(v.ids().includes(`${BASE}child.json`))
    assert.ok(v.ids().includes(`${BASE}sub/inner.json`))
    assert.ok(v.anchors().includes(`${BASE}root.json#when`))
  })
})

describe('unresolvable and remote refs', () => {
  test('missing local target', () => {
    const r = v.validate({ $ref: '#/$defs/missing' }, 1)
    assert.deepEqual(codes(r), ['ref_unresolved'])
    assert.equal(r.errors[0].params.ref, '#/$defs/missing')
  })
  test('unknown anchor', () => {
    assert.deepEqual(codes(v.validate(`${BASE}root.json#ghost`, 1)), ['ref_unresolved'])
  })
  test('remote http(s) documents are never fetched', () => {
    const originalFetch = globalThis.fetch
    let called = 0
    globalThis.fetch = async () => {
      called++
      throw new Error('network')
    }
    try {
      const r = v.validate({ $ref: 'https://json.schemastore.org/package.json' }, {})
      assert.deepEqual(codes(r), ['ref_remote_denied'])
      const top = v.validate('http://example.org/schema.json', {})
      assert.deepEqual(codes(top), ['ref_remote_denied'])
      assert.equal(called, 0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
  test('non-http unknown scheme is unresolved, not remote', () => {
    assert.deepEqual(codes(v.validate({ $ref: 'urn:nx:unknown' }, 1)), ['ref_unresolved'])
  })
  test('pointer cannot walk into Object.prototype', () => {
    assert.deepEqual(codes(v.validate(`${BASE}root.json#/__proto__`, 1)), ['ref_unresolved'])
    assert.deepEqual(codes(v.validate(`${BASE}root.json#/constructor/prototype`, 1)), ['ref_unresolved'])
  })
})

describe('recursion', () => {
  const tree = {
    $id: `${BASE}tree.json`,
    type: 'object',
    properties: { value: { type: 'integer' }, children: { type: 'array', items: { $ref: '#' } } },
    additionalProperties: false,
  }
  const tv = createValidator({ schemas: [tree] })
  test('recursive schemas validate recursive data', () => {
    const data = { value: 1, children: [{ value: 2, children: [{ value: 3, children: [] }] }] }
    assert.equal(tv.validate(tree, data).valid, true)
    const bad = { value: 1, children: [{ value: 2, children: [{ value: 'x' }] }] }
    const r = tv.validate(tree, bad)
    assert.equal(r.errors[0].instancePath, '/children/0/children/0/value')
  })
  test('a ref loop that never consumes input is reported as ref_cycle', () => {
    const loop = { $id: `${BASE}loop.json`, $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } }, $ref: '#/$defs/a' }
    const lv = createValidator({ schemas: [loop] })
    const r = lv.validate(loop, 1)
    assert.equal(r.valid, false)
    assert.ok(codes(r).includes('ref_cycle'))
  })
  test('self ref at the root is a cycle', () => {
    const self = { $id: `${BASE}self.json`, $ref: '#' }
    const r = createValidator({ schemas: [self] }).validate(self, {})
    assert.ok(codes(r).includes('ref_cycle'))
  })
})

describe('indexing helpers', () => {
  test('resolveUri', () => {
    assert.equal(resolveUri('child.json', `${BASE}root.json`), `${BASE}child.json`)
    assert.equal(resolveUri('#x', `${BASE}root.json`), `${BASE}root.json#x`)
    assert.equal(resolveUri('::', 'not a base'), null)
  })
  test('const/enum payloads are not indexed as schemas', () => {
    const doc = { $id: `${BASE}data.json`, const: { $id: 'evil.json', $anchor: 'evil' }, enum: [{ $anchor: 'also' }] }
    const idx = indexSchemas([doc])
    assert.equal(idx.resources.has(`${BASE}evil.json`), false)
    assert.equal(idx.anchors.size, 0)
  })
  test('schemas without $id get anonymous bases and stay isolated', () => {
    const a = { $defs: { x: { const: 1 } }, $ref: '#/$defs/x' }
    const b = { $defs: { x: { const: 2 } }, $ref: '#/$defs/x' }
    const iv = createValidator({ schemas: [a, b] })
    assert.equal(iv.validate(a, 1).valid, true)
    assert.equal(iv.validate(b, 2).valid, true)
    assert.equal(iv.validate(b, 1).valid, false)
  })
  test('ad-hoc schemas passed to validate() are indexed on demand', () => {
    const fresh = createValidator()
    const adhoc = { $defs: { pos: { $anchor: 'pos', minimum: 0 } }, items: { $ref: '#pos' } }
    assert.equal(fresh.validate(adhoc, [0, 1]).valid, true)
    assert.deepEqual(codes(fresh.validate(adhoc, [-1])), ['number_too_small'])
  })
})

import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { describe, test } from 'node:test'
import { checkSchema, SUPPORTED_KEYWORDS, UNSUPPORTED_KEYWORDS } from '../src/meta.mjs'
import { PINNED_API_VERSION, SCHEMA_BASE, SCHEMA_FILES, SCHEMA_NAMES, createRegistry, isPinnedVersion, loadSchemaFile, pinnedRegistry, toSchemaUri } from '../src/registry.mjs'
import { DRAFT_2020_12 } from '../src/validator.mjs'

const codes = (r) => r.errors.map((e) => e.code)

describe('pinned registry', () => {
  const r = pinnedRegistry()
  test('is pinned to nx-integration/v1 and non-operational', () => {
    assert.equal(r.apiVersion, 'nx-integration/v1')
    assert.equal(PINNED_API_VERSION, 'nx-integration/v1')
    assert.equal(r.operational, false)
    assert.ok(isPinnedVersion('nx-integration/v1'))
    assert.ok(!isPinnedVersion('nx-integration/v2'))
    assert.ok(!isPinnedVersion('kratt-engine/v1'))
    assert.ok(!isPinnedVersion(undefined))
  })
  test('loads every schema file and passes its own meta-check', () => {
    assert.equal(r.healthy, true, JSON.stringify(r.health))
    assert.deepEqual(r.health, [])
  })
  test('every file in schemas/ is registered, and nothing else', () => {
    const onDisk = readdirSync(new URL('../schemas/', import.meta.url)).filter((f) => f.endsWith('.json')).sort()
    assert.deepEqual(Object.values(SCHEMA_FILES).sort(), onDisk)
  })
  test('ids are absolute, under the pinned .invalid base', () => {
    for (const id of r.ids()) {
      assert.ok(id.startsWith(SCHEMA_BASE), id)
      assert.ok(new URL(id).hostname.endsWith('.invalid'), id)
    }
    assert.equal(r.ids().length, SCHEMA_NAMES.length)
  })
  test('each schema declares Draft 2020-12, a title and a description', () => {
    for (const name of SCHEMA_NAMES) {
      const doc = r.get(name)
      assert.equal(doc.$schema, DRAFT_2020_12, name)
      assert.equal(doc.$id, `${SCHEMA_BASE}${SCHEMA_FILES[name]}`)
      assert.equal(typeof doc.title, 'string', name)
      assert.equal(typeof doc.description, 'string', name)
    }
  })
  test('get() returns a detached copy', () => {
    const a = r.get('envelope')
    a.properties.operational = true
    assert.deepEqual(r.get('envelope').properties.operational, { const: false })
    assert.equal(r.get('nope'), null)
  })
  test('all anchors are reachable through has()', () => {
    assert.ok(r.anchors().length > 40)
    assert.ok(r.has('receipt#signedReceipt'))
    assert.ok(r.has('common#sha256Hex'))
    assert.ok(r.has('envelope'))
    assert.ok(!r.has('common#missing'))
    assert.ok(!r.has('unknown'))
  })
  test('validate() with an unknown name is unresolved, not a throw', () => {
    assert.deepEqual(codes(r.validate('nope', {})), ['ref_unresolved'])
    assert.deepEqual(codes(r.validate(42, {})), ['ref_unresolved'])
  })
  test('pinnedRegistry is a cached singleton', () => {
    assert.equal(pinnedRegistry(), r)
    assert.ok(Object.isFrozen(r))
  })
  test('cross-document $refs resolve (no ref_unresolved anywhere in the family)', () => {
    // A value of the wrong type at the root forces every root-level $ref path to be walked.
    for (const name of SCHEMA_NAMES) {
      const res = r.validate(name, { probe: true })
      assert.ok(!codes(res).includes('ref_unresolved'), `${name}: ${codes(res)}`)
      assert.ok(!codes(res).includes('ref_remote_denied'), name)
    }
  })
})

describe('toSchemaUri', () => {
  test('maps names, anchors and pointers', () => {
    assert.equal(toSchemaUri('envelope'), `${SCHEMA_BASE}envelope.json`)
    assert.equal(toSchemaUri('receipt#signedReceipt'), `${SCHEMA_BASE}receipt.json#signedReceipt`)
    assert.equal(toSchemaUri('common#/$defs/uuid'), `${SCHEMA_BASE}common.json#/$defs/uuid`)
    assert.equal(toSchemaUri(`${SCHEMA_BASE}audit-entry.json`), `${SCHEMA_BASE}audit-entry.json`)
  })
  test('rejects unknown, empty, oversized and non-string input', () => {
    assert.equal(toSchemaUri('constructor'), null)
    assert.equal(toSchemaUri('__proto__'), null)
    assert.equal(toSchemaUri(''), null)
    assert.equal(toSchemaUri('x'.repeat(600)), null)
    assert.equal(toSchemaUri(null), null)
    assert.equal(toSchemaUri('https://evil.example/envelope.json'), null)
  })
})

describe('createRegistry extras', () => {
  test('extra schemas are added under their own id', () => {
    const extra = { $id: 'https://lane.invalid/l09/catalog-view.json', type: 'object', required: ['repo'], properties: { repo: { $ref: 'https://nx-bridge.invalid/schema/v1/catalog-record.json#repoRecord' } } }
    const reg = createRegistry({ extraSchemas: [extra] })
    assert.equal(reg.healthy, true, JSON.stringify(reg.health))
    const ok = reg.validate('https://lane.invalid/l09/catalog-view.json', { repo: { kind: 'repo', owner: 'antonioportfelli-boop', name: 'FRAME.9', defaultBranch: 'main', workBranch: 'Forge.-9', target: true } })
    assert.equal(ok.valid, true, JSON.stringify(ok.errors))
  })
  test('an extra schema cannot shadow a pinned id', () => {
    const reg = createRegistry({ extraSchemas: [{ $id: `${SCHEMA_BASE}envelope.json`, type: 'string' }] })
    assert.equal(reg.healthy, false)
    assert.deepEqual(codes(reg.validate('envelope', 'x')), ['schema_invalid'])
  })
  test('an extra schema with unsupported keywords makes the registry unhealthy (fail closed)', () => {
    const reg = createRegistry({ extraSchemas: [{ $id: 'https://lane.invalid/x.json', unevaluatedProperties: false }] })
    assert.equal(reg.healthy, false)
    assert.equal(reg.validate('envelope', {}).valid, false)
  })
  test('extras are cloned and frozen, not aliased', () => {
    const extra = { $id: 'https://lane.invalid/y.json', const: 1 }
    const reg = createRegistry({ extraSchemas: [extra] })
    extra.const = 2
    assert.equal(reg.validate('https://lane.invalid/y.json', 1).valid, true)
  })
  test('custom limits propagate', () => {
    const reg = createRegistry({ limits: { maxDepth: 2 } })
    assert.deepEqual(codes(reg.validate('envelope', { a: { b: { c: {} } } })), ['depth_exceeded'])
  })
})

describe('loadSchemaFile', () => {
  test('missing file is a structured error', () => {
    const r = loadSchemaFile('does-not-exist.json')
    assert.equal(r.ok, false)
    assert.deepEqual(codes(r), ['ref_unresolved'])
  })
  test('loads through the strict reader', () => {
    const r = loadSchemaFile('envelope.json')
    assert.equal(r.ok, true)
    assert.equal(r.doc.$id, `${SCHEMA_BASE}envelope.json`)
  })
})

describe('meta-checker', () => {
  const D = DRAFT_2020_12
  test('accepts a well-formed schema', () => {
    const r = checkSchema({ $schema: D, type: 'object', properties: { a: { type: ['string', 'null'], minLength: 1 } }, required: ['a'] })
    assert.equal(r.ok, true, JSON.stringify(r.errors))
  })
  test('boolean schemas are fine', () => {
    assert.equal(checkSchema(true).ok, true)
    assert.equal(checkSchema(false).ok, true)
  })
  test('dialect is required unless disabled', () => {
    assert.deepEqual(codes(checkSchema({ type: 'string' })), ['schema_bad_dialect'])
    assert.deepEqual(codes(checkSchema({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'string' })), ['schema_bad_dialect'])
    assert.equal(checkSchema({ type: 'string' }, { requireDialect: false }).ok, true)
  })
  test('unsupported keywords are explicit errors, never silently ignored', () => {
    for (const kw of UNSUPPORTED_KEYWORDS) {
      const r = checkSchema({ $schema: D, [kw]: {} })
      assert.deepEqual(codes(r), ['schema_unknown_keyword'], kw)
      assert.equal(r.errors[0].params.keyword, kw)
    }
    assert.deepEqual(codes(checkSchema({ $schema: D, typo: 1 })), ['schema_unknown_keyword'])
  })
  test('supported keyword list contains the brief keywords', () => {
    for (const kw of ['type', 'const', 'enum', 'required', 'additionalProperties', 'format', 'minimum', 'maximum', 'minLength', 'maxLength', 'oneOf', 'anyOf', '$ref', '$anchor', '$defs', 'allOf', 'not', 'if', 'then', 'else']) {
      assert.ok(SUPPORTED_KEYWORDS.includes(kw), kw)
    }
  })
  const bad = [
    ['type not a JSON type', { type: 'str' }],
    ['duplicate types', { type: ['string', 'string'] }],
    ['empty type list', { type: [] }],
    ['minLength negative', { minLength: -1 }],
    ['maxItems fractional', { maxItems: 1.5 }],
    ['minimum not number', { minimum: '1' }],
    ['multipleOf zero', { multipleOf: 0 }],
    ['required not unique', { required: ['a', 'a'] }],
    ['required not strings', { required: [1] }],
    ['enum empty', { enum: [] }],
    ['enum not array', { enum: 'a' }],
    ['properties not object', { properties: [] }],
    ['allOf empty', { allOf: [] }],
    ['anyOf not array', { anyOf: {} }],
    ['subschema is a number', { not: 5 }],
    ['invalid pattern', { pattern: '[' }],
    ['invalid patternProperties key', { patternProperties: { '(': true } }],
    ['bad anchor name', { $anchor: '1bad' }],
    ['unknown format', { format: 'telepathy' }],
    ['uniqueItems not boolean', { uniqueItems: 'yes' }],
    ['dependentRequired bad', { dependentRequired: { a: 'b' } }],
    ['minLength > maxLength', { minLength: 3, maxLength: 1 }],
    ['minItems > maxItems', { minItems: 3, maxItems: 1 }],
    ['minimum > maximum', { minimum: 3, maximum: 1 }],
    ['then without if', { then: true }],
    ['minContains without contains', { minContains: 1 }],
    ['nested $schema', { properties: { a: { $schema: 'x' } } }],
    ['$ref not string', { $ref: 1 }],
  ]
  for (const [label, schema] of bad) {
    test(`rejects: ${label}`, () => {
      const r = checkSchema({ $schema: D, ...schema })
      assert.equal(r.ok, false, label)
      assert.ok(r.errors.every((e) => e.code === 'schema_invalid' || e.code === 'schema_unknown_keyword'), JSON.stringify(r.errors))
      assert.ok(r.errors[0].schemaPath.startsWith('#'))
    })
  }
  test('reports the pointer of the offending keyword', () => {
    const r = checkSchema({ $schema: D, properties: { 'a/b': { minLength: -1 } } })
    assert.equal(r.errors[0].schemaPath, '#/properties/a~1b/minLength')
  })
  test('non-object root and cyclic schema graphs do not throw', () => {
    assert.equal(checkSchema(null).ok, false)
    assert.equal(checkSchema([]).ok, false)
    const cyc = { $schema: D, properties: {} }
    cyc.properties.self = cyc
    assert.doesNotThrow(() => checkSchema(cyc))
  })
  test('maxErrors caps output', () => {
    const r = checkSchema({ $schema: D, a: 1, b: 2, c: 3, d: 4 }, { maxErrors: 2 })
    assert.equal(r.errors.length, 2)
  })
})

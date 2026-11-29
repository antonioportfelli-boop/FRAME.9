import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { codePointLength, createValidator, isMultipleOf, validateOnce } from '../src/validator.mjs'

const codes = (r) => r.errors.map((e) => e.code)
const check = (schema, value) => validateOnce(schema, value)

describe('type', () => {
  test('single types', () => {
    assert.equal(check({ type: 'string' }, 'x').valid, true)
    assert.equal(check({ type: 'null' }, null).valid, true)
    assert.equal(check({ type: 'boolean' }, false).valid, true)
    assert.equal(check({ type: 'object' }, {}).valid, true)
    assert.equal(check({ type: 'array' }, []).valid, true)
    assert.deepEqual(codes(check({ type: 'string' }, 1)), ['type_mismatch'])
    assert.deepEqual(codes(check({ type: 'object' }, [])), ['type_mismatch'])
    assert.deepEqual(codes(check({ type: 'array' }, {})), ['type_mismatch'])
    assert.deepEqual(codes(check({ type: 'null' }, 0)), ['type_mismatch'])
  })
  test('integer vs number', () => {
    assert.equal(check({ type: 'integer' }, 3).valid, true)
    assert.equal(check({ type: 'integer' }, 3.0).valid, true)
    assert.deepEqual(codes(check({ type: 'integer' }, 3.5)), ['type_mismatch'])
    assert.equal(check({ type: 'number' }, 3).valid, true)
    assert.equal(check({ type: 'number' }, 3.5).valid, true)
  })
  test('type arrays', () => {
    const s = { type: ['string', 'null'] }
    assert.equal(check(s, null).valid, true)
    assert.equal(check(s, 'a').valid, true)
    const r = check(s, 1)
    assert.deepEqual(codes(r), ['type_mismatch'])
    assert.deepEqual(r.errors[0].params.expected, ['string', 'null'])
    assert.equal(r.errors[0].params.found, 'integer')
  })
})

describe('const and enum', () => {
  test('const uses deep JSON equality', () => {
    assert.equal(check({ const: { a: [1, { b: 2 }] } }, { a: [1, { b: 2 }] }).valid, true)
    assert.deepEqual(codes(check({ const: { a: 1 } }, { a: 1, b: 2 })), ['const_mismatch'])
    assert.deepEqual(codes(check({ const: [1, 2] }, [2, 1])), ['const_mismatch'])
    assert.equal(check({ const: null }, null).valid, true)
    assert.deepEqual(codes(check({ const: false }, 0)), ['const_mismatch'])
  })
  test('const key order does not matter', () => {
    assert.equal(check({ const: { a: 1, b: 2 } }, { b: 2, a: 1 }).valid, true)
  })
  test('enum', () => {
    const s = { enum: ['ok', 1, null, { x: 1 }] }
    for (const v of ['ok', 1, null, { x: 1 }]) assert.equal(check(s, v).valid, true)
    assert.deepEqual(codes(check(s, 'OK')), ['enum_mismatch'])
    assert.deepEqual(codes(check(s, { x: 2 })), ['enum_mismatch'])
  })
})

describe('boolean schemas', () => {
  test('true accepts, false rejects', () => {
    assert.equal(check(true, { anything: 1 }).valid, true)
    assert.deepEqual(codes(check(false, 1)), ['false_schema'])
    assert.deepEqual(codes(check({ properties: { a: false } }, { a: 1 })), ['false_schema'])
    assert.equal(check({ properties: { a: false } }, {}).valid, true)
  })
})

describe('numbers', () => {
  test('minimum / maximum inclusive', () => {
    assert.equal(check({ minimum: 1, maximum: 3 }, 1).valid, true)
    assert.equal(check({ minimum: 1, maximum: 3 }, 3).valid, true)
    assert.deepEqual(codes(check({ minimum: 1 }, 0)), ['number_too_small'])
    assert.deepEqual(codes(check({ maximum: 1 }, 2)), ['number_too_large'])
  })
  test('exclusive bounds', () => {
    assert.deepEqual(codes(check({ exclusiveMinimum: 1 }, 1)), ['number_exclusive_min'])
    assert.deepEqual(codes(check({ exclusiveMaximum: 1 }, 1)), ['number_exclusive_max'])
    assert.equal(check({ exclusiveMinimum: 1, exclusiveMaximum: 2 }, 1.5).valid, true)
  })
  test('multipleOf with floats', () => {
    assert.equal(check({ multipleOf: 0.1 }, 0.3).valid, true)
    assert.equal(check({ multipleOf: 0.01 }, 19.99).valid, true)
    assert.deepEqual(codes(check({ multipleOf: 3 }, 10)), ['multiple_of'])
    assert.equal(isMultipleOf(1e308, 1e-308), false)
    assert.equal(isMultipleOf(10, 2.5), true)
  })
  test('number keywords ignore non-numbers', () => {
    assert.equal(check({ minimum: 5 }, 'abc').valid, true)
    assert.equal(check({ multipleOf: 2 }, null).valid, true)
  })
})

describe('strings', () => {
  test('length counts code points, not UTF-16 units', () => {
    assert.equal(codePointLength('\u{1F680}'), 1)
    assert.equal(codePointLength('ab\u{1F680}c'), 4)
    assert.equal(check({ maxLength: 1 }, '\u{1F680}').valid, true)
    assert.deepEqual(codes(check({ minLength: 2 }, '\u{1F680}')), ['string_too_short'])
    assert.deepEqual(codes(check({ maxLength: 2 }, 'abc')), ['string_too_long'])
  })
  test('pattern is unanchored ECMA-262 with u flag', () => {
    assert.equal(check({ pattern: 'b' }, 'abc').valid, true)
    assert.deepEqual(codes(check({ pattern: '^b' }, 'abc')), ['pattern_mismatch'])
    assert.equal(check({ pattern: '^\\p{L}+$' }, 'K\u00fcnnapuu').valid, true)
  })
  test('invalid pattern is a schema error, not a throw', () => {
    const r = check({ pattern: '(' }, 'x')
    assert.equal(r.valid, false)
    assert.deepEqual(codes(r), ['schema_invalid'])
  })
  test('format assertion and unknown formats', () => {
    assert.equal(check({ format: 'uuid' }, '1082c1a5-9e71-43ca-a70d-cf4c1c30c942').valid, true)
    assert.deepEqual(codes(check({ format: 'uuid' }, 'nope')), ['format_invalid'])
    assert.deepEqual(codes(check({ format: 'telepathy' }, 'x')), ['format_unknown'])
    const v = createValidator({ unknownFormat: 'ignore' })
    assert.equal(v.validate({ format: 'telepathy' }, 'x').valid, true)
  })
  test('format applies only to strings', () => {
    assert.equal(check({ format: 'uuid' }, 7).valid, true)
  })
  test('custom formats can be injected', () => {
    const v = createValidator({ formats: { even: (s) => s.length % 2 === 0 } })
    assert.equal(v.validate({ format: 'even' }, 'ab').valid, true)
    assert.deepEqual(codes(v.validate({ format: 'even' }, 'abc')), ['format_invalid'])
  })
  test('a throwing custom format is contained', () => {
    const v = createValidator({
      formats: {
        boom: () => {
          throw new Error('x')
        },
      },
    })
    assert.deepEqual(codes(v.validate({ format: 'boom' }, 'a')), ['format_invalid'])
  })
})

describe('arrays', () => {
  test('min/max items', () => {
    assert.deepEqual(codes(check({ minItems: 1 }, [])), ['array_too_short'])
    assert.deepEqual(codes(check({ maxItems: 1 }, [1, 2])), ['array_too_long'])
  })
  test('uniqueItems uses structural equality', () => {
    assert.equal(check({ uniqueItems: true }, [1, '1', { a: 1 }, { a: 2 }]).valid, true)
    const r = check({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }])
    assert.deepEqual(codes(r), ['items_not_unique'])
    assert.deepEqual(r.errors[0].params.indices, [0, 1])
    assert.equal(check({ uniqueItems: false }, [1, 1]).valid, true)
  })
  test('items applies to every element with indexed paths', () => {
    const r = check({ items: { type: 'integer' } }, [1, 'x', 3, null])
    assert.deepEqual(r.errors.map((e) => e.instancePath), ['/1', '/3'])
  })
  test('prefixItems then items', () => {
    const s = { prefixItems: [{ const: 'h' }, { type: 'integer' }], items: { type: 'string' } }
    assert.equal(check(s, ['h', 1, 'a', 'b']).valid, true)
    assert.deepEqual(codes(check(s, ['h', 'x'])), ['type_mismatch'])
    assert.deepEqual(check(s, ['h', 1, 2]).errors[0].instancePath, '/2')
  })
  test('items false closes the tuple', () => {
    const s = { prefixItems: [true], items: false }
    assert.equal(check(s, [1]).valid, true)
    assert.deepEqual(codes(check(s, [1, 2])), ['additional_item'])
  })
  test('contains with min/maxContains', () => {
    const s = { contains: { const: 1 } }
    assert.equal(check(s, [0, 1]).valid, true)
    assert.deepEqual(codes(check(s, [0, 2])), ['contains_missing'])
    assert.equal(check({ contains: { const: 1 }, minContains: 2 }, [1, 1, 0]).valid, true)
    assert.deepEqual(codes(check({ contains: { const: 1 }, maxContains: 1 }, [1, 1])), ['contains_too_many'])
    assert.equal(check({ contains: { const: 1 }, minContains: 0 }, []).valid, true)
  })
})

describe('objects', () => {
  test('required reports a pointer to the missing key', () => {
    const r = check({ required: ['a', 'b/c'] }, {})
    assert.deepEqual(codes(r), ['required_missing', 'required_missing'])
    assert.deepEqual(r.errors.map((e) => e.instancePath), ['/a', '/b~1c'])
  })
  test('required ignores inherited properties', () => {
    const inherited = Object.create({ a: 1 })
    // Object.create with a prototype is not plain JSON; the inspector rejects it first.
    assert.deepEqual(codes(check({ required: ['a'] }, inherited)), ['non_json_value'])
  })
  test('properties + additionalProperties false', () => {
    const s = { properties: { a: { type: 'integer' } }, additionalProperties: false }
    assert.equal(check(s, { a: 1 }).valid, true)
    const r = check(s, { a: 1, b: 2, c: 3 })
    assert.deepEqual(r.errors.map((e) => [e.code, e.instancePath]), [
      ['additional_property', '/b'],
      ['additional_property', '/c'],
    ])
  })
  test('additionalProperties schema', () => {
    const s = { properties: { a: true }, additionalProperties: { type: 'string' } }
    assert.equal(check(s, { a: 1, b: 'x' }).valid, true)
    assert.deepEqual(codes(check(s, { b: 1 })), ['type_mismatch'])
  })
  test('patternProperties counts as matched for additionalProperties', () => {
    const s = { patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false }
    assert.equal(check(s, { 'x-a': 'v' }).valid, true)
    assert.deepEqual(codes(check(s, { 'x-a': 1 })), ['type_mismatch'])
    assert.deepEqual(codes(check(s, { y: 'v' })), ['additional_property'])
  })
  test('a key may match both properties and patternProperties', () => {
    const s = { properties: { xa: { minLength: 2 } }, patternProperties: { '^x': { maxLength: 3 } } }
    assert.equal(check(s, { xa: 'abc' }).valid, true)
    assert.deepEqual(codes(check(s, { xa: 'abcd' })), ['string_too_long'])
    assert.deepEqual(codes(check(s, { xa: 'a' })), ['string_too_short'])
  })
  test('propertyNames', () => {
    const s = { propertyNames: { pattern: '^[a-z]+$' } }
    assert.equal(check(s, { abc: 1 }).valid, true)
    const r = check(s, { aB: 1 })
    assert.deepEqual(codes(r), ['property_name_invalid'])
    assert.equal(r.errors[0].params.cause, 'pattern_mismatch')
    assert.equal(r.errors[0].instancePath, '/aB')
  })
  test('min/max properties', () => {
    assert.deepEqual(codes(check({ minProperties: 1 }, {})), ['object_too_few_properties'])
    assert.deepEqual(codes(check({ maxProperties: 1 }, { a: 1, b: 2 })), ['object_too_many_properties'])
  })
  test('dependentRequired', () => {
    const s = { dependentRequired: { card: ['cvc', 'expiry'] } }
    assert.equal(check(s, {}).valid, true)
    assert.equal(check(s, { card: 1, cvc: 1, expiry: 1 }).valid, true)
    const r = check(s, { card: 1, cvc: 1 })
    assert.deepEqual(codes(r), ['dependent_required'])
    assert.equal(r.errors[0].params.because, 'card')
  })
  test('dependentSchemas', () => {
    const s = { dependentSchemas: { ref: { required: ['repo'] } } }
    assert.equal(check(s, { repo: 'a/b', ref: 'x' }).valid, true)
    assert.deepEqual(codes(check(s, { ref: 'x' })), ['required_missing'])
  })
  test('property names with pointer metacharacters are escaped in paths', () => {
    const r = check({ properties: { 'a/b~c': { type: 'string' } } }, { 'a/b~c': 1 })
    assert.equal(r.errors[0].instancePath, '/a~1b~0c')
    assert.match(r.errors[0].schemaPath, /#\/properties\/a~1b~0c\/type$/)
  })
})

describe('applicators', () => {
  test('allOf reports inner errors and a wrapper', () => {
    const r = check({ allOf: [{ type: 'integer' }, { minimum: 5 }] }, 3)
    assert.deepEqual(codes(r), ['number_too_small', 'all_of_failed'])
    assert.deepEqual(r.errors[1].params.failed, [1])
  })
  test('anyOf passes on first match and summarises branches on failure', () => {
    const s = { anyOf: [{ type: 'string' }, { type: 'integer', minimum: 10 }] }
    assert.equal(check(s, 'x').valid, true)
    assert.equal(check(s, 11).valid, true)
    const r = check(s, 5)
    assert.deepEqual(codes(r), ['any_of_none'])
    assert.equal(r.errors[0].params.branches.length, 2)
    assert.equal(r.errors[0].params.branches[1][0].code, 'number_too_small')
  })
  test('oneOf exactly one', () => {
    const s = { oneOf: [{ type: 'integer' }, { minimum: 2 }] }
    assert.equal(check(s, 1).valid, true)
    assert.equal(check(s, 2.5).valid, true)
    const multi = check(s, 3)
    assert.deepEqual(codes(multi), ['one_of_multiple'])
    assert.deepEqual(multi.errors[0].params.matched, [0, 1])
    assert.deepEqual(codes(check(s, 1.5)), ['one_of_none'])
  })
  test('not', () => {
    assert.equal(check({ not: { type: 'null' } }, 1).valid, true)
    assert.deepEqual(codes(check({ not: { type: 'null' } }, null)), ['not_failed'])
  })
  test('if / then / else', () => {
    const s = {
      if: { properties: { kind: { const: 'a' } } },
      then: { required: ['x'] },
      else: { required: ['y'] },
    }
    assert.equal(check(s, { kind: 'a', x: 1 }).valid, true)
    assert.equal(check(s, { kind: 'b', y: 1 }).valid, true)
    assert.deepEqual(codes(check(s, { kind: 'a' })), ['required_missing', 'if_then_failed'])
    assert.deepEqual(codes(check(s, { kind: 'b' })), ['required_missing', 'if_else_failed'])
  })
  test('if without then/else is a no-op', () => {
    assert.equal(check({ if: { const: 1 } }, 2).valid, true)
  })
  test('errors from if are never reported', () => {
    const r = check({ if: { type: 'string', minLength: 99 }, then: false }, 'short')
    assert.equal(r.valid, true)
  })
})

describe('error records', () => {
  test('are frozen and carry a message', () => {
    const r = check({ type: 'string' }, 1)
    assert.ok(Object.isFrozen(r))
    assert.ok(Object.isFrozen(r.errors))
    assert.ok(Object.isFrozen(r.errors[0]))
    assert.equal(typeof r.errors[0].message, 'string')
    assert.equal(r.errors[0].keyword, 'type')
  })
  test('maxErrors caps the list but keeps validity', () => {
    const s = { items: { type: 'string' } }
    const v = createValidator({ limits: { maxErrors: 3 } })
    const r = v.validate(s, [1, 2, 3, 4, 5, 6])
    assert.equal(r.valid, false)
    assert.equal(r.errors.length, 3)
    assert.equal(createValidator().validate(s, [1, 2, 3, 4, 5, 6], { maxErrors: 2 }).errors.length, 2)
  })
  test('error paths never include instance values', () => {
    const r = check({ properties: { a: { const: 'x' } } }, { a: 'very-private-value' })
    assert.ok(!JSON.stringify(r.errors).includes('very-private-value'))
  })
  test('stats report steps and nodes', () => {
    const r = check({ items: true }, [1, 2, 3])
    assert.equal(r.stats.nodes, 4)
    assert.ok(r.stats.steps >= 4)
  })
})

describe('resource limits', () => {
  test('step budget fails closed', () => {
    const v = createValidator({ stepBudget: 10 })
    const r = v.validate({ items: { type: 'integer' } }, Array.from({ length: 50 }, (_, i) => i))
    assert.equal(r.valid, false)
    assert.deepEqual(codes(r), ['budget_exceeded'])
  })
  test('exponential anyOf nesting is bounded by the budget', () => {
    let s = { type: 'integer' }
    for (let i = 0; i < 20; i++) s = { anyOf: [{ allOf: [s, { minimum: 1e9 }] }, { allOf: [s, { minimum: 1e9 }] }] }
    const v = createValidator({ stepBudget: 50_000 })
    const r = v.validate(s, 1)
    assert.equal(r.valid, false)
    assert.deepEqual(codes(r), ['budget_exceeded'])
  })
  test('non-object schema is a schema error', () => {
    assert.deepEqual(codes(check(42, 1)), ['schema_invalid'])
    assert.deepEqual(codes(check({ properties: { a: 'string' } }, { a: 1 })), ['schema_invalid'])
  })
})

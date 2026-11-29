import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema, exampleFor, validate } from '../src/json-schema.mjs'
import { createPrng } from '../src/prng.mjs'
import { ALL_TOOLS } from '../fixtures/tools.fixtures.mjs'

test('fixture tool schemas are well formed', () => {
  for (const t of ALL_TOOLS) assert.deepEqual(checkSchema(t.function.parameters), [], t.function.name)
})

test('checkSchema rejects $ref, definitions and unknown keywords', () => {
  const msgs = checkSchema({ type: 'object', $ref: 'http://x', definitions: {}, foo: 1 }).map((p) => p.message).join('|')
  assert.match(msgs, /references/)
  assert.match(msgs, /unsupported keyword foo/)
})

test('checkSchema catches bad types, required, enum and bounds', () => {
  assert.ok(checkSchema({ type: 'map' }).length > 0)
  assert.ok(checkSchema({ type: [] }).length > 0)
  assert.ok(checkSchema({ type: 'object', properties: { a: {} }, required: ['b'] }).length > 0)
  assert.ok(checkSchema({ required: 'a' }).length > 0)
  assert.ok(checkSchema({ enum: [] }).length > 0)
  assert.ok(checkSchema({ minimum: '1' }).length > 0)
  assert.ok(checkSchema({ minLength: -1 }).length > 0)
  assert.ok(checkSchema({ anyOf: [] }).length > 0)
  assert.ok(checkSchema('nope').length > 0)
})

test('checkSchema rejects invalid and oversized patterns', () => {
  assert.ok(checkSchema({ type: 'string', pattern: '(' }).length > 0)
  assert.ok(checkSchema({ type: 'string', pattern: 'a'.repeat(300) }).length > 0)
  assert.deepEqual(checkSchema({ type: 'string', pattern: '^[a-z]+$' }), [])
})

test('checkSchema limits nesting depth', () => {
  let s = { type: 'string' }
  for (let i = 0; i < 20; i += 1) s = { type: 'object', properties: { x: s } }
  assert.ok(checkSchema(s).some((p) => /too deep/.test(p.message)))
})

test('validate: types, required, additionalProperties', () => {
  const schema = ALL_TOOLS[0].function.parameters
  assert.deepEqual(validate(schema, { city: 'Tartu', unit: 'celsius' }), [])
  assert.ok(validate(schema, { city: 'Tartu' }).some((e) => e.path === '$.unit'))
  assert.ok(validate(schema, { city: 'Tartu', unit: 'kelvin' }).length > 0)
  assert.ok(validate(schema, { city: 'Tartu', unit: 'celsius', extra: 1 }).some((e) => /additional/.test(e.message)))
  assert.ok(validate(schema, []).length > 0)
})

test('validate: numbers, integers and exclusive bounds', () => {
  assert.deepEqual(validate({ type: 'integer', minimum: 1, maximum: 3 }, 2), [])
  assert.ok(validate({ type: 'integer' }, 2.5).length > 0)
  assert.deepEqual(validate({ type: 'number' }, 2), [])
  assert.ok(validate({ type: 'number', exclusiveMinimum: 0 }, 0).length > 0)
  assert.ok(validate({ type: 'number', exclusiveMaximum: 1 }, 1).length > 0)
  assert.ok(validate({ type: 'number', maximum: 1 }, 2).length > 0)
})

test('validate: strings count code points and apply patterns', () => {
  assert.deepEqual(validate({ type: 'string', maxLength: 3 }, 'õäö'), [])
  assert.ok(validate({ type: 'string', minLength: 4 }, 'abc').length > 0)
  assert.ok(validate({ type: 'string', pattern: '^\\d+$' }, 'abc').length > 0)
})

test('validate: arrays, uniqueItems and item schemas', () => {
  const s = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2, uniqueItems: true }
  assert.deepEqual(validate(s, ['a']), [])
  assert.ok(validate(s, []).length > 0)
  assert.ok(validate(s, ['a', 'b', 'c']).length > 0)
  assert.ok(validate(s, ['a', 'a']).length > 0)
  assert.ok(validate(s, [1]).some((e) => e.path === '$[0]'))
})

test('validate: anyOf, oneOf, const, enum and nullable', () => {
  assert.deepEqual(validate({ anyOf: [{ type: 'string' }, { type: 'null' }] }, null), [])
  assert.ok(validate({ anyOf: [{ type: 'string' }, { type: 'null' }] }, 1).length > 0)
  assert.ok(validate({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 1).length > 0)
  assert.deepEqual(validate({ const: 'x' }, 'x'), [])
  assert.ok(validate({ const: 'x' }, 'y').length > 0)
  assert.deepEqual(validate({ type: ['string', 'null'] }, null), [])
})

test('validate: additionalProperties schema is applied', () => {
  const s = { type: 'object', additionalProperties: { type: 'integer' } }
  assert.deepEqual(validate(s, { a: 1 }), [])
  assert.ok(validate(s, { a: 'x' }).length > 0)
})

test('exampleFor produces values that validate against the fixture schemas', () => {
  for (let seed = 0; seed < 25; seed += 1) {
    for (const t of ALL_TOOLS) {
      const v = exampleFor(t.function.parameters, createPrng(`example-${seed}`))
      assert.deepEqual(validate(t.function.parameters, v), [], `${t.function.name} seed ${seed}: ${JSON.stringify(v)}`)
    }
  }
})

test('exampleFor is deterministic for a seed', () => {
  const s = ALL_TOOLS[2].function.parameters
  assert.deepEqual(exampleFor(s, createPrng('a')), exampleFor(s, createPrng('a')))
})

test('exampleFor honours formats, const and default', () => {
  const p = createPrng('f')
  assert.equal(exampleFor({ type: 'string', format: 'date' }, p), '2026-11-29')
  assert.equal(exampleFor({ const: 7 }, p), 7)
  assert.equal(exampleFor({ type: 'integer', default: 3 }, p), 3)
  assert.equal(exampleFor(null, p), null)
})

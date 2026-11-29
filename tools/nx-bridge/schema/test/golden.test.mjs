import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ANCHOR_CASES, SUITES } from '../fixtures/index.mjs'
import { ERROR_CODE_LIST } from '../src/error-codes.mjs'
import { validateArtefact } from '../src/index.mjs'
import { SCHEMA_NAMES, pinnedRegistry } from '../src/registry.mjs'

const registry = pinnedRegistry()

for (const suite of SUITES) {
  describe(`golden: ${suite.schema}`, () => {
    for (const c of suite.valid) {
      test(`valid: ${c.name}`, () => {
        const r = registry.validate(suite.schema, c.value)
        assert.equal(r.valid, true, JSON.stringify(r.errors.map((e) => [e.code, e.instancePath, e.schemaPath])))
        const env = validateArtefact(suite.schema, c.value)
        assert.equal(env.status, 'ok')
        assert.equal(env.reason, 'ok')
        assert.equal(env.output.valid, true)
      })
    }
    for (const c of suite.invalid) {
      test(`invalid: ${c.name} -> ${c.codes.join(',')}`, () => {
        const r = registry.validate(suite.schema, c.value)
        assert.equal(r.valid, false)
        const got = r.errors.map((e) => e.code)
        for (const code of c.codes) assert.ok(got.includes(code), `expected ${code}, got ${got.join(',')}`)
        for (const e of r.errors) {
          assert.ok(ERROR_CODE_LIST.includes(e.code), e.code)
          assert.equal(typeof e.instancePath, 'string')
          assert.ok(e.instancePath === '' || e.instancePath.startsWith('/'))
          assert.match(e.schemaPath, /^https:\/\/nx-bridge\.invalid\/schema\/v1\/[a-z-]+\.json#/)
        }
        const env = validateArtefact(suite.schema, c.value)
        assert.equal(env.status, 'reject')
        assert.equal(env.reason, 'malformed_input')
        assert.equal(env.output.valid, false)
        assert.ok(env.output.errorCount >= 1)
      })
    }
  })
}

describe('golden: anchored sub-schemas', () => {
  for (const [i, c] of ANCHOR_CASES.entries()) {
    test(`#${i} ${c.schema} ${c.valid ? 'accepts' : 'rejects'}`, () => {
      const r = registry.validate(c.schema, c.value)
      assert.equal(r.valid, c.valid, JSON.stringify(r.errors.map((e) => [e.code, e.instancePath])))
      if (c.codes) {
        const got = r.errors.map((e) => e.code)
        for (const code of c.codes) assert.ok(got.includes(code), `expected ${code}, got ${got.join(',')}`)
      }
    })
  }
})

describe('golden coverage', () => {
  test('every artefact schema has a golden suite with valid and invalid cases', () => {
    const covered = new Set(SUITES.map((s) => s.schema))
    for (const name of SCHEMA_NAMES.filter((n) => n !== 'common')) {
      assert.ok(covered.has(name), `missing golden suite for ${name}`)
    }
    for (const s of SUITES) {
      assert.ok(s.valid.length >= 3 || s.schema === 'token-state', `${s.schema} needs >= 3 valid cases`)
      assert.ok(s.invalid.length >= 5, `${s.schema} needs >= 5 invalid cases`)
    }
  })
  test('fixture names are unique per suite', () => {
    for (const s of SUITES) {
      const names = [...s.valid, ...s.invalid].map((c) => c.name)
      assert.equal(new Set(names).size, names.length, s.schema)
    }
  })
  test('fixtures are deterministic: validating twice gives identical results', () => {
    for (const s of SUITES) {
      for (const c of [...s.valid, ...s.invalid]) {
        assert.deepEqual(registry.validate(s.schema, c.value), registry.validate(s.schema, c.value))
      }
    }
  })
  test('validation does not mutate fixtures', () => {
    for (const s of SUITES) {
      for (const c of [...s.valid, ...s.invalid]) {
        const before = JSON.stringify(c.value)
        registry.validate(s.schema, c.value)
        assert.equal(JSON.stringify(c.value), before)
      }
    }
  })
  test('the invalid fixtures exercise a broad set of error codes', () => {
    const seen = new Set()
    for (const s of SUITES) for (const c of s.invalid) for (const code of c.codes) seen.add(code)
    for (const c of ANCHOR_CASES) for (const code of c.codes ?? []) seen.add(code)
    for (const code of ['type_mismatch', 'const_mismatch', 'enum_mismatch', 'required_missing', 'additional_property', 'format_invalid', 'pattern_mismatch', 'number_too_small', 'number_too_large', 'string_too_long', 'string_too_short', 'array_too_short', 'items_not_unique', 'any_of_none', 'one_of_none', 'not_failed', 'false_schema', 'property_name_invalid', 'dependent_required', 'object_too_few_properties']) {
      assert.ok(seen.has(code), `no golden invalid fixture covers ${code}`)
    }
  })
})

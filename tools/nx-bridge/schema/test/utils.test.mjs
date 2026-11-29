import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { cloneJson, deepFreeze, firstDuplicate, jsonEqual, jsonTypeOf, stableKey } from '../src/equal.mjs'
import { ERROR_CODES, ERROR_CODE_LIST, HOSTILE_CODES, describeError, isErrorCode, makeError } from '../src/error-codes.mjs'
import { countByCode, formatErrors, groupByPath, primaryErrors, toLogRecord } from '../src/format-errors.mjs'
import { appendPointer, decodeFragment, escapeToken, joinPointer, parsePointer, resolvePointer, unescapeToken } from '../src/pointer.mjs'
import { validateOnce } from '../src/validator.mjs'

describe('JSON pointer', () => {
  test('escape / unescape round-trip', () => {
    for (const t of ['a', 'a/b', 'a~b', '~1', '/~', '']) assert.equal(unescapeToken(escapeToken(t)), t)
    assert.equal(escapeToken('a/b~c'), 'a~1b~0c')
    assert.equal(unescapeToken('~01'), '~1')
  })
  test('parse / join', () => {
    assert.deepEqual(parsePointer(''), [])
    assert.deepEqual(parsePointer('/a/0/b~1c'), ['a', '0', 'b/c'])
    assert.deepEqual(parsePointer('/'), [''])
    assert.equal(parsePointer('a'), null)
    assert.equal(parsePointer('/a~2'), null)
    assert.equal(parsePointer(5), null)
    assert.equal(joinPointer(['a', 'b/c', 0]), '/a/b~1c/0')
    assert.equal(joinPointer([]), '')
    assert.equal(appendPointer('/a', 'x~y'), '/a/x~0y')
  })
  test('resolve follows own properties and array indices only', () => {
    const doc = { a: [{ b: 1 }], 'x/y': 2, '': 3 }
    assert.deepEqual(resolvePointer(doc, '/a/0/b'), { found: true, value: 1 })
    assert.deepEqual(resolvePointer(doc, '/x~1y'), { found: true, value: 2 })
    assert.deepEqual(resolvePointer(doc, '/'), { found: true, value: 3 })
    assert.equal(resolvePointer(doc, '/a/01').found, false)
    assert.equal(resolvePointer(doc, '/a/1').found, false)
    assert.equal(resolvePointer(doc, '/a/-').found, false)
    assert.equal(resolvePointer(doc, '/toString').found, false)
    assert.equal(resolvePointer(doc, '/a/0/b/c').found, false)
    assert.equal(resolvePointer(doc, 'bad').found, false)
  })
  test('decodeFragment', () => {
    assert.equal(decodeFragment('#/a%20b'), '/a b')
    assert.equal(decodeFragment('anchor'), 'anchor')
    assert.equal(decodeFragment('#%E0%A4%A'), '%E0%A4%A')
    assert.equal(decodeFragment(null), '')
  })
})

describe('equality helpers', () => {
  test('jsonEqual', () => {
    assert.ok(jsonEqual({ a: [1, { b: null }] }, { a: [1, { b: null }] }))
    assert.ok(jsonEqual({ a: 1, b: 2 }, { b: 2, a: 1 }))
    assert.ok(!jsonEqual({ a: 1 }, { a: 1, b: undefined }))
    assert.ok(!jsonEqual([1], { 0: 1 }))
    assert.ok(!jsonEqual(1, '1'))
    assert.ok(!jsonEqual(null, {}))
    assert.ok(jsonEqual(Number.NaN, Number.NaN))
  })
  test('stableKey is order-independent and distinguishes types', () => {
    assert.equal(stableKey({ b: 1, a: [2] }), stableKey({ a: [2], b: 1 }))
    assert.notEqual(stableKey(1), stableKey('1'))
    assert.equal(stableKey(-0), stableKey(0))
  })
  test('firstDuplicate', () => {
    assert.deepEqual(firstDuplicate([1, 2, 3, 2]), [1, 3])
    assert.equal(firstDuplicate([1, '1', [1], { 1: 1 }]), null)
  })
  test('jsonTypeOf', () => {
    assert.equal(jsonTypeOf(null), 'null')
    assert.equal(jsonTypeOf([]), 'array')
    assert.equal(jsonTypeOf(1), 'integer')
    assert.equal(jsonTypeOf(1.1), 'number')
    assert.equal(jsonTypeOf('s'), 'string')
  })
  test('deepFreeze and cloneJson', () => {
    const v = deepFreeze({ a: { b: [1, { c: 2 }] } })
    assert.ok(Object.isFrozen(v.a.b[1]))
    const c = cloneJson(v)
    c.a.b[1].c = 3
    assert.equal(v.a.b[1].c, 2)
    const p = cloneJson(JSON.parse('{"__proto__":{"x":1}}'))
    assert.deepEqual(Object.keys(p), ['__proto__'])
    assert.equal(p.x, undefined)
  })
})

describe('error codes', () => {
  test('catalogue is frozen snake_case with messages', () => {
    assert.ok(Object.isFrozen(ERROR_CODES))
    for (const code of ERROR_CODE_LIST) {
      assert.match(code, /^[a-z][a-z0-9_]*$/)
      assert.ok(describeError(code).length > 10)
    }
    for (const code of HOSTILE_CODES) assert.ok(isErrorCode(code), code)
    assert.equal(isErrorCode('toString'), false)
    assert.equal(describeError('nope'), null)
  })
  test('makeError normalises unknown codes', () => {
    const e = makeError('mystery')
    assert.equal(e.code, 'schema_invalid')
    assert.ok(e.message.includes('mystery'))
    assert.ok(Object.isFrozen(e))
    assert.ok(Object.isFrozen(e.params))
  })
  test('every code the validator can emit is catalogued', () => {
    const r = validateOnce({ type: 'string', minLength: 9, allOf: [{ const: 1 }] }, 'x')
    for (const e of r.errors) assert.ok(isErrorCode(e.code), e.code)
  })
})

describe('error formatting', () => {
  const r = validateOnce({ properties: { a: { type: 'string' }, b: { allOf: [{ minimum: 3 }] } }, required: ['c'] }, { a: 1, b: 1 })
  test('formatErrors', () => {
    const text = formatErrors(r.errors)
    assert.match(text, /type_mismatch at \/a/)
    assert.match(text, /required_missing at \/c/)
    assert.equal(formatErrors([]), 'valid')
    assert.match(formatErrors(r.errors, { max: 1 }), /more$/)
  })
  test('countByCode is sorted', () => {
    const counts = countByCode(r.errors)
    assert.deepEqual(Object.keys(counts), [...Object.keys(counts)].sort())
    assert.equal(counts.type_mismatch, 1)
    assert.deepEqual(countByCode(null), {})
  })
  test('groupByPath', () => {
    const groups = groupByPath(r.errors)
    assert.ok(groups.some((g) => g.instancePath === '/b' && g.codes.includes('number_too_small')))
  })
  test('primaryErrors drops wrappers when a specific error exists at the same path', () => {
    const primary = primaryErrors(r.errors)
    assert.ok(!primary.some((e) => e.code === 'all_of_failed'))
    assert.ok(primary.some((e) => e.code === 'number_too_small'))
  })
  test('toLogRecord keeps only code, path, keyword', () => {
    for (const rec of toLogRecord(r.errors)) assert.deepEqual(Object.keys(rec).sort(), ['code', 'keyword', 'path'])
    assert.deepEqual(toLogRecord(undefined), [])
  })
})

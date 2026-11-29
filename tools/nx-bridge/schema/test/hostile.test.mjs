import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LONE_SURROGATE_STRINGS, RAW, VALID_ASTRAL_STRINGS, cyclic, deepArray, deepArrayText, deepObject, deepObjectText, nonJsonValues, protoKeyObject, wideObject } from '../fixtures/hostile.mjs'
import { DEFAULT_LIMITS, hasLoneSurrogate, inspectInstance, normalizeLimits, utf8Length } from '../src/hostile.mjs'
import { validateArtefact, validateRawJson } from '../src/index.mjs'
import { safeParseJson } from '../src/safe-json.mjs'
import { createValidator, validateOnce } from '../src/validator.mjs'

const codes = (r) => r.errors.map((e) => e.code)

describe('prototype keys', () => {
  test('JSON.parse("__proto__") yields an own key that the inspector flags', () => {
    const v = protoKeyObject()
    const r = inspectInstance(v)
    assert.equal(r.ok, false)
    assert.deepEqual(codes(r), ['prototype_key'])
    assert.equal(r.errors[0].instancePath, '/__proto__')
    assert.equal({}.polluted, undefined)
  })
  test('constructor/prototype keys are flagged at any depth', () => {
    const r = inspectInstance(JSON.parse(RAW.constructorKey))
    assert.deepEqual(codes(r), ['prototype_key', 'prototype_key'])
    const nested = inspectInstance(JSON.parse(RAW.nestedProto))
    assert.equal(nested.errors[0].instancePath, '/payload/x/__proto__')
  })
  test('validation never pollutes Object.prototype', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort()
    validateOnce({ additionalProperties: { type: 'object' } }, protoKeyObject())
    safeParseJson(RAW.protoKey)
    validateRawJson('envelope', RAW.nestedProto)
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before)
    assert.equal({}.polluted, undefined)
    assert.equal({}.isAdmin, undefined)
  })
  test('safe JSON keeps __proto__ as an own enumerable data key', () => {
    const parsed = safeParseJson(RAW.protoKey)
    assert.equal(parsed.ok, true)
    assert.deepEqual(Object.keys(parsed.value), ['__proto__', 'a'])
    assert.equal(Object.getPrototypeOf(parsed.value), Object.prototype)
    assert.equal(parsed.value.polluted, undefined)
  })
  test('public API fails closed on prototype keys', () => {
    const env = validateArtefact('receipt', protoKeyObject())
    assert.equal(env.status, 'fail_closed')
    assert.equal(env.reason, 'hostile_input')
    assert.equal(env.output, null)
  })
})

describe('lone surrogates', () => {
  test('detector', () => {
    for (const s of LONE_SURROGATE_STRINGS) assert.equal(hasLoneSurrogate(s), true, JSON.stringify(s))
    for (const s of VALID_ASTRAL_STRINGS) assert.equal(hasLoneSurrogate(s), false, JSON.stringify(s))
    assert.equal(hasLoneSurrogate(''), false)
    assert.equal(hasLoneSurrogate(5), false)
  })
  test('in values and in keys', () => {
    assert.deepEqual(codes(inspectInstance({ s: '\ud800' })), ['lone_surrogate'])
    const r = inspectInstance({ ['k\udc00']: 1 })
    assert.deepEqual(codes(r), ['lone_surrogate'])
    assert.equal(r.errors[0].params.inKey, true)
  })
  test('escaped lone surrogates are rejected by the strict reader', () => {
    for (const raw of [RAW.loneHighEscape, RAW.loneLowEscape, RAW.reversedPairEscape, RAW.loneSurrogateKey]) {
      const r = safeParseJson(raw)
      assert.equal(r.ok, false, raw)
      assert.deepEqual(codes(r), ['lone_surrogate'], raw)
    }
    const ok = safeParseJson(RAW.validPairEscape)
    assert.equal(ok.ok, true)
    assert.equal(ok.value.s, '\u{1F600}')
  })
  test('raw-JSON API fails closed', () => {
    const env = validateRawJson('envelope', RAW.loneHighEscape)
    assert.equal(env.status, 'fail_closed')
    assert.equal(env.reason, 'hostile_input')
  })
})

describe('huge nesting', () => {
  test('inspector is iterative: 100k-deep arrays do not overflow the stack', () => {
    const r = inspectInstance(deepArray(100_000))
    assert.equal(r.ok, false)
    assert.deepEqual(codes(r), ['depth_exceeded'])
    assert.equal(r.aborted, true)
  })
  test('deep objects hit the same limit with a precise path prefix', () => {
    const r = inspectInstance(deepObject(DEFAULT_LIMITS.maxDepth + 5))
    assert.deepEqual(codes(r), ['depth_exceeded'])
    assert.ok(r.errors[0].instancePath.startsWith('/a/a/a'))
  })
  test('nesting at exactly the limit is accepted', () => {
    assert.equal(inspectInstance(deepArray(DEFAULT_LIMITS.maxDepth)).ok, true)
    assert.equal(inspectInstance(deepArray(DEFAULT_LIMITS.maxDepth + 1)).ok, false)
  })
  test('strict reader bounds depth without recursion', () => {
    for (const text of [deepArrayText(200_000), deepObjectText(50_000)]) {
      const r = safeParseJson(text)
      assert.equal(r.ok, false)
      assert.deepEqual(codes(r), ['depth_exceeded'])
    }
  })
  test('JSON.parse of deep text then validate fails closed via the API', () => {
    const env = validateArtefact('envelope', JSON.parse(deepArrayText(10_000)))
    assert.equal(env.status, 'fail_closed')
    assert.equal(env.reason, 'hostile_input')
  })
  test('validator respects a lower configured depth', () => {
    const v = createValidator({ limits: { maxDepth: 3 } })
    assert.deepEqual(codes(v.validate(true, deepArray(5))), ['depth_exceeded'])
    assert.equal(v.validate(true, deepArray(3)).valid, true)
  })
})

describe('size and node limits', () => {
  test('node limit', () => {
    const r = inspectInstance(wideObject(50), { maxNodes: 10 })
    assert.deepEqual(codes(r), ['node_limit_exceeded'])
  })
  test('string byte limit counts UTF-8 bytes', () => {
    assert.equal(utf8Length('\u{1F680}'), 4)
    assert.equal(utf8Length('\u00e9'), 2)
    assert.equal(utf8Length('\u4e2d'), 3)
    assert.equal(utf8Length('\ud800'), 3)
    const r = inspectInstance({ s: '\u4e2d'.repeat(4) }, { maxStringBytes: 10 })
    assert.deepEqual(codes(r), ['string_limit_exceeded'])
  })
  test('reader length limit', () => {
    const r = safeParseJson('"' + 'a'.repeat(100) + '"', { maxLength: 50 })
    assert.deepEqual(codes(r), ['json_too_large'])
  })
  test('invalid limit values fall back to defaults', () => {
    const lim = normalizeLimits({ maxDepth: -1, maxNodes: 'x', maxErrors: 2.5, maxStringBytes: 9 })
    assert.equal(lim.maxDepth, DEFAULT_LIMITS.maxDepth)
    assert.equal(lim.maxNodes, DEFAULT_LIMITS.maxNodes)
    assert.equal(lim.maxErrors, DEFAULT_LIMITS.maxErrors)
    assert.equal(lim.maxStringBytes, 9)
    assert.ok(Object.isFrozen(lim))
  })
})

describe('non-JSON values', () => {
  for (const [label, value] of nonJsonValues()) {
    test(`${label} is rejected`, () => {
      const r = inspectInstance(value)
      assert.equal(r.ok, false, label)
      assert.ok(codes(r).includes('non_json_value'), `${label}: ${codes(r)}`)
    })
  }
  test('cycles are detected, shared (acyclic) references are not', () => {
    assert.deepEqual(codes(inspectInstance(cyclic())), ['cycle_detected'])
    const shared = { x: 1 }
    assert.equal(inspectInstance({ a: shared, b: shared, c: [shared, shared] }).ok, true)
  })
  test('null-prototype objects are acceptable JSON data', () => {
    const o = Object.create(null)
    o.a = 1
    assert.equal(inspectInstance(o).ok, true)
  })
  test('the inspector does not invoke getters', () => {
    let calls = 0
    const o = {}
    Object.defineProperty(o, 'g', {
      enumerable: true,
      get() {
        calls++
        return 1
      },
    })
    inspectInstance(o)
    assert.equal(calls, 0)
  })
})

describe('strict JSON reader', () => {
  test('duplicate keys are an error at the duplicate path', () => {
    const r = safeParseJson(RAW.duplicateKey)
    assert.deepEqual(codes(r), ['json_duplicate_key'])
    assert.equal(r.errors[0].instancePath, '/status')
    assert.equal(safeParseJson(RAW.nestedDuplicate).errors[0].instancePath, '/a/b')
  })
  test('the same key in sibling objects is fine', () => {
    assert.equal(safeParseJson('[{"a":1},{"a":2}]').ok, true)
  })
  for (const key of ['trailingComma', 'singleQuotes', 'nanLiteral', 'controlChar', 'trailingGarbage', 'hugeExponent', 'empty', 'whitespaceOnly']) {
    test(`syntax: ${key}`, () => {
      const r = safeParseJson(RAW[key])
      assert.equal(r.ok, false)
      assert.deepEqual(codes(r), ['json_syntax'])
      assert.equal(typeof r.errors[0].params.offset, 'number')
    })
  }
  test('round-trips ordinary JSON exactly like JSON.parse', () => {
    const samples = ['null', 'true', '0', '-0.5e-3', '"a\\n\\t\\"\\\\\\/b"', '[]', '{}', '[1,[2,[3]],{"a":{"b":[null,false]}}]', ' { "k" : "v" , "n" : [ 1 , 2 ] } ', '"\\u00e9\\u4e2d"']
    for (const s of samples) assert.deepEqual(safeParseJson(s).value, JSON.parse(s), s)
  })
  test('non-string input', () => {
    assert.deepEqual(codes(safeParseJson(Buffer.from('{}'))), ['json_not_string'])
    assert.deepEqual(codes(safeParseJson(undefined)), ['json_not_string'])
  })
  test('results are frozen', () => {
    const r = safeParseJson('{"a":1}')
    assert.ok(Object.isFrozen(r))
    assert.ok(Object.isFrozen(r.errors))
  })
})

describe('hostile input never throws through the public API', () => {
  const inputs = [protoKeyObject(), cyclic(), deepArray(100_000), ...nonJsonValues().map(([, v]) => v), { s: '\ud800' }, undefined, Symbol('x'), () => 1, 10n]
  for (const [i, input] of inputs.entries()) {
    test(`input #${i}`, () => {
      let env
      assert.doesNotThrow(() => {
        env = validateArtefact('envelope', input)
      })
      assert.equal(env.operational, false)
      assert.notEqual(env.status, 'ok')
      assert.ok(Object.isFrozen(env))
    })
  }
})

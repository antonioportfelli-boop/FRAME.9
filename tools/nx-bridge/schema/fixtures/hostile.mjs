/**
 * Hostile inputs. Each generator returns a fresh value so tests can prove the
 * validator neither mutates nor is mutated by them.
 */

export const RAW = Object.freeze({
  protoKey: '{"__proto__":{"polluted":true},"a":1}',
  constructorKey: '{"constructor":{"prototype":{"polluted":true}}}',
  nestedProto: '{"payload":{"x":{"__proto__":{"isAdmin":true}}}}',
  duplicateKey: '{"status":"ok","status":"fail_closed"}',
  nestedDuplicate: '{"a":{"b":1,"b":2}}',
  loneHighEscape: '{"s":"\\ud800"}',
  loneLowEscape: '{"s":"\\udc00x"}',
  reversedPairEscape: '{"s":"\\udc00\\ud800"}',
  loneSurrogateKey: '{"\\ud83d":1}',
  validPairEscape: '{"s":"\\ud83d\\ude00"}',
  trailingComma: '{"a":1,}',
  singleQuotes: "{'a':1}",
  nanLiteral: '{"a":NaN}',
  controlChar: '{"a":"x\u0001y"}',
  trailingGarbage: '{"a":1} {"b":2}',
  hugeExponent: '{"a":1e400}',
  empty: '',
  whitespaceOnly: '   ',
})

export function deepArrayText(depth) {
  return '['.repeat(depth) + ']'.repeat(depth)
}

export function deepObjectText(depth) {
  return '{"a":'.repeat(depth) + 'null' + '}'.repeat(depth)
}

export function deepArray(depth) {
  let v = []
  for (let i = 0; i < depth; i++) v = [v]
  return v
}

export function deepObject(depth) {
  let v = null
  for (let i = 0; i < depth; i++) v = { a: v }
  return v
}

export function protoKeyObject() {
  return JSON.parse(RAW.protoKey)
}

export function cyclic() {
  const a = { name: 'a' }
  const b = { name: 'b', a }
  a.b = b
  return a
}

export function wideObject(n) {
  const o = {}
  for (let i = 0; i < n; i++) o[`k${i}`] = i
  return o
}

class Exotic {
  constructor() {
    this.x = 1
  }
}

/** Values that are not representable as JSON, with the error code they must raise. */
export function nonJsonValues() {
  const withGetter = {}
  Object.defineProperty(withGetter, 'g', { enumerable: true, get: () => 1 })
  const withSymbol = { a: 1 }
  withSymbol[Symbol('s')] = 1
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3]
  return [
    ['function', { f: () => 1 }],
    ['undefined', { u: undefined }],
    ['NaN', { n: Number.NaN }],
    ['Infinity', { n: Number.POSITIVE_INFINITY }],
    ['BigInt', { n: 10n }],
    ['symbol value', { s: Symbol('x') }],
    ['symbol key', withSymbol],
    ['Date', { d: new Date(0) }],
    ['Map', { m: new Map() }],
    ['class instance', { c: new Exotic() }],
    ['getter', withGetter],
    ['sparse array', sparse],
  ]
}

export const LONE_SURROGATE_STRINGS = Object.freeze(['\ud800', 'a\udbffb', '\udc00', '\udfff\ud800', 'x\ud83d'])
export const VALID_ASTRAL_STRINGS = Object.freeze(['\ud83d\ude00', 'kratt \u{1F680}', '\u00e9\u4e2d\u{10FFFF}'])

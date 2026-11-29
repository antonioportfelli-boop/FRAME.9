import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectRequest, inspectValue, isPlainObject, isProxyValue, deepFreeze, MAX_DEPTH } from './inspect.mjs'

test('plain objects are accepted and copied', () => {
  const result = inspectRequest({ action: 'run', offline: true, n: 1 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, { action: 'run', offline: true, n: 1 })
  assert.equal(isPlainObject(result.value), true)
})

test('Proxy, null-prototype, arrays, and class instances are rejected', () => {
  assert.equal(isProxyValue(new Proxy({}, {})), true)
  assert.equal(inspectRequest(new Proxy({ action: 'run' }, {})).ok, false)
  assert.equal(inspectRequest(Object.create(null)).ok, false)
  assert.equal(inspectRequest([]).reason, 'array_request')
  class Box {}
  assert.equal(inspectRequest(new Box()).ok, false)
  assert.equal(inspectRequest(new Date()).ok, false)
  assert.equal(inspectRequest(new Map()).ok, false)
})

test('throwing getters, cycles, and deep nesting fail closed without throw', () => {
  const throwing = {}
  Object.defineProperty(throwing, 'x', {
    enumerable: true,
    get() {
      throw new Error('nope')
    },
  })
  const cyclic = { a: 1 }
  cyclic.b = cyclic
  const deep = {}
  let cur = deep
  for (let i = 0; i < MAX_DEPTH + 3; i++) {
    cur.n = {}
    cur = cur.n
  }
  for (const value of [throwing, cyclic, deep]) {
    assert.doesNotThrow(() => inspectRequest(value))
    assert.equal(inspectRequest(value).ok, false)
  }
})

test('nested plain arrays are allowed inside a request, array subclasses are not', () => {
  const ok = inspectRequest({ items: ['a', 1, { k: true }] })
  assert.equal(ok.ok, true)
  const sub = { items: Object.setPrototypeOf(['a'], {}) }
  assert.equal(inspectValue(sub, { root: false }).ok, false)
})

test('deepFreeze freezes a tree', () => {
  const frozen = deepFreeze({ a: { b: 1 }, c: [2] })
  assert.equal(Object.isFrozen(frozen), true)
  assert.equal(Object.isFrozen(frozen.a), true)
  assert.equal(Object.isFrozen(frozen.c), true)
})

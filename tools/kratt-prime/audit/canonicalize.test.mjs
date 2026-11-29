import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, sha256Hex, GENESIS_HASH } from './canonicalize.mjs'

test('canonicalization is key-sorted and deterministic', () => {
  const a = canonicalize({ b: 1, a: { d: 2, c: 3 }, z: [2, 1] })
  const b = canonicalize({ z: [2, 1], a: { c: 3, d: 2 }, b: 1 })
  assert.equal(a.ok, true)
  assert.equal(a.text, b.text)
  assert.equal(a.digest, b.digest)
  assert.equal(a.text, '{"a":{"c":3,"d":2},"b":1,"z":[2,1]}')
})

test('sha256Hex is stable and genesis is 64 zeros', () => {
  assert.equal(sha256Hex('abc'), sha256Hex('abc'))
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'))
  assert.equal(GENESIS_HASH, '0'.repeat(64))
  assert.equal(GENESIS_HASH.length, 64)
})

test('hostile canonicalize inputs fail closed without throw', () => {
  const cyclic = { a: 1 }
  cyclic.b = cyclic
  let result
  assert.doesNotThrow(() => {
    result = canonicalize(cyclic)
  })
  assert.equal(result.ok, false)
  assert.doesNotThrow(() => canonicalize(new Proxy({ a: 1 }, {})))
  assert.equal(canonicalize(new Proxy({ a: 1 }, {})).ok, false)
})

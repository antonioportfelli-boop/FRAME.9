import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fold, foldWithMap, originalRange, compactKey, hasInvisible, HOMOGLYPHS, INVISIBLE_CODE_POINTS } from '../src/unicode-fold.mjs'

test('ASCII passes through unchanged with an identity map', () => {
  const { folded, map } = foldWithMap('ghp_abc')
  assert.equal(folded, 'ghp_abc')
  assert.deepEqual(map, [0, 1, 2, 3, 4, 5, 6, 7])
})

test('fullwidth and mathematical alphanumerics fold via NFKC', () => {
  assert.equal(fold('ｇｈｐ＿'), 'ghp_')
  assert.equal(fold('𝐬𝐤-'), 'sk-')
  assert.equal(fold('Ⓑearer'), 'Bearer')
})

test('Cyrillic, Greek and Cherokee confusables fold to ASCII', () => {
  assert.equal(fold('ѕк-'), 'sk-')
  assert.equal(fold('ghр_'), 'ghp_')
  assert.equal(fold('ΒΕΑΡ'), 'BEAP')
  assert.equal(fold('ᎪᏴᏟ'), 'ABC')
  assert.equal(fold('github‗pat'), 'github_pat')
})

test('every homoglyph table entry maps to a single ASCII character', () => {
  for (const [from, to] of Object.entries(HOMOGLYPHS)) {
    assert.equal(to.length, 1, from)
    assert.ok(to.charCodeAt(0) < 0x80, from)
    assert.equal(fold(from), to, `fold(${from})`)
  }
})

test('invisible characters and combining marks are dropped', () => {
  for (const cp of INVISIBLE_CODE_POINTS) {
    const s = `a${String.fromCodePoint(cp)}b`
    assert.equal(fold(s), 'ab', cp.toString(16))
    assert.equal(hasInvisible(s), true)
  }
  assert.equal(fold('g\u0300h\u0301p'), 'ghp')
  assert.equal(hasInvisible('plain'), false)
  assert.equal(hasInvisible(5), false)
})

test('map points back to original offsets across surrogate pairs and drops', () => {
  const s = 'x\u200b𝐬k-y'
  const { folded, map } = foldWithMap(s)
  assert.equal(folded, 'xsk-y')
  // 'x' at 0, ZWSP dropped (1), '𝐬' is a surrogate pair at 2..3, 'k' at 4.
  assert.deepEqual(map, [0, 2, 4, 5, 6, s.length])
  const [from, to] = originalRange(map, 1, 4, s.length)
  assert.equal(s.slice(from, to), '𝐬k-')
})

test('originalRange covers trailing invisibles and clamps to the string end', () => {
  const s = 'ab\u200b\u200bcd'
  const { map } = foldWithMap(s)
  const [from, to] = originalRange(map, 0, 2, s.length)
  assert.equal(s.slice(from, to), 'ab\u200b\u200b')
  assert.deepEqual(originalRange(map, 2, 99, s.length), [4, s.length])
})

test('compactKey normalizes separators, case and Unicode', () => {
  assert.equal(compactKey('X-Api_Key'), 'xapikey')
  assert.equal(compactKey('x.api.key'), 'xapikey')
  assert.equal(compactKey('ＡＰＩ ＫＥＹ'), 'apikey')
  assert.equal(compactKey('Set-Cookie'), 'setcookie')
  assert.equal(compactKey(null), '')
})

test('non-string input is coerced without throwing', () => {
  assert.equal(fold(42), '42')
  assert.equal(fold(undefined), '')
  assert.deepEqual(foldWithMap('').map, [0])
})

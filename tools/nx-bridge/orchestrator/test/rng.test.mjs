import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIdFactory, createRng } from '../src/rng.mjs'

test('same seed yields the same stream', () => {
  const a = createRng('seed-1')
  const b = createRng('seed-1')
  for (let i = 0; i < 200; i += 1) assert.equal(a.nextU32(), b.nextU32())
})

test('different seeds diverge', () => {
  const a = createRng('seed-1')
  const b = createRng('seed-2')
  const sa = Array.from({ length: 16 }, () => a.nextU32())
  const sb = Array.from({ length: 16 }, () => b.nextU32())
  assert.notDeepEqual(sa, sb)
})

test('float stays in [0, 1)', () => {
  const r = createRng('float')
  for (let i = 0; i < 2000; i += 1) {
    const f = r.float()
    assert.ok(f >= 0 && f < 1)
  }
})

test('int respects bounds and degenerates safely', () => {
  const r = createRng('int')
  for (let i = 0; i < 1000; i += 1) {
    const n = r.int(3, 9)
    assert.ok(n >= 3 && n < 9 && Number.isInteger(n))
  }
  assert.equal(r.int(5, 5), 5)
  assert.equal(r.int(5, 2), 5)
})

test('int is roughly uniform over a small range', () => {
  const r = createRng('uniform')
  const counts = [0, 0, 0, 0]
  for (let i = 0; i < 8000; i += 1) counts[r.int(0, 4)] += 1
  for (const c of counts) assert.ok(c > 1700 && c < 2300, `bucket ${c}`)
})

test('shuffle is a permutation and deterministic', () => {
  const list = Array.from({ length: 30 }, (_, i) => i)
  const a = createRng('sh').shuffle(list)
  const b = createRng('sh').shuffle(list)
  assert.deepEqual(a, b)
  assert.deepEqual([...a].sort((x, y) => x - y), list)
  assert.notDeepEqual(a, list)
  assert.deepEqual(createRng('x').shuffle(null), [])
})

test('pick returns members and undefined for empty input', () => {
  const r = createRng('pick')
  for (let i = 0; i < 50; i += 1) assert.ok(['a', 'b', 'c'].includes(r.pick(['a', 'b', 'c'])))
  assert.equal(r.pick([]), undefined)
})

test('weighted never picks zero-weight entries', () => {
  const r = createRng('w')
  const seen = new Set()
  for (let i = 0; i < 500; i += 1) seen.add(r.weighted([0, 3, 0, 1]))
  assert.deepEqual([...seen].sort(), [1, 3])
  assert.equal(r.weighted([0, 0]), -1)
  assert.equal(r.weighted('nope'), -1)
})

test('weighted frequencies follow weights', () => {
  const r = createRng('wf')
  const counts = [0, 0]
  for (let i = 0; i < 9000; i += 1) counts[r.weighted([2, 1])] += 1
  const ratio = counts[0] / counts[1]
  assert.ok(ratio > 1.7 && ratio < 2.3, `ratio ${ratio}`)
})

test('hex has the requested length', () => {
  const r = createRng('hex')
  assert.match(r.hex(16), /^[0-9a-f]{32}$/)
  assert.match(r.hex(3), /^[0-9a-f]{6}$/)
})

test('fork produces an independent deterministic stream', () => {
  const f1 = createRng('p').fork('child')
  const f2 = createRng('p').fork('child')
  assert.equal(f1.nextU32(), f2.nextU32())
  assert.notEqual(createRng('p').fork('a').nextU32(), createRng('p').fork('b').nextU32())
})

test('draws counts calls after warm-up', () => {
  const r = createRng('d')
  assert.equal(r.draws(), 0)
  r.float()
  r.int(0, 3)
  assert.equal(r.draws(), 2)
})

test('id factory is deterministic, prefixed and unique', () => {
  const a = createIdFactory('ids')
  const b = createIdFactory('ids')
  const ida = Array.from({ length: 100 }, () => a('nxr'))
  const idb = Array.from({ length: 100 }, () => b('nxr'))
  assert.deepEqual(ida, idb)
  assert.equal(new Set(ida).size, 100)
  for (const id of ida) assert.match(id, /^nxr_[0-9a-f]{32}$/)
  assert.match(a(''), /^id_/)
})

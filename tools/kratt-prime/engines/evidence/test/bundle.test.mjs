import test from 'node:test'
import assert from 'node:assert/strict'
import { GENESIS, buildBundle, verifyBundle } from '../bundle.mjs'
import { createMeter } from '../budget.mjs'
import { clone, rawEvidence } from './fixtures.mjs'

const sealed = () => {
  const built = buildBundle(rawEvidence())
  assert.equal(built.ok, true, JSON.stringify(built.errors))
  return clone(built.bundle)
}

const flipHexBit = (hex) => (hex[0] === '0' ? '1' : '0') + hex.slice(1)

test('build seals items, citations and scientific into a genesis-anchored hash chain', () => {
  const b = sealed()
  assert.equal(b.receipts.length, 2 + 2 + 1)
  assert.equal(b.receipts[0].prev, GENESIS)
  for (let i = 1; i < b.receipts.length; i += 1) assert.equal(b.receipts[i].prev, b.receipts[i - 1].hash)
  assert.equal(b.rootDigest, b.receipts.at(-1).hash)
  assert.match(b.bundleDigest, /^[0-9a-f]{64}$/)
  const v = verifyBundle(b)
  assert.deepEqual([v.ok, v.errors], [true, []])
  assert.equal(v.bundleDigest, b.bundleDigest)
})

test('build is deterministic and key-order independent', () => {
  const a = buildBundle(rawEvidence()).bundle
  const raw = rawEvidence()
  raw.items[0] = Object.fromEntries(Object.entries(raw.items[0]).reverse())
  const b = buildBundle(raw).bundle
  assert.equal(JSON.stringify(a), JSON.stringify(buildBundle(rawEvidence()).bundle))
  assert.equal(a.bundleDigest, b.bundleDigest)
})

test('tamper: content bit flip, provenance edit, digest flip all fail verify', () => {
  const content = sealed()
  content.items[0].content.value = 99.98
  assert.ok(verifyBundle(content).errors.includes('item[0]:digest_mismatch'))

  const prov = sealed()
  prov.items[1].provenance.collectedBy = 'someone-else'
  assert.equal(verifyBundle(prov).ok, false)

  const digest = sealed()
  digest.items[0].sha256 = flipHexBit(digest.items[0].sha256)
  assert.equal(verifyBundle(digest).ok, false)

  const root = sealed()
  root.rootDigest = flipHexBit(root.rootDigest)
  assert.ok(verifyBundle(root).errors.includes('root:mismatch'))
})

test('tamper: swapped citations or re-pointed citation fail verify', () => {
  const swapped = sealed()
  swapped.citations.reverse()
  assert.equal(verifyBundle(swapped).ok, false)

  const repointed = sealed()
  repointed.citations[0].itemId = 'obs-1'
  assert.ok(verifyBundle(repointed).errors.includes('receipt[2]:digest_mismatch'))

  const requote = sealed()
  requote.citations[0].quoted = 'near 100 C'
  assert.equal(verifyBundle(requote).ok, false)
})

test('tamper: dropped, reordered or forged receipt links fail verify', () => {
  const dropped = sealed()
  dropped.receipts.splice(2, 1)
  const d = verifyBundle(dropped)
  assert.equal(d.ok, false)
  assert.ok(d.errors.includes('receipts:count_mismatch'))

  const reordered = sealed()
  ;[reordered.receipts[0], reordered.receipts[1]] = [reordered.receipts[1], reordered.receipts[0]]
  assert.equal(verifyBundle(reordered).ok, false)

  const relinked = sealed()
  relinked.receipts[3].prev = GENESIS
  assert.ok(verifyBundle(relinked).errors.includes('receipt[3]:broken_link'))

  const scientific = sealed()
  scientific.scientific.claim = 'Something stronger.'
  assert.ok(verifyBundle(scientific).errors.includes('receipt[4]:digest_mismatch'))
})

test('dropping an item together with its receipt is still caught (dangling citation)', () => {
  const b = sealed()
  b.items.splice(0, 1)
  b.receipts.splice(0, 1)
  const v = verifyBundle(b)
  assert.equal(v.ok, false)
  assert.ok(v.errors.includes('citation[1]:dangling_item'))
})

test('fail closed on missing provenance, unknown kinds and unknown fields', () => {
  const noProv = rawEvidence()
  delete noProv.items[0].provenance
  assert.ok(buildBundle(noProv).errors.includes('item[0]:missing_provenance'))

  const partial = rawEvidence()
  partial.items[1].provenance.locator = '  '
  assert.ok(buildBundle(partial).errors.includes('item[1]:provenance_missing_locator'))

  const kind = rawEvidence()
  kind.items[0].kind = 'rumour'
  assert.ok(buildBundle(kind).errors.includes('item[0]:unknown_kind'))

  const sealedUnknownKind = sealed()
  sealedUnknownKind.items[0].kind = 'rumour'
  assert.ok(verifyBundle(sealedUnknownKind).errors.includes('item[0]:unknown_kind'))

  const extra = sealed()
  extra.trusted = true
  assert.ok(verifyBundle(extra).errors.includes('unknown_field:trusted'))

  const dup = rawEvidence()
  dup.items[1].id = 'obs-1'
  assert.ok(buildBundle(dup).errors.includes('item[1]:duplicate_id'))
})

test('hostile inputs never throw and fail closed', () => {
  const cyclic = sealed()
  cyclic.items[0].content.self = cyclic
  const getter = sealed()
  Object.defineProperty(getter, 'schema', { get() { throw new Error('boom') }, enumerable: true })
  const proxy = new Proxy({}, { ownKeys() { throw new Error('trap') } })
  const hostile = [undefined, null, 0, 'bundle', [], {}, cyclic, getter, proxy, { ...sealed(), schema: 'v0' }, new Date(), { items: NaN }]
  for (const value of hostile) {
    const v = verifyBundle(value)
    assert.equal(v.ok, false)
    assert.ok(v.errors.length > 0)
    assert.equal(buildBundle(value).ok, false)
  }
})

test('verification respects the logical compute budget', () => {
  const b = sealed()
  const meter = createMeter(3, 1000)
  const v = verifyBundle(b, meter)
  assert.deepEqual([v.ok, v.errors], [false, ['budget_exceeded']])
  assert.ok(meter.used <= 3)
  const deadline = createMeter(1000, 2)
  assert.deepEqual(verifyBundle(b, deadline).errors, ['budget_exceeded'])
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SNAPSHOT_FORMAT,
  exportSnapshot,
  validateSnapshot,
  computeSnapshotDigest,
  snapshotToJson,
  parseSnapshotJson,
} from '../src/snapshot.mjs'
import { SNAPSHOT_REASONS as S, CHAIN_REASONS as C } from '../src/reason-codes.mjs'
import { NX_API_VERSION } from '../_common/integration-api.mjs'
import { createAuditService } from '../src/service.mjs'
import { createSteppingClock } from '../src/clock.mjs'
import { createPrng, ALNUM } from '../_common/prng.mjs'
import { makeService, seedEntries, makeReceipt, mutableCopy } from './fixtures/builders.mjs'

async function listOf(service) {
  const head = (await service.head()).output
  const out = []
  for (let s = head.anchor.seq + 1; s <= head.seq; s++) out.push((await service.get(s)).output.entry)
  return out
}

function resign(snapshot) {
  const copy = mutableCopy(snapshot)
  copy.snapshotDigest = computeSnapshotDigest(copy)
  return copy
}

test('full export is self-verifying and carries anchor, head, range and root', async () => {
  const service = makeService()
  await seedEntries(service, 8)
  const r = await service.exportSnapshot()
  assert.equal(r.status, 'ok')
  const snap = r.output.snapshot
  assert.equal(snap.format, SNAPSHOT_FORMAT)
  assert.equal(snap.apiVersion, NX_API_VERSION)
  assert.deepEqual({ ...snap.anchor }, { seq: 0, digest: '0'.repeat(64) })
  assert.equal(snap.head.seq, 8)
  assert.deepEqual({ ...snap.range }, { fromSeq: 1, toSeq: 8 })
  assert.equal(snap.entryCount, 8)
  assert.equal(snap.merkleRoot, (await service.head()).output.merkleRoot)
  assert.equal(typeof snap.createdAt, 'string')
  assert.deepEqual({ ...validateSnapshot(snap), verdict: undefined }, { ok: true, reason: 'ok', verdict: undefined })
})

test('range export anchors on the previous entry and verifies on its own', async () => {
  const service = makeService()
  await seedEntries(service, 10)
  const all = await listOf(service)
  const snap = (await service.exportSnapshot({ fromSeq: 4, toSeq: 7 })).output.snapshot
  assert.deepEqual({ ...snap.anchor }, { seq: 3, digest: all[2].digest })
  assert.deepEqual({ ...snap.head }, { seq: 7, digest: all[6].digest })
  assert.equal(snap.entryCount, 4)
  assert.equal(validateSnapshot(snap).ok, true)
})

test('invalid ranges are refused', async () => {
  const service = makeService()
  await seedEntries(service, 5)
  for (const range of [{ fromSeq: 0 }, { toSeq: 6 }, { fromSeq: 4, toSeq: 2 }, { fromSeq: 'a' }]) {
    const r = await service.exportSnapshot(range)
    assert.equal(r.status, 'reject', JSON.stringify(range))
    assert.deepEqual(r.output.reasons, [S.rangeInvalid])
  }
  assert.equal(exportSnapshot([], { anchor: { seq: -1 } }).reason, S.rangeInvalid)
})

test('empty log exports an empty snapshot that validates', () => {
  const r = exportSnapshot([])
  assert.equal(r.ok, true)
  assert.equal(r.snapshot.entryCount, 0)
  assert.deepEqual({ ...r.snapshot.range }, { fromSeq: null, toSeq: null })
  assert.equal(validateSnapshot(r.snapshot).ok, true)
})

test('export refuses a range containing a broken link but allows a clean prefix', async () => {
  const backing = []
  const sink = { append: (e) => backing.push(JSON.parse(JSON.stringify(e))), list: () => backing.slice() }
  const service = makeService({ sink })
  await seedEntries(service, 8)
  backing[5].payloadRedacted.data.index = 'edited'
  const broken = await service.exportSnapshot()
  assert.deepEqual(broken.output.reasons, [S.chainInvalid])
  const prefix = await service.exportSnapshot({ fromSeq: 1, toSeq: 5 })
  assert.equal(prefix.status, 'ok')
  assert.equal(validateSnapshot(prefix.output.snapshot).ok, true)
})

test('validateSnapshot catches every class of tamper', async () => {
  const service = makeService()
  await seedEntries(service, 6)
  const snap = (await service.exportSnapshot()).output.snapshot
  const cases = [
    ['digest', (s) => ({ ...mutableCopy(s), createdAt: 'changed' }), S.digestMismatch],
    ['format', (s) => resign({ ...mutableCopy(s), format: 'other/v1' }), S.formatInvalid],
    ['apiVersion', (s) => resign({ ...mutableCopy(s), apiVersion: 'nx/v0' }), S.formatInvalid],
    ['extra field', (s) => resign({ ...mutableCopy(s), extra: 1 }), S.formatInvalid],
    ['count', (s) => resign({ ...mutableCopy(s), entryCount: 5 }), S.countMismatch],
    [
      'entry edit',
      (s) => {
        const c = mutableCopy(s)
        c.entries[2].payloadRedacted.data.index = 99
        return resign(c)
      },
      S.chainInvalid,
    ],
    ['head', (s) => resign({ ...mutableCopy(s), head: { seq: 6, digest: 'a'.repeat(64) } }), S.headMismatch],
    ['range', (s) => resign({ ...mutableCopy(s), range: { fromSeq: 2, toSeq: 6 } }), S.rangeInvalid],
    ['root', (s) => resign({ ...mutableCopy(s), merkleRoot: 'b'.repeat(64) }), S.rootMismatch],
    [
      'anchor',
      (s) => resign({ ...mutableCopy(s), anchor: { seq: 0, digest: 'c'.repeat(64) } }),
      S.chainInvalid,
    ],
  ]
  for (const [name, mutate, reason] of cases) {
    const r = validateSnapshot(mutate(snap))
    assert.equal(r.ok, false, name)
    assert.equal(r.reason, reason, name)
  }
  const edited = validateSnapshot(cases[5][1](snap))
  assert.equal(edited.verdict.breakAt, 3)
  assert.equal(edited.verdict.reason, C.digestMismatch)
  for (const junk of [null, [], 'x', { format: SNAPSHOT_FORMAT, apiVersion: NX_API_VERSION }]) {
    assert.equal(validateSnapshot(junk).reason, S.formatInvalid)
  }
})

test('import refuses a snapshot whose entries carry a secret, even if internally consistent', async () => {
  const { buildEntry } = await import('../src/chain.mjs')
  const prng = createPrng('snapshot-secret')
  const smuggled = buildEntry({
    seq: 1,
    prevDigest: '0'.repeat(64),
    ts: '2026-11-29T04:00:00.000Z',
    actor: 'attacker',
    kind: 'mock',
    ctx: {},
    data: { note: `ghp_${prng.chars(ALNUM, 30)}Zq7` },
  })
  const snap = exportSnapshot([smuggled]).snapshot
  assert.equal(validateSnapshot(snap).reason, S.containsSecret)
  const target = makeService()
  const r = await target.importSnapshot(snap)
  assert.equal(r.status, 'reject')
  assert.deepEqual(r.output.reasons, [S.containsSecret])
})

test('JSON round trip: export -> text -> import into an empty log reproduces the chain', async () => {
  const source = makeService()
  await seedEntries(source, 7)
  await source.appendReceipt(makeReceipt(3))
  const snap = (await source.exportSnapshot()).output.snapshot
  const text = snapshotToJson(snap)
  assert.equal(typeof text, 'string')
  const target = makeService()
  const r = await target.importSnapshot(text)
  assert.equal(r.status, 'ok', JSON.stringify(r.output))
  assert.equal(r.output.imported, 8)
  assert.deepEqual((await target.head()).output.digest, (await source.head()).output.digest)
  assert.equal((await target.verify()).status, 'ok')
  assert.equal((await target.proveReceipt(makeReceipt(3))).status, 'ok')
  // The target's clock starts before the imported history: monotonic policy refuses.
  const regress = await target.append({ kind: 'mock', payload: { source: 'openai', seed: 'x' } })
  assert.equal(regress.reason, 'clock_regression')
  const later = makeService({ clock: createSteppingClock({ start: '2026-11-29T05:00:00.000Z' }) })
  assert.equal((await later.importSnapshot(text)).status, 'ok')
  const next = await later.append({ kind: 'mock', payload: { source: 'openai', seed: 'x' } })
  assert.equal(next.output.seq, 9)
  assert.equal((await later.verify()).status, 'ok')
  assert.equal((await target.verify()).status, 'ok')
})

test('continuation import: snapshot anchored at the current head appends; anything else is refused', async () => {
  const source = makeService()
  await seedEntries(source, 9)
  const first = (await source.exportSnapshot({ fromSeq: 1, toSeq: 5 })).output.snapshot
  const second = (await source.exportSnapshot({ fromSeq: 6, toSeq: 9 })).output.snapshot
  const overlap = (await source.exportSnapshot({ fromSeq: 4, toSeq: 9 })).output.snapshot
  const target = makeService()
  assert.equal((await target.importSnapshot(first)).status, 'ok')
  const bad = await target.importSnapshot(overlap)
  assert.equal(bad.status, 'reject')
  assert.deepEqual(bad.output.reasons, [S.anchorMismatch])
  assert.equal((await target.importSnapshot(second)).status, 'ok')
  assert.equal((await target.head()).output.digest, (await source.head()).output.digest)
  assert.equal((await target.importSnapshot(first)).output.reasons[0], S.anchorMismatch, 'replaying old history is refused')
})

test('partial import into an empty log adopts the snapshot anchor', async () => {
  const source = makeService()
  await seedEntries(source, 6)
  const tail = (await source.exportSnapshot({ fromSeq: 4, toSeq: 6 })).output.snapshot
  const target = makeService()
  const r = await target.importSnapshot(tail)
  assert.equal(r.status, 'ok')
  const head = (await target.head()).output
  assert.deepEqual(head.anchor, { seq: 3, digest: tail.anchor.digest })
  assert.equal((await target.verify()).status, 'ok')
  const anchored = createAuditService({ clock: createSteppingClock({}), anchor: { seq: 50, digest: 'd'.repeat(64) } })
  const refused = await anchored.importSnapshot(tail)
  assert.deepEqual(refused.output.reasons, [S.anchorMismatch])
})

test('import never rewrites: existing entries are untouched after a refused import', async () => {
  const target = makeService()
  await seedEntries(target, 3)
  const before = (await target.head()).output.digest
  const other = makeService({ seed: 'other' })
  await seedEntries(other, 2, { actors: ['someone'] })
  const foreign = (await other.exportSnapshot()).output.snapshot
  const r = await target.importSnapshot(foreign)
  assert.equal(r.status, 'reject')
  assert.equal((await target.head()).output.digest, before)
})

test('parseSnapshotJson never throws', () => {
  assert.equal(parseSnapshotJson('{').reason, S.formatInvalid)
  assert.equal(parseSnapshotJson('').reason, S.formatInvalid)
  assert.equal(parseSnapshotJson(5).reason, S.formatInvalid)
  assert.equal(parseSnapshotJson('{"a":1}').ok, true)
})

test('importSnapshot with malformed JSON text is rejected', async () => {
  const r = await makeService().importSnapshot('{nope')
  assert.equal(r.status, 'reject')
  assert.deepEqual(r.output.reasons, [S.formatInvalid])
})

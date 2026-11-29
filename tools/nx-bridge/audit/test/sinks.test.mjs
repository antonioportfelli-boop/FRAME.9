import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemorySink } from '../src/sinks/memory-sink.mjs'
import { createFileSink, isSafeDir, segmentName, FILE_SINK_FORMAT } from '../src/sinks/file-sink.mjs'
import { createMemoryFs } from '../src/sinks/memory-fs.mjs'
import { normalizeRotation, shouldRotate, utf8Length, ROTATION_DEFAULTS, entryLine } from '../src/sinks/rotation.mjs'
import { SINK_REASONS as S, CHAIN_REASONS as C } from '../src/reason-codes.mjs'
import { verifyChain } from '../src/chain.mjs'
import { makeService, seedEntries, clientCall } from './fixtures/builders.mjs'

test('rotation policy normalization', () => {
  assert.deepEqual({ ...normalizeRotation(undefined).policy }, { ...ROTATION_DEFAULTS })
  assert.deepEqual({ ...normalizeRotation({ maxEntriesPerSegment: 3 }).policy }, { maxEntriesPerSegment: 3, maxBytesPerSegment: ROTATION_DEFAULTS.maxBytesPerSegment })
  for (const bad of ['x', [], { maxEntriesPerSegment: 0 }, { maxEntriesPerSegment: 1.5 }, { maxBytesPerSegment: 10 }]) {
    const r = normalizeRotation(bad)
    assert.equal(r.ok, false)
    assert.equal(r.reason, S.policyInvalid)
  }
})

test('shouldRotate by count and by size; oversized single lines still get a segment', () => {
  const p = { maxEntriesPerSegment: 2, maxBytesPerSegment: 100 }
  assert.equal(shouldRotate(null, 10, p), true)
  assert.equal(shouldRotate({ entries: 0, bytes: 0 }, 500, p), false)
  assert.equal(shouldRotate({ entries: 1, bytes: 10 }, 10, p), false)
  assert.equal(shouldRotate({ entries: 2, bytes: 20 }, 10, p), true)
  assert.equal(shouldRotate({ entries: 1, bytes: 95 }, 10, p), true)
})

test('utf8Length matches Buffer.byteLength for mixed scripts', () => {
  for (const s of ['abc', 'õäöü', 'ѕк-', '𝐬k', '日本語', '']) assert.equal(utf8Length(s), Buffer.byteLength(s, 'utf8'), s)
})

test('memory sink rotates by seq and keeps every entry (append-only)', async () => {
  const sink = createMemorySink({ rotation: { maxEntriesPerSegment: 4 } })
  const service = makeService({ sink })
  await seedEntries(service, 10)
  const segs = sink.segments()
  assert.deepEqual(
    segs.map((s) => [s.firstSeq, s.lastSeq, s.entries]),
    [
      [1, 4, 4],
      [5, 8, 4],
      [9, 10, 2],
    ],
  )
  assert.equal(sink.size(), 10)
  assert.equal(sink.stats().segments, 3)
  assert.equal(verifyChain(sink.list()).ok, true)
  assert.equal('remove' in sink || 'truncate' in sink || 'clear' in sink, false)
  assert.ok(Object.isFrozen(sink.list()[0]))
})

test('memory sink rotates by size', async () => {
  const sink = createMemorySink({ rotation: { maxBytesPerSegment: 1200 } })
  const service = makeService({ sink })
  await seedEntries(service, 8)
  const segs = sink.segments()
  assert.ok(segs.length >= 3, `segments: ${segs.length}`)
  for (const s of segs) assert.ok(s.bytes <= 1200 || s.entries === 1)
  assert.equal(segs.reduce((n, s) => n + s.entries, 0), 8)
})

test('memory sink with an invalid policy refuses appends; service reports sink_error', async () => {
  const sink = createMemorySink({ rotation: { maxEntriesPerSegment: -1 } })
  assert.equal(sink.policyOk, false)
  const service = makeService({ sink })
  const r = await service.append(clientCall())
  assert.equal(r.status, 'fail_closed')
  assert.equal(r.reason, 'sink_error')
  assert.deepEqual(r.output.reasons, [S.policyInvalid])
})

test('memory fs: mkdir/readdir/readFile/writeFile/appendFile semantics', async () => {
  const fs = createMemoryFs()
  await fs.mkdir('/var/audit', { recursive: true })
  await fs.writeFile('/var/audit/a.txt', 'one')
  await fs.appendFile('/var/audit/a.txt', '-two')
  assert.equal(await fs.readFile('/var/audit/a.txt'), 'one-two')
  assert.deepEqual(await fs.readdir('/var'), ['audit'])
  assert.deepEqual(await fs.readdir('/var/audit'), ['a.txt'])
  await assert.rejects(fs.readFile('/var/audit/missing'), { code: 'ENOENT' })
  await assert.rejects(fs.writeFile('/nope/x', 'y'), { code: 'ENOENT' })
  await assert.rejects(fs.mkdir('/var/audit'), { code: 'EEXIST' })
  await assert.rejects(fs.mkdir('/a/b'), { code: 'ENOENT' })
  await assert.rejects(fs.readdir('/missing'), { code: 'ENOENT' })
  await assert.rejects(fs.mkdir('/var/audit/a.txt/sub', { recursive: true }), { code: 'ENOTDIR' })
  fs.fail('appendFile')
  await assert.rejects(fs.appendFile('/var/audit/a.txt', 'z'), { code: 'EIO' })
  await fs.appendFile('/var/audit/a.txt', '!')
  assert.equal(fs.peek('/var/audit/a.txt'), 'one-two!')
  assert.ok(fs.calls().length > 5)
})

test('file sink: directory and prefix validation', async () => {
  assert.equal(isSafeDir('/var/audit'), true)
  assert.equal(isSafeDir('rel/audit'), true)
  for (const bad of ['', '../escape', '/var/../etc', 'a\\b', 'nul\0', 5]) assert.equal(isSafeDir(bad), false, String(bad))
  assert.equal(segmentName('audit', 7), 'audit-000007.jsonl')
  const fs = createMemoryFs()
  assert.equal((await createFileSink({ fs, dir: '../x' }).open()).reason, S.dirInvalid)
  assert.equal((await createFileSink({ fs, dir: '/x', prefix: 'Bad Prefix' }).open()).reason, S.dirInvalid)
  assert.equal((await createFileSink({ dir: '/x' }).open()).reason, S.fsMissing)
  assert.equal((await createFileSink({ fs: { mkdir() {} }, dir: '/x' }).open()).reason, S.fsMissing)
  assert.equal((await createFileSink({ fs, dir: '/x', rotation: { maxEntriesPerSegment: 0 } }).open()).reason, S.policyInvalid)
  await assert.rejects(createFileSink({ fs, dir: '/x' }).append({ seq: 1 }), { code: S.notOpen })
})

test('file sink writes JSONL segments + manifest only inside its dir, rotating by seq', async () => {
  const fs = createMemoryFs()
  const sink = createFileSink({ fs, dir: '/srv/nx/audit', rotation: { maxEntriesPerSegment: 3 } })
  const service = makeService({ sink })
  await seedEntries(service, 7)
  assert.deepEqual(fs.paths(), ['/srv/nx/audit/audit-000001.jsonl', '/srv/nx/audit/audit-000002.jsonl', '/srv/nx/audit/audit-000003.jsonl', '/srv/nx/audit/audit-manifest.json'])
  const lines = fs.peek('/srv/nx/audit/audit-000001.jsonl').trim().split('\n')
  assert.equal(lines.length, 3)
  assert.equal(JSON.parse(lines[0]).seq, 1)
  const manifest = JSON.parse(fs.peek('/srv/nx/audit/audit-manifest.json'))
  assert.equal(manifest.format, FILE_SINK_FORMAT)
  assert.deepEqual(
    manifest.segments.map((s) => [s.name, s.firstSeq, s.lastSeq, s.entries]),
    [
      ['audit-000001.jsonl', 1, 3, 3],
      ['audit-000002.jsonl', 4, 6, 3],
      ['audit-000003.jsonl', 7, 7, 1],
    ],
  )
  for (const c of fs.calls()) assert.ok(c.path.startsWith('/srv/nx/audit'), c.path)
  assert.equal((await service.verify()).status, 'ok')
})

test('file sink rotates by size with byte-accurate accounting', async () => {
  const fs = createMemoryFs()
  const sink = createFileSink({ fs, dir: '/a', rotation: { maxBytesPerSegment: 1500 } })
  const service = makeService({ sink })
  await seedEntries(service, 6)
  for (const seg of sink.segments()) {
    const text = fs.peek(`/a/${seg.name}`)
    assert.equal(Buffer.byteLength(text, 'utf8'), seg.bytes)
    assert.ok(seg.bytes <= 1500 || seg.entries === 1)
  }
})

test('file sink reopen restores the chain and continues it; manifest is advisory', async () => {
  const fs = createMemoryFs()
  const s1 = makeService({ sink: createFileSink({ fs, dir: '/d', rotation: { maxEntriesPerSegment: 2 } }) })
  await seedEntries(s1, 5)
  fs.poke('/d/audit-manifest.json', '{not json')
  const sink2 = createFileSink({ fs, dir: '/d', rotation: { maxEntriesPerSegment: 2 } })
  const s2 = makeService({ sink: sink2, clock: { now: () => Date.parse('2026-11-29T05:00:00.000Z') } })
  const r = await s2.append(clientCall({ requestId: 'after-reopen' }))
  assert.equal(r.status, 'ok', JSON.stringify(r.output))
  assert.equal(r.output.seq, 6)
  assert.equal((await s2.verify()).status, 'ok')
  assert.ok(sink2.stats().loadErrors.some((e) => e.reason === S.manifestCorrupt))
  assert.equal(sink2.segments().length, 3)
})

test('file sink: a corrupt line surfaces as malformed_entry at the right position and blocks appends', async () => {
  const fs = createMemoryFs()
  const s1 = makeService({ sink: createFileSink({ fs, dir: '/d' }) })
  await seedEntries(s1, 4)
  const path = '/d/audit-000001.jsonl'
  const lines = fs.peek(path).split('\n')
  lines[2] = lines[2].slice(0, 20)
  fs.poke(path, lines.join('\n'))
  const sink2 = createFileSink({ fs, dir: '/d' })
  const s2 = makeService({ sink: sink2 })
  const v = await s2.verify()
  assert.equal(v.status, 'reject')
  assert.equal(v.output.breakAt, 3)
  assert.equal(v.output.reason, C.malformedEntry)
  assert.deepEqual(
    sink2.stats().loadErrors.map((e) => [e.line, e.reason]),
    [[3, S.lineCorrupt]],
  )
  const blocked = await s2.append(clientCall())
  assert.equal(blocked.reason, 'chain_broken')
})

test('file sink: out-of-band edit of a line is caught as tamper on reopen', async () => {
  const fs = createMemoryFs()
  const s1 = makeService({ sink: createFileSink({ fs, dir: '/d' }) })
  await seedEntries(s1, 6)
  const path = '/d/audit-000001.jsonl'
  fs.poke(path, fs.peek(path).replace('"index":3', '"index":4'))
  const s2 = makeService({ sink: createFileSink({ fs, dir: '/d' }) })
  const v = await s2.verify()
  assert.equal(v.output.breakAt, 4)
  assert.equal(v.output.reason, C.digestMismatch)
})

test('file sink: failed append writes nothing to the chain and the next append still links', async () => {
  const fs = createMemoryFs()
  const sink = createFileSink({ fs, dir: '/d' })
  const service = makeService({ sink })
  await seedEntries(service, 2)
  fs.fail('appendFile')
  const failed = await service.append(clientCall({ requestId: 'will-fail' }))
  assert.equal(failed.status, 'fail_closed')
  assert.equal(failed.reason, 'sink_error')
  assert.deepEqual(failed.output.reasons, [S.writeFailed])
  assert.equal(sink.size(), 2)
  const next = await service.append(clientCall({ requestId: 'after-fail' }))
  assert.equal(next.output.seq, 3)
  assert.equal((await service.verify()).status, 'ok')
})

test('file sink: manifest write failure keeps the line and records a load error', async () => {
  const fs = createMemoryFs()
  const sink = createFileSink({ fs, dir: '/d' })
  const service = makeService({ sink })
  await seedEntries(service, 1)
  fs.fail('writeFile', (p) => p.endsWith('manifest.json'))
  const r = await service.append(clientCall())
  assert.equal(r.status, 'ok')
  assert.equal(sink.size(), 2)
  assert.ok(sink.stats().loadErrors.some((e) => e.reason === S.writeFailed))
})

test('file sink open failures are reported and retried on the next call', async () => {
  const fs = createMemoryFs()
  fs.fail('readdir')
  const sink = createFileSink({ fs, dir: '/d' })
  const service = makeService({ sink })
  const first = await service.append(clientCall())
  assert.equal(first.status, 'fail_closed')
  assert.deepEqual(first.output.reasons, [S.readFailed])
  const second = await service.append(clientCall())
  assert.equal(second.status, 'ok')
  assert.equal(sink.isOpen(), true)
  fs.fail('mkdir')
  assert.equal((await createFileSink({ fs, dir: '/e' }).open()).reason, S.writeFailed)
})

test('file sink ignores foreign files and reads segments in numeric order', async () => {
  const fs = createMemoryFs()
  const s1 = makeService({ sink: createFileSink({ fs, dir: '/d', rotation: { maxEntriesPerSegment: 1 } }) })
  await seedEntries(s1, 3)
  await fs.writeFile('/d/README.txt', 'not a segment')
  await fs.writeFile('/d/other-000001.jsonl', '{}\n')
  const sink = createFileSink({ fs, dir: '/d', rotation: { maxEntriesPerSegment: 1 } })
  const r = await sink.open()
  assert.equal(r.ok, true)
  assert.deepEqual(sink.list().map((e) => e.seq), [1, 2, 3])
  assert.equal((await sink.open()).ok, true, 'open is idempotent')
  assert.equal(sink.list().length, 3)
})

test('entryLine is one JSON line', () => {
  const line = entryLine({ a: 'x\ny' })
  assert.equal(line.split('\n').length, 2)
  assert.deepEqual(JSON.parse(line), { a: 'x\ny' })
})

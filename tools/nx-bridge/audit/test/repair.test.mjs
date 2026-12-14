import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRepairReport, REPAIR_REPORT_FORMAT, RECOMMENDATIONS, DAMAGE_CLASSES } from '../src/repair.mjs'
import { buildEntry, GENESIS_ANCHOR } from '../src/chain.mjs'
import { CHAIN_REASONS as C } from '../src/reason-codes.mjs'
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { makeService, seedEntries, mutableCopy, flipHexBit } from './fixtures/builders.mjs'

function chainOf(n, anchor = GENESIS_ANCHOR) {
  const out = []
  let prev = anchor.digest
  for (let i = 0; i < n; i++) {
    const e = buildEntry({
      seq: anchor.seq + i + 1,
      prevDigest: prev,
      ts: new Date(Date.UTC(2026, 10, 29, 5, 0, i)).toISOString(),
      actor: 'ci-bot',
      kind: 'client_call',
      ctx: { requestId: `r-${i}` },
      data: { n: i },
    })
    out.push(e)
    prev = e.digest
  }
  return out
}

function deepFrozen(v) {
  if (v === null || typeof v !== 'object') return true
  return Object.isFrozen(v) && Object.values(v).every(deepFrozen)
}

test('intact chain => intact report, no findings, nothing rewritten', () => {
  const r = buildRepairReport(chainOf(5), { generatedAt: '2026-11-29T06:00:00.000Z' })
  assert.equal(r.format, REPAIR_REPORT_FORMAT)
  assert.equal(r.ok, true)
  assert.equal(r.damage, 'intact')
  assert.equal(r.rewritesHistory, false)
  assert.deepEqual([...r.actionsTaken], [])
  assert.deepEqual([...r.findings], [])
  assert.deepEqual([...r.recommendations], [RECOMMENDATIONS.none])
  assert.equal(r.trustedPrefix.count, 5)
  assert.equal(r.suspect.count, 0)
  assert.equal(r.selfValidEntries, 5)
  assert.equal(r.generatedAt, '2026-11-29T06:00:00.000Z')
})

test('report is deep-frozen and carries a reproducible digest over its own body', () => {
  const r = buildRepairReport(chainOf(3))
  assert.ok(deepFrozen(r))
  const { reportDigest, ...body } = r
  assert.equal(reportDigest, sha256Hex(canonicalize(body)))
  assert.equal(buildRepairReport(chainOf(3)).reportDigest, reportDigest)
})

test('single in-place edit => single_entry_tamper with trusted prefix and suspect suffix', () => {
  const chain = mutableCopy(chainOf(10))
  chain[4].payloadRedacted.data.n = 4000
  const before = JSON.stringify(chain)
  const r = buildRepairReport(chain)
  assert.equal(JSON.stringify(chain), before, 'input must not be mutated')
  assert.equal(r.ok, false)
  assert.equal(r.breakAt, 5)
  assert.equal(r.reason, C.digestMismatch)
  assert.equal(r.damage, 'single_entry_tamper')
  assert.deepEqual({ ...r.trustedPrefix }, { count: 4, fromSeq: 1, toSeq: 4, headDigest: chain[3].digest })
  assert.equal(r.suspect.count, 6)
  assert.deepEqual([...r.suspect.seqs], [5, 6, 7, 8, 9, 10])
  assert.equal(r.findings.length, 1)
  assert.equal(r.findings[0].seq, 5)
  assert.equal(r.findings[0].storedDigest, chain[4].digest)
  assert.notEqual(r.findings[0].recomputedDigest, chain[4].digest)
  assert.equal(r.selfValidEntries, 9)
  assert.ok(r.recommendations.includes(RECOMMENDATIONS.quarantineSuffix))
})

test('edit of the last entry => tail_tamper', () => {
  const chain = mutableCopy(chainOf(6))
  chain[5].actor = 'mallory'
  const r = buildRepairReport(chain)
  assert.equal(r.damage, 'tail_tamper')
  assert.equal(r.breakAt, 6)
})

test('digest flipped AND successor relinked => link_break', () => {
  const chain = mutableCopy(chainOf(8))
  chain[3].digest = flipHexBit(chain[3].digest, 10)
  chain[4].prevDigest = chain[3].digest
  const r = buildRepairReport(chain)
  assert.equal(r.reason, C.digestMismatch)
  assert.equal(r.damage, 'single_entry_tamper')
  const chain2 = mutableCopy(chainOf(8))
  chain2[3].digest = flipHexBit(chain2[3].digest, 10)
  chain2[4].payloadRedacted.data.n = -1
  const r2 = buildRepairReport(chain2)
  assert.equal(r2.damage, 'link_break')
  assert.ok(r2.findings.length >= 2)
})

test('spliced self-consistent history => fork', () => {
  const real = chainOf(10)
  const alt = []
  let prev = real[3].digest.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))
  for (let i = 4; i < 10; i++) {
    const e = buildEntry({ seq: i + 1, prevDigest: prev, ts: real[i].ts, actor: 'other-writer', kind: 'mock', ctx: {}, data: { alt: i } })
    alt.push(e)
    prev = e.digest
  }
  const r = buildRepairReport([...real.slice(0, 4), ...alt])
  assert.equal(r.reason, C.prevLinkMismatch)
  assert.equal(r.damage, 'fork')
  assert.equal(r.breakAt, 5)
  assert.equal(r.selfValidEntries, 10)
  assert.ok(r.recommendations.includes(RECOMMENDATIONS.investigateWriter))
})

test('gap and duplicate => truncation_or_gap with rotation hint', () => {
  const gap = chainOf(8).filter((e) => e.seq !== 4)
  const r = buildRepairReport(gap)
  assert.equal(r.damage, 'truncation_or_gap')
  assert.equal(r.reason, C.seqGap)
  assert.ok(r.recommendations.includes(RECOMMENDATIONS.checkSinkRotation))
  const c = chainOf(5)
  const dup = buildRepairReport([...c.slice(0, 3), c[2], ...c.slice(3)])
  assert.equal(dup.damage, 'truncation_or_gap')
  assert.equal(dup.reason, C.seqDuplicate)
})

test('mirror edit and malformed entries are classified', () => {
  const m = mutableCopy(chainOf(4))
  m[1].siteId = '1082c1a5-9e71-43ca-a70d-cf4c1c30c942'
  assert.equal(buildRepairReport(m).damage, 'mirror_edit')
  const bad = [...chainOf(3), { corrupt: true, segment: 'audit-000001.jsonl', line: 4 }]
  const r = buildRepairReport(bad)
  assert.equal(r.damage, 'malformed')
  assert.equal(r.findings[0].recomputedDigest, null)
  assert.equal(r.findings[0].seq, null)
})

test('findings continue past the first break so every damaged entry is listed', () => {
  const chain = mutableCopy(chainOf(12))
  chain[2].payloadRedacted.data.n = 99
  chain[7].payloadRedacted.data.n = 99
  chain[10].payloadRedacted.data.n = 99
  const r = buildRepairReport(chain)
  assert.deepEqual(
    r.findings.map((f) => f.seq),
    [3, 8, 11],
  )
})

test('anchored slices are diagnosed relative to their anchor; bad input never throws', () => {
  const full = chainOf(10)
  const anchor = { seq: full[4].seq, digest: full[4].digest }
  assert.equal(buildRepairReport(full.slice(5), { anchor }).ok, true)
  assert.equal(buildRepairReport(full.slice(5)).ok, false)
  const r = buildRepairReport(null)
  assert.equal(r.ok, false)
  assert.equal(r.damage, 'malformed')
  assert.equal(r.length, 0)
  assert.equal(buildRepairReport([], { anchor: 'junk' }).ok, true)
})

test('damage classes list is exhaustive for produced values', () => {
  const produced = new Set(['intact', 'malformed', 'truncation_or_gap', 'single_entry_tamper', 'link_break', 'fork', 'mirror_edit', 'tail_tamper'])
  assert.deepEqual(new Set(DAMAGE_CLASSES), produced)
})

test('service.repairReport never modifies the stored chain', async () => {
  const backing = []
  const sink = { append: (e) => backing.push(JSON.parse(JSON.stringify(e))), list: () => backing.slice() }
  const service = makeService({ sink })
  await seedEntries(service, 9)
  backing[2].payloadRedacted.data.index = 'edited'
  const snapshot = JSON.stringify(backing)
  const res = await service.repairReport()
  assert.equal(res.status, 'ok')
  assert.equal(res.output.damage, 'single_entry_tamper')
  assert.equal(res.output.rewritesHistory, false)
  assert.equal(JSON.stringify(backing), snapshot)
  assert.equal(typeof res.output.generatedAt, 'string')
})

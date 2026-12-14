/**
 * Repair report: diagnose a broken chain WITHOUT rewriting history.
 *
 * The report tells an operator what is trustworthy (the verified prefix), what is
 * suspect (everything from breakAt on), what kind of damage it looks like, and
 * which manual steps are reasonable. It never mutates its input and never returns
 * rewritten entries. `rewritesHistory` is always false and `actionsTaken` always
 * empty; those fields exist so automation can assert the guarantee.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { CHAIN_REASONS as C } from './reason-codes.mjs'
import { GENESIS_ANCHOR, checkEntry, computeEntryDigest, entryShapeError, isValidAnchor, verifyChain } from './chain.mjs'
import { deepFreeze } from './deep-freeze.mjs'

export const REPAIR_REPORT_FORMAT = 'nx-audit-repair-report/v1'
export const MAX_FINDINGS = 1000

export const DAMAGE_CLASSES = Object.freeze([
  'intact',
  'malformed',
  'truncation_or_gap',
  'single_entry_tamper',
  'link_break',
  'fork',
  'mirror_edit',
  'tail_tamper',
])

export const RECOMMENDATIONS = Object.freeze({
  none: 'none',
  quarantineSuffix: 'quarantine_suffix',
  restoreFromSnapshot: 'restore_from_snapshot',
  exportTrustedPrefix: 'export_trusted_prefix',
  investigateWriter: 'investigate_writer',
  compareWithReplica: 'compare_with_replica',
  checkSinkRotation: 'check_sink_rotation',
})

function selfDigestOk(entry) {
  if (entryShapeError(entry)) return false
  return computeEntryDigest(entry) === entry.digest
}

function classify(verdict, entries, anchor) {
  if (verdict.ok) return 'intact'
  const i = verdict.index
  const bad = entries[i]
  switch (verdict.reason) {
    case C.malformedEntry:
    case C.kindInvalid:
      return 'malformed'
    case C.seqGap:
    case C.seqDuplicate:
      return 'truncation_or_gap'
    case C.mirrorMismatch:
      return 'mirror_edit'
    case C.digestMismatch: {
      if (i === entries.length - 1) return 'tail_tamper'
      const next = entries[i + 1]
      // Content was altered but the stored digest left as-is, so the next link
      // still points at the stored digest: a single entry was edited in place.
      if (next && next.prevDigest === bad.digest) return 'single_entry_tamper'
      return 'link_break'
    }
    case C.prevLinkMismatch: {
      // The bad entry is self-consistent but links elsewhere. If the remainder is a
      // self-consistent chain of its own, this looks like a fork / spliced history.
      let consistent = selfDigestOk(bad)
      for (let k = i + 1; consistent && k < entries.length; k++) {
        consistent = selfDigestOk(entries[k]) && entries[k].prevDigest === entries[k - 1].digest
      }
      if (consistent) return 'fork'
      return 'link_break'
    }
    default:
      return anchor ? 'link_break' : 'malformed'
  }
}

function recommend(damage) {
  const R = RECOMMENDATIONS
  switch (damage) {
    case 'intact':
      return [R.none]
    case 'truncation_or_gap':
      return [R.checkSinkRotation, R.restoreFromSnapshot, R.exportTrustedPrefix]
    case 'single_entry_tamper':
    case 'tail_tamper':
    case 'mirror_edit':
      return [R.quarantineSuffix, R.compareWithReplica, R.restoreFromSnapshot, R.investigateWriter]
    case 'fork':
      return [R.quarantineSuffix, R.investigateWriter, R.compareWithReplica, R.exportTrustedPrefix]
    default:
      return [R.quarantineSuffix, R.restoreFromSnapshot, R.exportTrustedPrefix]
  }
}

/**
 * Build a repair report for `entries`. Never throws; never mutates. The returned
 * report is deep-frozen and carries its own `reportDigest`.
 */
export function buildRepairReport(entries, { anchor = GENESIS_ANCHOR, generatedAt = null } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const usableAnchor = isValidAnchor(anchor) ? anchor : GENESIS_ANCHOR
  const verdict = Array.isArray(entries) ? verifyChain(list, { anchor: usableAnchor }) : verifyChain(entries)
  const findings = []
  let selfValid = 0
  let expectedSeq = usableAnchor.seq + 1
  let prev = usableAnchor.digest
  for (let i = 0; i < list.length; i++) {
    const e = list[i]
    let reason
    try {
      reason = checkEntry(e, expectedSeq, prev)
    } catch {
      reason = C.malformedEntry
    }
    const okSelf = selfDigestOk(e)
    if (okSelf) selfValid++
    if (reason && findings.length < MAX_FINDINGS) {
      findings.push({
        index: i,
        seq: Number.isSafeInteger(e?.seq) ? e.seq : null,
        reason,
        storedDigest: typeof e?.digest === 'string' ? e.digest : null,
        recomputedDigest: entryShapeError(e) ? null : computeEntryDigest(e),
        expectedPrevDigest: prev,
        storedPrevDigest: typeof e?.prevDigest === 'string' ? e.prevDigest : null,
      })
    }
    // Continue relative to what the entry claims so later findings are independent.
    expectedSeq = Number.isSafeInteger(e?.seq) ? e.seq + 1 : expectedSeq + 1
    prev = typeof e?.digest === 'string' ? e.digest : prev
  }
  const breakIndex = verdict.ok ? list.length : verdict.index
  const trusted = list.slice(0, Math.max(0, breakIndex))
  const suspect = verdict.ok ? [] : list.slice(breakIndex)
  const damage = Array.isArray(entries) ? classify(verdict, list, usableAnchor) : 'malformed'
  const report = {
    format: REPAIR_REPORT_FORMAT,
    generatedAt,
    rewritesHistory: false,
    actionsTaken: [],
    ok: verdict.ok,
    reason: verdict.reason,
    breakAt: verdict.breakAt,
    length: list.length,
    anchor: { seq: usableAnchor.seq, digest: usableAnchor.digest },
    damage,
    trustedPrefix: {
      count: trusted.length,
      fromSeq: trusted.length ? trusted[0].seq : null,
      toSeq: trusted.length ? trusted[trusted.length - 1].seq : null,
      headDigest: trusted.length ? trusted[trusted.length - 1].digest : usableAnchor.digest,
    },
    suspect: {
      count: suspect.length,
      fromIndex: verdict.ok ? null : breakIndex,
      seqs: suspect.slice(0, MAX_FINDINGS).map((e) => (Number.isSafeInteger(e?.seq) ? e.seq : null)),
    },
    selfValidEntries: selfValid,
    findings,
    findingsTruncated: findings.length >= MAX_FINDINGS,
    recommendations: recommend(damage),
  }
  report.reportDigest = sha256Hex(canonicalize(report))
  return deepFreeze(report)
}

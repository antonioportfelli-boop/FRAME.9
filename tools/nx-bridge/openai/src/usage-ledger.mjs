/**
 * Usage ledger: append-only record of token usage per call, with totals by
 * model, by source (mock | transport) and by reason. Entries are
 * hash-chained so tampering is detectable. No message content is stored.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { mockCostUnits } from './models.mjs'

const ZERO = '0'.repeat(64)

function nonNeg(v) {
  const n = Math.floor(Number(v) || 0)
  return n < 0 ? 0 : n
}

function entryDigest(e) {
  return sha256Hex(
    canonicalize({
      seq: e.seq,
      prevDigest: e.prevDigest,
      requestId: e.requestId,
      kind: e.kind,
      model: e.model,
      source: e.source,
      reason: e.reason,
      promptTokens: e.promptTokens,
      completionTokens: e.completionTokens,
      totalTokens: e.totalTokens,
      costUnits: e.costUnits,
    }),
  )
}

export function createUsageLedger({ sink } = {}) {
  const entries = Array.isArray(sink) ? sink : []

  function record({ requestId = '', kind = 'chat', model = '', source = 'mock', reason = 'mock', usage } = {}) {
    const promptTokens = nonNeg(usage?.prompt_tokens)
    const completionTokens = nonNeg(usage?.completion_tokens)
    const totalTokens = nonNeg(usage?.total_tokens ?? promptTokens + completionTokens)
    const prev = entries.length ? entries[entries.length - 1] : null
    const e = {
      seq: (prev?.seq ?? 0) + 1,
      prevDigest: prev?.digest ?? ZERO,
      requestId: String(requestId),
      kind: String(kind),
      model: String(model),
      source: String(source),
      reason: String(reason),
      promptTokens,
      completionTokens,
      totalTokens,
      costUnits: mockCostUnits(model, { promptTokens, completionTokens }),
    }
    e.digest = entryDigest(e)
    const frozen = Object.freeze(e)
    entries.push(frozen)
    return frozen
  }

  function totals() {
    const out = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, costUnits: 0, byModel: {}, bySource: {}, byReason: {}, byKind: {} }
    for (const e of entries) {
      out.calls += 1
      out.promptTokens += e.promptTokens
      out.completionTokens += e.completionTokens
      out.totalTokens += e.totalTokens
      out.costUnits = Math.round((out.costUnits + e.costUnits) * 1000) / 1000
      for (const [bucket, key] of [['byModel', e.model], ['bySource', e.source], ['byReason', e.reason], ['byKind', e.kind]]) {
        const b = (out[bucket][key] ??= { calls: 0, totalTokens: 0 })
        b.calls += 1
        b.totalTokens += e.totalTokens
      }
    }
    return out
  }

  function verify() {
    let prevDigest = ZERO
    for (const e of entries) {
      if (e.prevDigest !== prevDigest || entryDigest(e) !== e.digest) return { ok: false, breakAt: e.seq }
      prevDigest = e.digest
    }
    return { ok: true, breakAt: 0, length: entries.length }
  }

  /** Remaining tokens against a cap, for callers that enforce a session budget. */
  function remaining(capTokens) {
    const cap = nonNeg(capTokens)
    return Math.max(0, cap - totals().totalTokens)
  }

  return Object.freeze({ record, totals, verify, remaining, entries: () => entries.slice(), length: () => entries.length })
}

/**
 * Independent validator. Re-derives every claim from the metered trace instead of
 * trusting the competitor: provenance digests are recomputed, evidence digests must be
 * bound to real engine calls (including an evidence-engine attestation), and spend
 * must fit the budget. Never throws.
 */
import { isHex64, provenanceDigest } from './api.mjs'

export const VALIDATOR_ID = 'kratt_independent_validator'

function validate({ submission, trace, budget, caseView } = {}) {
  try {
    if (!submission || submission.status !== 'ok') return { valid: false, reason: 'submission_not_ok' }
    if (!caseView?.candidates?.some((c) => c.id === submission.answer)) return { valid: false, reason: 'answer_not_a_candidate' }
    if (!Array.isArray(trace)) return { valid: false, reason: 'trace_missing' }
    const known = new Map()
    let spent = 0
    for (const { request, result } of trace) {
      spent += Number(result?.computeUnitsUsed) || 0
      if (result?.status !== 'ok') continue
      const recomputed = provenanceDigest({ requestId: request.requestId, engine: request.engine, seed: request.budget.seed, input: request.input, output: result.output })
      if (recomputed !== result.provenanceDigest) return { valid: false, reason: 'provenance_mismatch' }
      known.set(recomputed, request.engine)
    }
    if (spent > budget) return { valid: false, reason: 'budget_exceeded' }
    const ev = submission.evidence
    if (!ev || !Array.isArray(ev.digests) || ev.digests.length === 0) return { valid: false, reason: 'evidence_missing' }
    if (!ev.digests.every((d) => isHex64(d) && known.has(d))) return { valid: false, reason: 'evidence_unbound' }
    if (!ev.digests.some((d) => known.get(d) === 'evidence')) return { valid: false, reason: 'evidence_not_attested' }
    return { valid: true, reason: 'ok' }
  } catch {
    return { valid: false, reason: 'validator_internal_error' }
  }
}

export const INDEPENDENT_VALIDATOR = Object.freeze({ id: VALIDATOR_ID, validate })

/** Request validation. Fail closed on malformed, hostile, or wrong-engine input. */

import { ENGINE_NAMES } from './api.mjs'
import { isPlainObject, isNonEmptyString } from './util.mjs'

const HOSTILE_KEYS = new Set([
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])

const MAX_DEPTH = 32
const MAX_KEYS = 2000
const MAX_ARRAY = 2000
const MAX_STRING = 50_000

function fail(reason) {
  return { ok: false, reason }
}

function scan(value, ancestry, depth, acc) {
  if (acc.reason) return
  if (value === undefined) {
    acc.reason = 'malformed_undefined'
    return
  }
  if (value === null) return
  const typ = typeof value
  if (typ === 'function' || typ === 'symbol' || typ === 'bigint') {
    acc.reason = 'hostile_type'
    return
  }
  if (typ === 'number' && !Number.isFinite(value)) {
    acc.reason = 'nonfinite_number'
    return
  }
  if (typ === 'string' && value.length > MAX_STRING) {
    acc.reason = 'input_too_large'
    return
  }
  if (typ !== 'object') return
  if (ancestry.has(value)) {
    acc.reason = 'circular_input'
    return
  }
  if (depth > MAX_DEPTH) {
    acc.reason = 'input_too_deep'
    return
  }
  ancestry.add(value)
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) {
      acc.reason = 'input_too_large'
      ancestry.delete(value)
      return
    }
    for (const item of value) {
      scan(item, ancestry, depth + 1, acc)
      if (acc.reason) {
        ancestry.delete(value)
        return
      }
    }
    ancestry.delete(value)
    return
  }
  if (!isPlainObject(value)) {
    acc.reason = 'non_plain_input'
    ancestry.delete(value)
    return
  }
  const keys = Object.keys(value)
  if (keys.length > MAX_KEYS) {
    acc.reason = 'input_too_large'
    ancestry.delete(value)
    return
  }
  for (const key of keys) {
    if (HOSTILE_KEYS.has(key)) {
      acc.reason = 'hostile_key'
      ancestry.delete(value)
      return
    }
    scan(value[key], ancestry, depth + 1, acc)
    if (acc.reason) {
      ancestry.delete(value)
      return
    }
  }
  ancestry.delete(value)
}

function validateBudget(budget) {
  if (!isPlainObject(budget)) return 'malformed_budget'
  const { computeUnits, deadlineMs, seed } = budget
  if (!Number.isFinite(computeUnits) || computeUnits <= 0) return 'malformed_budget_computeUnits'
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) return 'malformed_budget_deadlineMs'
  if (typeof seed !== 'string') return 'malformed_budget_seed'
  return null
}

function validateCitation(citation) {
  if (!isPlainObject(citation)) return 'malformed_citation'
  if (!isNonEmptyString(citation.id)) return 'malformed_citation_id'
  if (typeof citation.source !== 'string') return 'malformed_citation_source'
  if (typeof citation.locator !== 'string') return 'malformed_citation_locator'
  if (citation.quoted !== undefined && typeof citation.quoted !== 'string') return 'malformed_citation_quoted'
  return null
}

function validateUncertaintyShape(uncertainty) {
  if (uncertainty === undefined) return null
  if (!isPlainObject(uncertainty)) return 'malformed_uncertainty'
  if (uncertainty.kind !== undefined && typeof uncertainty.kind !== 'string') return 'malformed_uncertainty_kind'
  if (uncertainty.notes !== undefined && !Array.isArray(uncertainty.notes)) return 'malformed_uncertainty_notes'
  if (uncertainty.notes) {
    for (const note of uncertainty.notes) {
      if (typeof note !== 'string') return 'malformed_uncertainty_notes'
    }
  }
  if (uncertainty.bounds !== undefined) {
    if (!isPlainObject(uncertainty.bounds)) return 'malformed_uncertainty_bounds'
  }
  return null
}

function validateClaim(claim) {
  if (!isPlainObject(claim)) return 'malformed_claim'
  if (!isNonEmptyString(claim.id)) return 'malformed_claim_id'
  if (typeof claim.statement !== 'string') return 'malformed_claim_statement'
  if (claim.assumptions !== undefined) {
    if (!Array.isArray(claim.assumptions) || claim.assumptions.some((item) => typeof item !== 'string')) {
      return 'malformed_claim_assumptions'
    }
  }
  if (claim.usedPremises !== undefined) {
    if (!Array.isArray(claim.usedPremises) || claim.usedPremises.some((item) => typeof item !== 'string')) {
      return 'malformed_claim_usedPremises'
    }
  }
  if (claim.citations !== undefined) {
    if (!Array.isArray(claim.citations)) return 'malformed_claim_citations'
    for (const citation of claim.citations) {
      const err = validateCitation(citation)
      if (err) return err
    }
  }
  const uerr = validateUncertaintyShape(claim.uncertainty)
  if (uerr) return uerr
  return null
}

function validateCorpusEntry(entry) {
  if (!isPlainObject(entry)) return 'malformed_corpus_entry'
  if (entry.id !== undefined && !isNonEmptyString(entry.id)) return 'malformed_corpus_id'
  if (typeof entry.source !== 'string') return 'malformed_corpus_source'
  if (typeof entry.locator !== 'string') return 'malformed_corpus_locator'
  if (typeof entry.text !== 'string') return 'malformed_corpus_text'
  return null
}

function validateEngineOutput(engineOutput) {
  if (!isPlainObject(engineOutput)) return 'malformed_engineOutput'
  if (!isPlainObject(engineOutput.result)) return 'malformed_engineOutput_result'
  const result = engineOutput.result
  if (result.status !== undefined && typeof result.status !== 'string') return 'malformed_result_status'
  if (result.citations !== undefined && !Array.isArray(result.citations)) return 'malformed_result_citations'
  if (result.citations) {
    for (const citation of result.citations) {
      const err = validateCitation(citation)
      if (err) return err
    }
  }
  const uerr = validateUncertaintyShape(result.uncertainty)
  if (uerr) return uerr
  if (engineOutput.originatingRequest !== undefined && !isPlainObject(engineOutput.originatingRequest)) {
    return 'malformed_originatingRequest'
  }
  if (engineOutput.authorId !== undefined && typeof engineOutput.authorId !== 'string') {
    return 'malformed_authorId'
  }
  if (engineOutput.validatorId !== undefined && typeof engineOutput.validatorId !== 'string') {
    return 'malformed_validatorId'
  }
  if (engineOutput.approverId !== undefined && typeof engineOutput.approverId !== 'string') {
    return 'malformed_approverId'
  }
  if (engineOutput.replay !== undefined && !isPlainObject(engineOutput.replay)) {
    return 'malformed_replay'
  }
  return null
}

function validateInput(input) {
  if (!isPlainObject(input)) return 'malformed_input'
  const hasClaims = input.claims !== undefined
  const hasEngine = input.engineOutput !== undefined
  if (!hasClaims && !hasEngine) return 'malformed_input_subject'
  if (hasClaims) {
    if (!Array.isArray(input.claims) || input.claims.length === 0) return 'malformed_claims'
    for (const claim of input.claims) {
      const err = validateClaim(claim)
      if (err) return err
    }
  }
  if (hasEngine) {
    const err = validateEngineOutput(input.engineOutput)
    if (err) return err
  }
  if (input.corpus !== undefined) {
    if (!Array.isArray(input.corpus)) return 'malformed_corpus'
    for (const entry of input.corpus) {
      const err = validateCorpusEntry(entry)
      if (err) return err
    }
  }
  if (input.declaredAssumptions !== undefined) {
    if (
      !Array.isArray(input.declaredAssumptions) ||
      input.declaredAssumptions.some((item) => typeof item !== 'string')
    ) {
      return 'malformed_declaredAssumptions'
    }
  }
  if (input.subjectKind !== undefined) {
    if (input.subjectKind !== 'claims' && input.subjectKind !== 'engine_output' && input.subjectKind !== 'both') {
      return 'malformed_subjectKind'
    }
  }
  return null
}

/**
 * @returns {{ ok: true, value: object } | { ok: false, reason: string }}
 */
export function validateRequest(request) {
  try {
    if (request === undefined || request === null || typeof request !== 'object') {
      return fail('malformed_request')
    }
    const acc = { reason: null }
    scan(request, new Set(), 0, acc)
    if (acc.reason) return fail(acc.reason)
    if (!isPlainObject(request)) return fail('malformed_request')

    if (!isNonEmptyString(request.requestId)) return fail('malformed_requestId')

    if (!isNonEmptyString(request.engine)) return fail('malformed_engine')
    if (request.engine !== 'adversarial') {
      if (ENGINE_NAMES.includes(request.engine)) return fail('wrong_engine')
      return fail('wrong_engine')
    }

    const berr = validateBudget(request.budget)
    if (berr) return fail(berr)

    const ierr = validateInput(request.input)
    if (ierr) return fail(ierr)

    if (request.actorId !== undefined && typeof request.actorId !== 'string') {
      return fail('malformed_actorId')
    }
    if (request.humanApproved !== undefined && typeof request.humanApproved !== 'boolean') {
      return fail('malformed_humanApproved')
    }

    return { ok: true, value: request }
  } catch {
    return fail('malformed_request')
  }
}

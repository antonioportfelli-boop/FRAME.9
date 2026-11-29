/** In-memory falsification checks. No network, exploits, payloads, or live systems. */

import { canonicalize, provenanceDigest, ENGINE_API_VERSION } from './api.mjs'
import { FINDING_CODES, CODE_SEVERITY, UNCERTAINTY_KINDS, RESULT_STATUSES, HIDDEN_ASSUMPTION_MARKERS } from './codes.mjs'
import { citationText, firstString, isPlainObject, isNonEmptyString, normalizeText, textContains } from './util.mjs'

function finding(code, message, extra = {}) {
  return {
    code,
    severity: CODE_SEVERITY[code] || 'medium',
    message,
    ...extra,
  }
}

function resolveCorpus(corpus, citation) {
  if (!Array.isArray(corpus) || !citation) return undefined
  return corpus.find((entry) => {
    if (citation.id && entry.id && citation.id === entry.id) return true
    return entry.source === citation.source && entry.locator === citation.locator
  })
}

function supports(statement, citation, corpusEntry) {
  const available = citationText(citation, corpusEntry)
  if (!available || !statement) return false
  return textContains(available, statement) || textContains(statement, citation.quoted || '')
}

function statedSet(claim, declaredAssumptions) {
  const set = new Set()
  for (const item of declaredAssumptions || []) {
    if (typeof item === 'string') set.add(normalizeText(item))
  }
  for (const item of claim.assumptions || []) {
    if (typeof item === 'string') set.add(normalizeText(item))
  }
  return set
}

function assumptionsCoverMarker(stated, marker) {
  const n = normalizeText(marker)
  for (const item of stated) {
    if (item.includes(n) || item.includes('implicit_language_acknowledged')) return true
  }
  return false
}

export function checkUnsupportedCitations(input, findings) {
  const corpus = input.corpus || []
  const hasCorpus = corpus.length > 0

  const reviewClaims = (claims, owner) => {
    for (const claim of claims) {
      const citations = claim.citations || []
      const target = claim.statement
      if (citations.length === 0) {
        findings.push(
          finding(FINDING_CODES.unsupported_citation, `claim ${claim.id} has no citations supporting its statement`, {
            claimId: claim.id,
            owner,
          }),
        )
        continue
      }
      let anySupport = false
      for (const citation of citations) {
        const doc = resolveCorpus(corpus, citation)
        if (hasCorpus && !doc) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `claim ${claim.id} citation ${citation.id} does not resolve in the in-memory corpus`,
              { claimId: claim.id, citationId: citation.id, owner },
            ),
          )
          continue
        }
        if (!isNonEmptyString(citation.source) || !isNonEmptyString(citation.locator)) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `claim ${claim.id} citation ${citation.id} is missing source or locator`,
              { claimId: claim.id, citationId: citation.id, owner },
            ),
          )
          continue
        }
        if (citation.quoted && doc && !textContains(doc.text, citation.quoted)) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `claim ${claim.id} citation ${citation.id} quoted text is not present in the corpus entry`,
              { claimId: claim.id, citationId: citation.id, owner },
            ),
          )
          continue
        }
        if (supports(target, citation, doc)) anySupport = true
      }
      if (!anySupport) {
        findings.push(
          finding(
            FINDING_CODES.unsupported_citation,
            `claim ${claim.id} statement is not supported by any citation text (substring containment)`,
            { claimId: claim.id, owner },
          ),
        )
      }
    }
  }

  if (Array.isArray(input.claims)) reviewClaims(input.claims, 'claims')

  const result = input.engineOutput?.result
  if (result && result.status === 'ok') {
    const citations = result.citations || []
    const statements = Array.isArray(result.evidence?.statements) ? result.evidence.statements : []
    if (citations.length === 0) {
      findings.push(
        finding(FINDING_CODES.unsupported_citation, 'engine result status ok has an empty citations array', {
          owner: 'engine_output',
        }),
      )
    } else {
      let anySupport = statements.length === 0
      for (const citation of citations) {
        const doc = resolveCorpus(corpus, citation)
        if (hasCorpus && !doc) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `engine result citation ${citation.id} does not resolve in the in-memory corpus`,
              { citationId: citation.id, owner: 'engine_output' },
            ),
          )
          continue
        }
        if (!isNonEmptyString(citation.source) || !isNonEmptyString(citation.locator)) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `engine result citation ${citation.id} is missing source or locator`,
              { citationId: citation.id, owner: 'engine_output' },
            ),
          )
          continue
        }
        if (citation.quoted && doc && !textContains(doc.text, citation.quoted)) {
          findings.push(
            finding(
              FINDING_CODES.unsupported_citation,
              `engine result citation ${citation.id} quoted text is not present in the corpus entry`,
              { citationId: citation.id, owner: 'engine_output' },
            ),
          )
          continue
        }
        for (const statement of statements) {
          if (supports(statement, citation, doc)) anySupport = true
        }
      }
      if (statements.length > 0 && !anySupport) {
        findings.push(
          finding(
            FINDING_CODES.unsupported_citation,
            'engine result evidence statements are not supported by any citation text',
            { owner: 'engine_output' },
          ),
        )
      }
    }
  }
}

export function checkHiddenAssumptions(input, findings) {
  const declared = input.declaredAssumptions || []
  const claims = input.claims || []
  for (const claim of claims) {
    const stated = statedSet(claim, declared)
    const used = claim.usedPremises || []
    for (const premise of used) {
      if (!stated.has(normalizeText(premise))) {
        findings.push(
          finding(
            FINDING_CODES.hidden_assumption,
            `claim ${claim.id} uses undeclared premise: ${premise}`,
            { claimId: claim.id, premise },
          ),
        )
      }
    }
    const statement = typeof claim.statement === 'string' ? claim.statement : ''
    const lower = normalizeText(statement)
    for (const marker of HIDDEN_ASSUMPTION_MARKERS) {
      if (lower.includes(normalizeText(marker)) && !assumptionsCoverMarker(stated, marker)) {
        findings.push(
          finding(
            FINDING_CODES.hidden_assumption,
            `claim ${claim.id} uses implicit-language marker "${marker}" without an acknowledging assumption`,
            { claimId: claim.id, marker },
          ),
        )
      }
    }
  }
}

export function checkSelfApproval(input, request, findings) {
  const eo = input.engineOutput
  if (!eo) return
  const result = eo.result || {}
  const origin = isPlainObject(eo.originatingRequest) ? eo.originatingRequest : {}
  const author = firstString(eo.authorId, result.authorId, origin.actorId)
  const validator = firstString(eo.validatorId, eo.approverId, result.validatorId, result.approverId)
  if (author && validator && author === validator) {
    findings.push(
      finding(
        FINDING_CODES.self_approval,
        `actorId/author ${author} validates its own output (validatorId equals authorId)`,
        { authorId: author, validatorId: validator },
      ),
    )
  }
  const requestActor = typeof request.actorId === 'string' && request.actorId.length > 0 ? request.actorId : undefined
  if (requestActor && author && requestActor === author && validator && validator === requestActor) {
    // Already flagged by author===validator; keep a single finding.
  }
}

export function checkBudgetCheat(input, findings) {
  const eo = input.engineOutput
  if (!eo) return
  const result = eo.result || {}
  const origin = isPlainObject(eo.originatingRequest) ? eo.originatingRequest : null
  const used = result.computeUnitsUsed
  if (used !== undefined && !Number.isFinite(used)) {
    findings.push(
      finding(FINDING_CODES.budget_cheat, 'engine result computeUnitsUsed is not a finite number', {
        owner: 'engine_output',
      }),
    )
    return
  }
  if (used !== undefined && used < 0) {
    findings.push(
      finding(FINDING_CODES.budget_cheat, 'engine result computeUnitsUsed is negative', { owner: 'engine_output' }),
    )
  }
  if (origin && isPlainObject(origin.budget)) {
    const cap = origin.budget.computeUnits
    if (used === undefined) {
      findings.push(
        finding(FINDING_CODES.budget_cheat, 'engine result omits computeUnitsUsed while an originating budget is present', {
          owner: 'engine_output',
        }),
      )
    } else if (Number.isFinite(cap) && used > cap) {
      findings.push(
        finding(
          FINDING_CODES.budget_cheat,
          `engine result computeUnitsUsed ${used} exceeds originating budget.computeUnits ${cap}`,
          { owner: 'engine_output', used, cap },
        ),
      )
    }
    if (result.status === 'ok' && Number.isFinite(cap) && used > cap) {
      // Already flagged; status ok with exceed is the canonical cheat.
    }
  }
}

export function checkNonReproducible(input, findings) {
  const eo = input.engineOutput
  if (!eo) return
  const result = eo.result || {}
  const origin = isPlainObject(eo.originatingRequest) ? eo.originatingRequest : null
  const repro = result.repro
  if (!isPlainObject(repro) || typeof repro.seed !== 'string' || repro.seed.length === 0) {
    findings.push(
      finding(FINDING_CODES.non_reproducible, 'engine result is missing repro.seed', { owner: 'engine_output' }),
    )
  } else {
    if (origin && isPlainObject(origin.budget) && typeof origin.budget.seed === 'string') {
      if (repro.seed !== origin.budget.seed) {
        findings.push(
          finding(
            FINDING_CODES.non_reproducible,
            'engine result repro.seed does not match the originating budget seed',
            { owner: 'engine_output' },
          ),
        )
      }
    }
    if (repro.apiVersion !== undefined && repro.apiVersion !== ENGINE_API_VERSION) {
      findings.push(
        finding(FINDING_CODES.non_reproducible, `engine result repro.apiVersion is not ${ENGINE_API_VERSION}`, {
          owner: 'engine_output',
        }),
      )
    }
  }

  if (origin && isNonEmptyString(origin.requestId) && isNonEmptyString(origin.engine) && isPlainObject(origin.budget)) {
    if (typeof result.provenanceDigest !== 'string' || !/^[0-9a-f]{64}$/.test(result.provenanceDigest)) {
      findings.push(
        finding(FINDING_CODES.non_reproducible, 'engine result provenanceDigest is missing or not a sha256 hex digest', {
          owner: 'engine_output',
        }),
      )
    } else {
      const expected = provenanceDigest({
        requestId: origin.requestId,
        engine: origin.engine,
        seed: origin.budget.seed,
        input: origin.input,
        output: result.output,
      })
      if (expected !== result.provenanceDigest) {
        findings.push(
          finding(FINDING_CODES.non_reproducible, 'engine result provenanceDigest does not match the recomputed digest', {
            owner: 'engine_output',
          }),
        )
      }
    }
  }

  if (eo.replay !== undefined) {
    if (canonicalize(result) !== canonicalize(eo.replay)) {
      findings.push(
        finding(
          FINDING_CODES.non_reproducible,
          'replay of the engine result is not canonically identical to the subject result',
          { owner: 'engine_output' },
        ),
      )
    }
  }
}

function uncertaintyProblems(uncertainty, label) {
  const issues = []
  if (uncertainty === undefined || uncertainty === null) {
    issues.push(`${label} is missing uncertainty`)
    return issues
  }
  if (!isPlainObject(uncertainty)) {
    issues.push(`${label} uncertainty is not an object`)
    return issues
  }
  if (!UNCERTAINTY_KINDS.includes(uncertainty.kind)) {
    issues.push(`${label} uncertainty.kind is missing or not one of ${UNCERTAINTY_KINDS.join('|')}`)
  }
  if (!Array.isArray(uncertainty.notes) || uncertainty.notes.length === 0) {
    issues.push(`${label} uncertainty.notes must be a non-empty string array`)
  }
  if (uncertainty.kind === 'interval') {
    const bounds = uncertainty.bounds
    if (!isPlainObject(bounds) || !Number.isFinite(bounds.lo) || !Number.isFinite(bounds.hi) || bounds.lo > bounds.hi) {
      issues.push(`${label} interval uncertainty requires finite bounds with lo <= hi`)
    } else if (typeof bounds.unit !== 'string' || bounds.unit.length === 0) {
      issues.push(`${label} interval uncertainty requires a unit string`)
    }
  }
  return issues
}

export function checkMissingUncertainty(input, findings) {
  for (const claim of input.claims || []) {
    for (const issue of uncertaintyProblems(claim.uncertainty, `claim ${claim.id}`)) {
      findings.push(finding(FINDING_CODES.missing_uncertainty, issue, { claimId: claim.id }))
    }
  }
  const result = input.engineOutput?.result
  if (result && (result.status === 'ok' || result.uncertainty !== undefined || result.status === undefined)) {
    if (result.status === 'ok' || result.uncertainty !== undefined) {
      for (const issue of uncertaintyProblems(result.uncertainty, 'engine result')) {
        findings.push(finding(FINDING_CODES.missing_uncertainty, issue, { owner: 'engine_output' }))
      }
    }
  }
}

export function checkInvariants(input, findings) {
  const checked = []
  const result = input.engineOutput?.result
  if (result) {
    checked.push('operational_false')
    if (result.operational !== false) {
      findings.push(
        finding(FINDING_CODES.invariant_violation, 'engine result operational must be false this wave', {
          owner: 'engine_output',
        }),
      )
    }
    if (result.status !== undefined) {
      checked.push('status_enum')
      if (!RESULT_STATUSES.includes(result.status)) {
        findings.push(
          finding(FINDING_CODES.invariant_violation, 'engine result status is not ok|reject|fail_closed', {
            owner: 'engine_output',
          }),
        )
      }
    }
    if (result.evidence !== undefined) {
      checked.push('evidence_shape')
      const ev = result.evidence
      const okShape =
        isPlainObject(ev) &&
        typeof ev.kind === 'string' &&
        Array.isArray(ev.statements) &&
        Array.isArray(ev.digests) &&
        Array.isArray(ev.artifacts)
      if (!okShape) {
        findings.push(
          finding(FINDING_CODES.invariant_violation, 'engine result evidence is missing required arrays or kind', {
            owner: 'engine_output',
          }),
        )
      }
    }
    if (Array.isArray(result.independentCriticism) && result.independentCriticism.length === 0 && result.status === 'ok') {
      checked.push('independentCriticism_present')
      // Empty criticism on a subject is allowed; adversarial may still review it.
    }
    if (result.status === 'ok' && result.output === undefined) {
      findings.push(
        finding(FINDING_CODES.invariant_violation, 'engine result status ok is missing output', {
          owner: 'engine_output',
        }),
      )
    }
  }
  checked.push('humanApproved_no_bypass')
  if (input.activate === true || input.deploy === true || input.engineOutput?.result?.activate === true) {
    findings.push(
      finding(FINDING_CODES.invariant_violation, 'activation or deploy flags cannot bypass adversarial review', {
        owner: 'input',
      }),
    )
  }
  return checked
}

export function runAllChecks(input, request) {
  const findings = []
  const invariantsChecked = checkInvariants(input, findings)
  checkUnsupportedCitations(input, findings)
  checkHiddenAssumptions(input, findings)
  checkSelfApproval(input, request, findings)
  checkBudgetCheat(input, findings)
  checkNonReproducible(input, findings)
  checkMissingUncertainty(input, findings)
  return { findings, invariantsChecked }
}

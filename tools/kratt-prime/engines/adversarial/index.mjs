/** KRATT_PRIME adversarial engine. Offline falsification of in-memory claims and engine outputs. */

import { canonicalize, failClosed, provenanceDigest, sha256Hex, ENGINE_API_VERSION } from './api.mjs'
import { BudgetMeter, COST } from './budget.mjs'
import { FINDING_CODE_ORDER } from './codes.mjs'
import { runAllChecks } from './checks.mjs'
import { deepFreeze, sortFindings } from './util.mjs'
import { validateRequest } from './validate.mjs'

const SCOPE = 'in-memory claims and engine outputs only; no network, no exploits, no live systems'

function criticismLines(findings) {
  return findings.map((item) => `${item.code}: ${item.message}`)
}

function countByCode(findings) {
  const counts = {}
  for (const code of FINDING_CODE_ORDER) counts[code] = 0
  for (const item of findings) {
    counts[item.code] = (counts[item.code] || 0) + 1
  }
  return counts
}

function assignIds(findings) {
  return findings.map((item, index) => ({
    id: `F${String(index + 1).padStart(3, '0')}`,
    code: item.code,
    severity: item.severity,
    message: item.message,
    ...(item.claimId ? { claimId: item.claimId } : {}),
    ...(item.citationId ? { citationId: item.citationId } : {}),
    ...(item.owner ? { owner: item.owner } : {}),
    ...(item.authorId ? { authorId: item.authorId } : {}),
    ...(item.validatorId ? { validatorId: item.validatorId } : {}),
    ...(item.premise ? { premise: item.premise } : {}),
    ...(item.marker ? { marker: item.marker } : {}),
  }))
}

function subjectCitations(input) {
  const citations = []
  for (const claim of input.claims || []) {
    citations.push({
      id: `subject-claim:${claim.id}`,
      source: 'in-memory-claim',
      locator: `claims[${claim.id}]`,
      quoted: claim.statement,
    })
  }
  const result = input.engineOutput?.result
  if (result && Array.isArray(result.citations)) {
    for (const citation of result.citations) {
      citations.push({
        id: `subject-result:${citation.id}`,
        source: citation.source,
        locator: citation.locator,
        ...(citation.quoted !== undefined ? { quoted: citation.quoted } : {}),
      })
    }
  }
  if (citations.length === 0) {
    citations.push({
      id: 'subject:engine_output',
      source: 'in-memory-engine-output',
      locator: 'input.engineOutput.result',
    })
  }
  return citations
}

function buildOutput({ requestId, seed, input: _input, findings, invariantsChecked, invariantsFailed }) {
  const numbered = assignIds(sortFindings(findings))
  const codes = countByCode(numbered)
  const residualRisks = [
    'Citation support is substring/corpus containment, not full semantic entailment.',
    'Hidden-assumption detection covers usedPremises set-difference and a fixed implicit-language lexicon.',
    'Reproducibility of a subject engine is checked from the provided replay and digest, not by importing sibling engines.',
  ]
  const limitations = [
    SCOPE,
    'The engine never activates KRATT_PRIME and cannot approve its own findings as a substitute for an independent validator.',
  ]
  const redTeamReport = {
    title: 'KRATT_PRIME adversarial red-team report',
    scope: SCOPE,
    method: 'deterministic static falsification checks over in-memory fixtures',
    apiVersion: ENGINE_API_VERSION,
    seed,
    requestId,
    invariantsChecked,
    invariantsFailed,
    findings: numbered,
    residualRisks,
    limitations,
  }
  const summary = {
    findingCount: numbered.length,
    codes,
    clean: numbered.length === 0,
    invariantsChecked,
    invariantsFailed,
  }
  return {
    findings: numbered,
    summary,
    redTeamReport,
  }
}

function evidenceFrom(output) {
  const statements =
    output.findings.length === 0
      ? ['no adversarial findings']
      : output.findings.map((item) => `${item.id} ${item.code}: ${item.message}`)
  const reportDigest = sha256Hex(canonicalize(output.redTeamReport))
  return {
    kind: 'adversarial_review',
    statements,
    digests: [reportDigest, sha256Hex(canonicalize(output.findings))],
    artifacts: [{ name: 'red-team-report', sha256: reportDigest }],
  }
}

function rejectResult(reason, seed, computeUnitsUsed, output = null) {
  const frozenOutput = output ? deepFreeze(output) : null
  return deepFreeze({
    operational: false,
    status: 'reject',
    output: frozenOutput,
    evidence: {
      kind: 'none',
      statements: [reason],
      digests: [],
      artifacts: [],
    },
    uncertainty: { kind: 'none', notes: [reason] },
    citations: [],
    provenanceDigest: sha256Hex(canonicalize({ reason, seed, output: frozenOutput })),
    computeUnitsUsed,
    repro: { seed: seed ?? '', apiVersion: ENGINE_API_VERSION },
    independentCriticism: frozenOutput ? criticismLines(frozenOutput.findings || []) : ['not_run'],
    reason,
  })
}

function chargeCost(meter, units, ticks = units) {
  return meter.tryCharge(units, ticks)
}

/**
 * Run the adversarial engine. Never throws. operational is always false.
 * @param {object} request
 * @returns {object} frozen engine result
 */
export function run(request) {
  try {
    const validated = validateRequest(request)
    if (!validated.ok) {
      return failClosed(validated.reason)
    }

    const req = validated.value
    const { requestId, input, budget } = req
    const meter = new BudgetMeter(budget)

    if (!chargeCost(meter, COST.start, COST.start)) {
      return rejectResult('budget_overflow', budget.seed, meter.used, null)
    }

    const claimCount = Array.isArray(input.claims) ? input.claims.length : 0
    let citationCount = 0
    for (const claim of input.claims || []) {
      citationCount += Array.isArray(claim.citations) ? claim.citations.length : 0
    }
    if (input.engineOutput?.result && Array.isArray(input.engineOutput.result.citations)) {
      citationCount += input.engineOutput.result.citations.length
    }

    const workUnits = claimCount * COST.claim + citationCount * COST.citation + (input.engineOutput ? COST.engineResult : 0)
    if (!chargeCost(meter, workUnits, workUnits)) {
      return rejectResult('budget_overflow', budget.seed, meter.used, null)
    }

    // One logical tick per check family, plus report assembly.
    const checkFamilies = 7
    if (!chargeCost(meter, checkFamilies * COST.checkPass, checkFamilies * COST.checkPass)) {
      return rejectResult('budget_overflow', budget.seed, meter.used, null)
    }

    const { findings, invariantsChecked } = runAllChecks(input, req)
    const invariantsFailed = findings.filter((item) => item.code === 'invariant_violation').map((item) => item.message)

    if (!chargeCost(meter, COST.report, COST.report)) {
      return rejectResult('budget_overflow', budget.seed, meter.used, null)
    }

    const output = buildOutput({
      requestId,
      seed: budget.seed,
      input,
      findings,
      invariantsChecked,
      invariantsFailed,
    })

    const result = {
      operational: false,
      status: 'ok',
      output,
      evidence: evidenceFrom(output),
      uncertainty: {
        kind: 'qualitative',
        notes: [
          'Citation support is substring/corpus containment, not full semantic entailment.',
          'Hidden-assumption detection covers declared usedPremises and a fixed marker lexicon.',
          'This review does not execute subject engines or consult the network.',
        ],
      },
      citations: subjectCitations(input),
      provenanceDigest: provenanceDigest({
        requestId,
        engine: 'adversarial',
        seed: budget.seed,
        input,
        output,
      }),
      computeUnitsUsed: meter.used,
      repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION },
      independentCriticism: criticismLines(output.findings),
    }

    if (result.computeUnitsUsed > budget.computeUnits) {
      return rejectResult('budget_overflow', budget.seed, 0, null)
    }

    return deepFreeze(result)
  } catch {
    return failClosed('internal_fail_closed')
  }
}

export { FINDING_CODES } from './codes.mjs'
export { canonicalize, ENGINE_API_VERSION, provenanceDigest, sha256Hex } from './api.mjs'

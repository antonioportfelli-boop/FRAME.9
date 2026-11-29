/** KRATT_PRIME scientific engine. run() never throws. operational is always false. */

import {
  ENGINE_API_VERSION,
  canonicalize,
  failClosed,
  provenanceDigest,
  sha256Hex,
} from './api.mjs'
import { createBudget } from './budget.mjs'
import { checkCitationList } from './citations.mjs'
import { checkClaimList } from './claims.mjs'
import { deepFreeze } from './plain.mjs'
import { validateProvenance } from './provenance.mjs'
import { inspectRequest } from './request.mjs'
import { createPack, listMethods, verifyPack } from './repro.mjs'
import { normalizeUncertainty } from './uncertainty.mjs'

export { verifyPack, createPack, listMethods }
export { canonicalize, sha256Hex, provenanceDigest, ENGINE_API_VERSION }

const ENGINE = 'scientific'

function rejected(reason, { seed, used, citations = [], uncertainty, requestId, input }) {
  const output = null
  return deepFreeze({
    operational: false,
    status: 'reject',
    output,
    evidence: {
      kind: 'scientific_reject',
      statements: [reason],
      digests: [],
      artifacts: [],
    },
    uncertainty: uncertainty ?? { kind: 'none', notes: [reason] },
    citations,
    provenanceDigest: provenanceDigest({
      requestId: requestId ?? '',
      engine: ENGINE,
      seed: seed ?? '',
      input: input ?? null,
      output,
    }),
    computeUnitsUsed: used,
    repro: { seed: seed ?? '', apiVersion: ENGINE_API_VERSION },
    independentCriticism: ['not_run'],
    reason,
  })
}

function runInner(raw) {
  const inspected = inspectRequest(raw)
  if (!inspected.ok) {
    const seed = typeof raw?.budget?.seed === 'string' ? raw.budget.seed : ''
    const closed = failClosed(inspected.reason, {
      repro: { seed, apiVersion: ENGINE_API_VERSION },
    })
    return closed
  }

  const req = inspected.request
  const seed = req.budget.seed
  const budget = createBudget(req.budget)

  if (!budget.charge(2)) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      requestId: req.requestId,
      input: req.input,
    })
  }

  const citationsResult = checkCitationList(req.input.citations)
  if (!budget.charge(1 + (Array.isArray(req.input.citations) ? req.input.citations.length : 0))) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      requestId: req.requestId,
      input: req.input,
    })
  }
  if (!citationsResult.ok) {
    return rejected(citationsResult.reason, {
      seed,
      used: budget.used(),
      requestId: req.requestId,
      input: req.input,
    })
  }

  const claimsResult = checkClaimList(req.input.claims, citationsResult.byId)
  if (!budget.charge(1 + (Array.isArray(req.input.claims) ? req.input.claims.length : 0))) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }
  if (!claimsResult.ok) {
    return rejected(claimsResult.reason, {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }

  const provenanceResult = validateProvenance({
    nodes: req.input.provenance?.nodes,
    claims: claimsResult.claims,
    citationById: citationsResult.byId,
  })
  if (!budget.charge(1 + (Array.isArray(req.input.provenance?.nodes) ? req.input.provenance.nodes.length : 0))) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }
  if (!provenanceResult.ok) {
    return rejected(provenanceResult.reason, {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }

  const uncertaintyResult = normalizeUncertainty(req.input.uncertainty)
  if (!budget.charge(1)) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }
  if (!uncertaintyResult.ok) {
    return rejected(uncertaintyResult.reason, {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      requestId: req.requestId,
      input: req.input,
    })
  }

  const methodId =
    req.input.methodId === undefined ? 'scientific-output-digest' : req.input.methodId
  const packed = createPack({ seed, input: req.input, methodId })
  if (!budget.charge(2)) {
    return rejected('budget_overflow', {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      uncertainty: uncertaintyResult.uncertainty,
      requestId: req.requestId,
      input: req.input,
    })
  }
  if (!packed.ok) {
    return rejected(packed.reason, {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      uncertainty: uncertaintyResult.uncertainty,
      requestId: req.requestId,
      input: req.input,
    })
  }

  const verified = verifyPack(packed.pack, req.input)
  if (!verified.ok) {
    return rejected('pack_self_verify_failed', {
      seed,
      used: budget.used(),
      citations: citationsResult.citations,
      uncertainty: uncertaintyResult.uncertainty,
      requestId: req.requestId,
      input: req.input,
    })
  }

  const output = {
    claims: claimsResult.claims,
    citations: citationsResult.citations,
    provenance: {
      dag: 'source->transform->claim',
      nodes: provenanceResult.nodes,
      edges: provenanceResult.edges,
      digest: provenanceResult.digest,
    },
    uncertainty: uncertaintyResult.uncertainty,
    pack: packed.pack,
    methodOutput: packed.output,
  }

  const statements = claimsResult.claims.map((c) => c.statement)
  const artifactSha = sha256Hex(canonicalize(packed.pack))
  const result = {
    operational: false,
    status: 'ok',
    output,
    evidence: {
      kind: 'scientific',
      statements,
      digests: [provenanceResult.digest, packed.pack.inputDigest, packed.pack.outputDigest],
      artifacts: [{ name: 'repro-pack', sha256: artifactSha }],
    },
    uncertainty: uncertaintyResult.uncertainty,
    citations: citationsResult.citations,
    provenanceDigest: provenanceDigest({
      requestId: req.requestId,
      engine: ENGINE,
      seed,
      input: req.input,
      output,
    }),
    computeUnitsUsed: budget.used(),
    repro: { seed, apiVersion: ENGINE_API_VERSION },
    independentCriticism: ['not_run'],
  }

  if (result.computeUnitsUsed > req.budget.computeUnits) {
    return rejected('budget_overflow', {
      seed,
      used: req.budget.computeUnits,
      citations: citationsResult.citations,
      uncertainty: uncertaintyResult.uncertainty,
      requestId: req.requestId,
      input: req.input,
    })
  }

  return deepFreeze(result)
}

export function run(request) {
  try {
    return runInner(request)
  } catch {
    return failClosed('engine_exception')
  }
}

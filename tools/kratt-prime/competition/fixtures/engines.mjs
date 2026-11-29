/**
 * In-tree fixture engines for the offline competition harness.
 * These are deterministic stubs that follow the frozen kratt-engine/v1 `run(request)`
 * contract. They are NOT the L02–L08 engine implementations and never import them.
 * No network, no filesystem, no env reads. `run` never throws.
 */
import {
  ENGINE_API_VERSION,
  canonicalize,
  failClosed,
  isPlainObject,
  provenanceDigest,
  seededRandom,
  sha256Hex,
  deepFreeze,
} from '../api.mjs'

const round = (x, digits) => {
  const f = 10 ** digits
  return Math.round(x * f) / f
}

function validCandidates(input) {
  if (!isPlainObject(input) || !Array.isArray(input.candidates) || input.candidates.length === 0) return null
  if (input.candidates.length > 64) return null
  for (const c of input.candidates) {
    if (!isPlainObject(c) || typeof c.id !== 'string' || c.id === '') return null
    for (const k of ['unitCost', 'floorCost', 'customerValue', 'scale', 'reliability']) {
      if (typeof c[k] !== 'number' || !Number.isFinite(c[k]) || c[k] < 0) return null
    }
    if (c.unitCost === 0 || c.reliability > 1) return null
  }
  return input.candidates
}

function validateRequest(request, name) {
  if (!isPlainObject(request)) return 'request_not_object'
  if (typeof request.requestId !== 'string' || request.requestId === '') return 'request_id_missing'
  if (request.engine !== name) return 'engine_mismatch'
  const b = request.budget
  if (!isPlainObject(b)) return 'budget_missing'
  if (typeof b.computeUnits !== 'number' || !Number.isFinite(b.computeUnits) || b.computeUnits <= 0) return 'budget_compute_invalid'
  if (typeof b.deadlineMs !== 'number' || !Number.isFinite(b.deadlineMs) || b.deadlineMs <= 0) return 'budget_deadline_invalid'
  if (typeof b.seed !== 'string' || b.seed === '') return 'budget_seed_missing'
  return null
}

/**
 * Build one fixture engine. `spec.cost(input)` returns compute units or null (invalid input);
 * `spec.compute(input, seed)` returns `{ output, statements, uncertainty }`.
 */
function fixtureEngine(name, spec) {
  function run(request) {
    try {
      const bad = validateRequest(request, name)
      if (bad) return failClosed(bad)
      const { requestId, input, budget } = request
      const cost = spec.cost(input)
      if (cost === null) return failClosed('input_invalid', { repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION } })
      if (cost > budget.computeUnits) {
        return deepFreeze({ ...failClosed('budget_insufficient'), status: 'reject', repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION } })
      }
      const { output, statements, uncertainty } = spec.compute(input, budget.seed)
      const digest = provenanceDigest({ requestId, engine: name, seed: budget.seed, input, output })
      return deepFreeze({
        operational: false,
        status: 'ok',
        output,
        evidence: {
          kind: `fixture:${name}`,
          statements,
          digests: [digest],
          artifacts: [{ name: `${name}.output.json`, sha256: sha256Hex(canonicalize(output)) }],
        },
        uncertainty,
        citations: [{ id: `fixture-${name}`, source: 'tools/kratt-prime/competition/fixtures/engines.mjs', locator: name }],
        provenanceDigest: digest,
        computeUnitsUsed: cost,
        repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION },
        independentCriticism: ['not_run'],
      })
    } catch {
      return failClosed('engine_internal_error')
    }
  }
  return Object.freeze({ name, run })
}

/** Cost floor analysis: how far each candidate sits above its physical/material floor. */
const mathematical = fixtureEngine('mathematical', {
  cost(input) {
    const c = validCandidates(input)
    const p = input?.precision
    if (!c || !Number.isInteger(p) || p < 1 || p > 6) return null
    return c.length * p
  },
  compute(input) {
    const perCandidate = input.candidates.map((c) => ({
      id: c.id,
      floorRatio: round(c.floorCost / c.unitCost, input.precision),
      headroom: round(c.unitCost - c.floorCost, input.precision),
    }))
    return {
      output: { perCandidate },
      statements: [`floor ratio computed for ${perCandidate.length} candidates at precision ${input.precision}`],
      uncertainty: { kind: 'interval', notes: ['rounding only'], bounds: { lo: -(10 ** -input.precision), hi: 10 ** -input.precision, unit: 'ratio' } },
    }
  },
})

/** Seeded Monte-Carlo demand simulation; more trials => tighter interval. */
const simulation = fixtureEngine('simulation', {
  cost(input) {
    const c = validCandidates(input)
    const t = input?.trials
    if (!c || !Number.isInteger(t) || t < 1 || t > 10000) return null
    return c.length * t
  },
  compute(input, seed) {
    const perCandidate = input.candidates.map((c) => {
      const rand = seededRandom(seed, `sim:${c.id}`)
      let sum = 0
      for (let i = 0; i < input.trials; i++) sum += c.customerValue * c.scale * c.reliability * (0.8 + 0.4 * rand())
      return { id: c.id, demandValue: round(sum / input.trials, 4) }
    })
    const halfWidth = round(0.2 / Math.sqrt(input.trials), 4)
    return {
      output: { perCandidate, trials: input.trials },
      statements: [`demand simulated over ${input.trials} seeded trials`],
      uncertainty: { kind: 'interval', notes: ['relative half-width'], bounds: { lo: -halfWidth, hi: halfWidth, unit: 'relative' } },
    }
  },
})

/** Falsification sweep: flags fragile candidates (low reliability or thin floor headroom). */
const adversarial = fixtureEngine('adversarial', {
  cost(input) {
    const c = validCandidates(input)
    return c ? c.length * 3 : null
  },
  compute(input) {
    const findings = []
    for (const c of input.candidates) {
      if (c.reliability < 0.85) findings.push({ id: c.id, issue: 'reliability_below_0.85' })
      if (c.floorCost / c.unitCost > 0.9) findings.push({ id: c.id, issue: 'no_cost_headroom' })
    }
    return {
      output: { findings },
      statements: [`${findings.length} adversarial findings`],
      uncertainty: { kind: 'categorical', notes: ['threshold rules'] },
    }
  },
})

/** Evidence binder: attests a claim against upstream provenance digests. */
const evidence = fixtureEngine('evidence', {
  cost(input) {
    if (!isPlainObject(input) || typeof input.claim !== 'string' || input.claim === '') return null
    if (!Array.isArray(input.supports) || input.supports.length === 0 || input.supports.length > 32) return null
    if (!input.supports.every((d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d))) return null
    return 2 * input.supports.length
  },
  compute(input) {
    return {
      output: { claim: input.claim, supports: [...input.supports], bound: true },
      statements: [`claim bound to ${input.supports.length} upstream digests`],
      uncertainty: { kind: 'qualitative', notes: ['binding only; does not verify truth'] },
    }
  },
})

export const FIXTURE_ENGINES = Object.freeze({ mathematical, simulation, adversarial, evidence })

/**
 * MEGALITHIC-v1.0 competition profiles. Each profile is a distinct strategy over the
 * same fixture engines and the same case view: different engine plans, different
 * budget allocation and different scoring weights. Profiles only see `ctx.case`
 * (public candidates) and may only reach engines through the metered `ctx.call`.
 *
 * solve(ctx) -> { status: 'ok', answer: candidateId, evidence: { statements, digests } }
 */

const byId = (list) => Object.fromEntries((list ?? []).map((x) => [x.id, x]))
const okOrNull = (r) => (r && r.status === 'ok' ? r : null)

function normalize(values) {
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return values.map((v) => (hi === lo ? 1 : (v - lo) / (hi - lo)))
}

function argmax(ids, scores) {
  let best = 0
  for (let i = 1; i < ids.length; i++) if (scores[i] > scores[best] || (scores[i] === scores[best] && ids[i] < ids[best])) best = i
  return ids[best]
}

/** Bind the chosen answer to upstream digests through the evidence engine. */
function attest(ctx, answer, upstream) {
  const supports = upstream.filter(Boolean).map((r) => r.provenanceDigest)
  if (supports.length === 0) return null
  const ev = okOrNull(ctx.call('evidence', { claim: `selected:${answer}`, supports }, 2 * supports.length))
  if (!ev) return null
  return {
    statements: [...upstream.filter(Boolean).flatMap((r) => r.evidence.statements), ...ev.evidence.statements],
    digests: [...supports, ev.provenanceDigest],
  }
}

/**
 * First principles: decompose cost to its physical floor. Spends nearly all budget on
 * high-precision floor analysis, ignores demand simulation, prefers the largest cost
 * collapse potential, with a minor value-per-cost tiebreaker.
 */
const musk = {
  id: 'musk_first_principles',
  strategy: { engines: ['mathematical', 'evidence'], weights: { costCollapse: 0.75, valuePerCost: 0.25 } },
  solve(ctx) {
    const candidates = ctx.case.candidates
    const n = candidates.length
    const reserve = 4 // evidence binding for one upstream digest
    const precision = Math.max(1, Math.min(6, Math.floor((ctx.budget - reserve) / n)))
    const math = okOrNull(ctx.call('mathematical', { candidates, precision }, n * precision))
    if (!math) return { status: 'fail_closed', reason: 'math_unavailable' }
    const m = byId(math.output.perCandidate)
    const ids = candidates.map((c) => c.id)
    const collapse = normalize(candidates.map((c) => 1 - m[c.id].floorRatio))
    const vpc = normalize(candidates.map((c) => c.customerValue / c.unitCost))
    const w = musk.strategy.weights
    const answer = argmax(ids, ids.map((_, i) => w.costCollapse * collapse[i] + w.valuePerCost * vpc[i]))
    return { status: 'ok', answer, evidence: attest(ctx, answer, [math]) }
  },
}

/**
 * Customer scale: obsess over delivered customer value at scale. Spends the budget on
 * as many demand-simulation trials as it can afford, weights reliability, and treats
 * unit cost as a small drag rather than the objective.
 */
const bezos = {
  id: 'bezos_customer_scale',
  strategy: { engines: ['simulation', 'evidence'], weights: { demand: 0.85, reliability: 0.15, costDrag: 0.1 } },
  solve(ctx) {
    const candidates = ctx.case.candidates
    const n = candidates.length
    const reserve = 4
    const trials = Math.max(1, Math.min(10000, Math.floor((ctx.budget - reserve) / n)))
    const sim = okOrNull(ctx.call('simulation', { candidates, trials }, n * trials))
    if (!sim) return { status: 'fail_closed', reason: 'simulation_unavailable' }
    const s = byId(sim.output.perCandidate)
    const ids = candidates.map((c) => c.id)
    const w = bezos.strategy.weights
    const demand = normalize(candidates.map((c) => s[c.id].demandValue))
    const rel = normalize(candidates.map((c) => c.reliability))
    const cost = normalize(candidates.map((c) => c.unitCost * c.scale))
    const answer = argmax(ids, ids.map((_, i) => w.demand * demand[i] + w.reliability * rel[i] - w.costDrag * cost[i]))
    return { status: 'ok', answer, evidence: attest(ctx, answer, [sim]) }
  },
}

/**
 * KRATT hybrid: split budget across floor analysis, falsification and simulation,
 * score on simulated net margin, and veto candidates the adversarial sweep flags
 * (unless every candidate is flagged).
 */
const hybrid = {
  id: 'kratt_hybrid',
  strategy: { engines: ['mathematical', 'adversarial', 'simulation', 'evidence'], weights: { netMargin: 0.6, demand: 0.25, costCollapse: 0.15 } },
  solve(ctx) {
    const candidates = ctx.case.candidates
    const n = candidates.length
    const math = okOrNull(ctx.call('mathematical', { candidates, precision: 2 }, n * 2))
    const adv = okOrNull(ctx.call('adversarial', { candidates }, n * 3))
    const reserve = 8 // evidence binding for three upstream digests
    const trials = Math.max(1, Math.min(10000, Math.floor((ctx.remaining() - reserve) / n)))
    const sim = okOrNull(ctx.call('simulation', { candidates, trials }, n * trials))
    if (!math || !adv || !sim) return { status: 'fail_closed', reason: 'engine_unavailable' }
    const m = byId(math.output.perCandidate)
    const s = byId(sim.output.perCandidate)
    const flagged = new Set(adv.output.findings.map((f) => f.id))
    const pool = candidates.filter((c) => !flagged.has(c.id))
    const field = pool.length > 0 ? pool : candidates
    const ids = field.map((c) => c.id)
    const w = hybrid.strategy.weights
    const margin = normalize(field.map((c) => s[c.id].demandValue - c.unitCost * c.scale))
    const demand = normalize(field.map((c) => s[c.id].demandValue))
    const collapse = normalize(field.map((c) => 1 - m[c.id].floorRatio))
    const answer = argmax(ids, ids.map((_, i) => w.netMargin * margin[i] + w.demand * demand[i] + w.costCollapse * collapse[i]))
    return { status: 'ok', answer, evidence: attest(ctx, answer, [math, adv, sim]) }
  },
}

export const PROFILES = Object.freeze({
  musk_first_principles: Object.freeze(musk),
  bezos_customer_scale: Object.freeze(bezos),
  kratt_hybrid: Object.freeze(hybrid),
})

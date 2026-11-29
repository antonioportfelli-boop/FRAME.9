/**
 * KRATT_PRIME offline reasoning engine (BUILD-25K L02).
 *
 * run(request) follows /workspace/command/build-25k/ENGINE-API.md (kratt-engine/v1):
 * never throws, `operational: false`, deterministic on budget.seed, fail_closed
 * on malformed/hostile/wrong-engine input, `reject` on logical budget overflow.
 * No network, no environment reads, no child processes, no eval, no fs writes.
 */
import { canonicalize, ENGINE_API_VERSION, failClosed, provenanceDigest, sha256Hex } from './api.mjs'
import { compareHypotheses, critic, evaluateHypothesis, heuristicRater } from './argument.mjs'
import { BudgetError, createMeter, InputError, RaterError } from './errors.mjs'
import { checkDerivation, show } from './logic.mjs'
import { normalizeInput, normalizeRequest, sanitize } from './schema.mjs'

export const ENGINE = 'reasoning'

function deepFreeze(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    Object.values(v).forEach(deepFreeze)
  }
  return v
}

function rejectBudget(code, used, seed) {
  return deepFreeze({
    operational: false,
    status: 'reject',
    output: null,
    evidence: { kind: 'none', statements: [], digests: [], artifacts: [] },
    uncertainty: { kind: 'none', notes: [code] },
    citations: [],
    provenanceDigest: sha256Hex(`${code}:${seed}:${used}`),
    computeUnitsUsed: used,
    repro: { seed, apiVersion: ENGINE_API_VERSION },
    independentCriticism: ['not_run'],
    reason: code,
  })
}

/** Raters must be { id: string, rate(features) -> number in [0, 1] }. Returns an array or an error code. */
function checkRaters(raters) {
  if (raters === undefined) return [heuristicRater]
  if (!Array.isArray(raters) || raters.length === 0 || raters.length > 8) return 'invalid_rater_config'
  const ids = new Set()
  for (const r of raters) {
    if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || typeof r.rate !== 'function' || ids.has(r.id)) return 'invalid_rater_config'
    ids.add(r.id)
  }
  return Object.freeze(raters.map((r) => Object.freeze({ id: r.id, rate: r.rate })))
}

function execute(request, raters) {
  const req = normalizeRequest(sanitize(request))
  const { requestId, engine, budget, actorId } = req
  const meter = createMeter(budget.computeUnits, budget.deadlineMs)
  try {
    // Shape checks run on an unbounded counter so malformed input is always fail_closed,
    // then their cost is charged to the real budget.
    const parseMeter = createMeter()
    const input = normalizeInput(req.input, parseMeter)
    meter.tick(parseMeter.used)

    const ctx = {
      premises: new Map(input.premises.map((p) => [p.id, p])),
      assumptions: new Map(input.assumptions.map((a) => [a.id, a])),
    }
    const derivations = input.derivations.map((d) => checkDerivation(d, ctx, meter))
    const evals = input.hypotheses.map((h) =>
      evaluateHypothesis(h, { raters, meter, assumptions: ctx.assumptions, derivations: new Map(derivations.map((d) => [d.id, d])) }),
    )
    const compare = compareHypotheses(evals, budget.seed, meter)

    const cited = new Set([
      ...input.hypotheses.flatMap((h) => {
        const nodes = []
        const walk = (o) => {
          nodes.push(o)
          o.objections.forEach(walk)
        }
        h.objections.forEach(walk)
        return [...h.warrants, ...nodes].flatMap((n) => n.backing.map((b) => b.source))
      }),
      ...input.premises.map((p) => p.source),
    ])
    const citations = input.sources.filter((s) => cited.has(s.id)).map((s) => ({ ...s }))
    const assumptionRegister = input.assumptions.map((a) => ({
      id: a.id,
      text: a.text,
      confidence: a.confidence,
      formula: a.formula ? show(a.formula) : null,
      usedBy: evals.filter((e) => e.assumptionsUsed.includes(a.id)).map((e) => e.id),
    }))
    const review = critic({ evals, derivations, assumptions: input.assumptions, compare, citations }, { actorId }, meter)

    const hypotheses = evals.map(({ gateNotes: _g, unbacked: _u, unansweredStrong: _s, claim, ...rest }) => ({
      ...rest,
      claim: { text: claim.text, formula: claim.formula ? show(claim.formula) : null },
    }))
    const output = {
      question: input.question,
      assumptions: assumptionRegister,
      derivations: derivations.map(({ goalFormula: _f, ...d }) => d),
      hypotheses,
      compare,
      critic: review,
      validation: { validated: false, reason: 'separate_validator_required' },
      raters: raters.map((r) => r.id),
    }
    const leader = evals.find((e) => e.id === compare.leader)
    const notes = [
      `leader ${leader.id} ${leader.verdict} at net ${leader.net}; interval [${leader.bounds.lo}, ${leader.bounds.hi}]`,
      ...leader.residualUncertainty.map((r) => `residual: ${r}`),
      ...evals.flatMap((e) => e.reversals.map((r) => `${e.id} verdict reversed ${r.from} -> ${r.to} by ${r.by}`)),
      ...(citations.length === 0 ? ['citations empty: no backing or premise referenced a registered source'] : []),
    ]
    const outputDigest = sha256Hex(canonicalize(output))
    return deepFreeze({
      operational: false,
      status: 'ok',
      output,
      evidence: {
        kind: 'structured_argument',
        statements: [
          ...evals.map((e) => `hypothesis ${e.id}: ${e.verdict} (net ${e.net}, support ${e.support}, attack ${e.attack})`),
          ...derivations.map((d) => `derivation ${d.id}: ${d.valid ? 'valid' : `invalid (${d.reason})`} for ${d.goal}`),
          ...evals.flatMap((e) => e.reversals.map((r) => `reversal ${e.id}: ${r.from} -> ${r.to} by ${r.by} [${r.digest}]`)),
        ],
        digests: [...derivations.map((d) => sha256Hex(canonicalize(d))), ...hypotheses.map((h) => sha256Hex(canonicalize(h)))],
        artifacts: [{ name: 'reasoning-output.json', sha256: outputDigest }],
      },
      uncertainty: { kind: 'interval', notes, bounds: { lo: leader.bounds.lo, hi: leader.bounds.hi, unit: 'net_support' } },
      citations,
      provenanceDigest: provenanceDigest({ requestId, engine, seed: budget.seed, input: req.input, output }),
      computeUnitsUsed: meter.used,
      repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION },
      independentCriticism: review.findings,
    })
  } catch (e) {
    if (e instanceof BudgetError) return rejectBudget(e.code, meter.used, budget.seed)
    throw e
  }
}

/**
 * Build an engine with pluggable raters (default: deterministic heuristic).
 * Returns { run, validate }. Neither throws.
 */
export function createEngine(options = {}) {
  let raters
  try {
    raters = checkRaters(options?.raters)
  } catch {
    raters = 'invalid_rater_config'
  }

  function run(request) {
    if (typeof raters === 'string') return failClosed(raters)
    try {
      return execute(request, raters)
    } catch (e) {
      if (e instanceof InputError || e instanceof RaterError) return failClosed(e.code)
      return failClosed('internal_error')
    }
  }

  /**
   * Independent validation, separate from run(). Requires a validator id that
   * differs from the request author (`actorId`). Replays the request with this
   * engine and, when `validatorRaters` are given, re-rates independently and
   * requires verdict agreement. Never throws; never mutates the result.
   */
  function validate(args) {
    const deny = (reason, extra = {}) => deepFreeze({ validated: false, reason, ...extra })
    try {
      if (args === null || typeof args !== 'object') return deny('malformed_validation_request')
      const { request, result, validatorId, validatorRaters } = args
      const authorId = request?.actorId
      if (typeof validatorId !== 'string' || !validatorId) return deny('validator_id_required')
      if (typeof authorId !== 'string' || !authorId) return deny('author_id_required')
      if (authorId === validatorId) return deny('self_validation_forbidden', { authorId, validatorId })
      if (result?.status !== 'ok') return deny('result_not_ok')
      const replay = run(request)
      if (canonicalize(replay) !== canonicalize(result)) return deny('replay_mismatch', { authorId, validatorId })
      let disagreements = []
      if (validatorRaters !== undefined) {
        const independent = createEngine({ raters: validatorRaters }).run(request)
        if (independent.status !== 'ok') return deny(`independent_run_${independent.status}`, { authorId, validatorId })
        disagreements = result.output.hypotheses
          .filter((h) => independent.output.hypotheses.find((x) => x.id === h.id).verdict !== h.verdict)
          .map((h) => h.id)
        if (disagreements.length) return deny('validator_verdict_disagreement', { authorId, validatorId, disagreements })
      }
      return deepFreeze({ validated: true, reason: 'independent_replay_agrees', authorId, validatorId, provenanceDigest: result.provenanceDigest })
    } catch {
      return deny('validator_error')
    }
  }

  return Object.freeze({ run, validate })
}

const defaultEngine = createEngine()
export const run = defaultEngine.run
export const validate = defaultEngine.validate
export { critic, heuristicRater } from './argument.mjs'
export { applyRule, checkDerivation, RULES } from './logic.mjs'

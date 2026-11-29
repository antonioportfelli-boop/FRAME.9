/**
 * KRATT_PRIME simulation engine, `run(request)` per kratt-engine/v1.
 * Offline, deterministic on budget.seed, never throws, operational=false.
 *
 * input: { model: 'bounded_queue'|'sir', params: {...}, horizon: int, script?: [{at, type, payload}] }
 * Budget: each processed event is one compute unit and one logical millisecond, so
 * the tick limit is min(floor(computeUnits), floor(deadlineMs)). No wall clock is read.
 * If events remain at or before the horizon when the limit is hit, the result is
 * status 'reject' with partial computeUnitsUsed and output null (never a silent overrun).
 */
import { ENGINE_API_VERSION, canonicalize, failClosed, provenanceDigest, sha256Hex } from './api.mjs'
import { KERNEL_VERSION, Simulator } from './kernel.mjs'
import { MODELS, validateParams, validateScript } from './models.mjs'
import { RNG_ALGORITHM } from './rng.mjs'

export const ENGINE = 'simulation'
const MAX_DEPTH = 8
const MAX_NODES = 5000
const MAX_HORIZON = 1_000_000_000
const SCRIPT_PRIORITY = -1 // script events run before model events at the same tick
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const REQUEST_KEYS = new Set(['requestId', 'engine', 'input', 'budget', 'actorId', 'humanApproved'])
const INPUT_KEYS = new Set(['model', 'params', 'horizon', 'script'])

const CITATIONS = {
  rng: { id: 'sfc32', source: 'C. Doty-Humphrey, PractRand: sfc32 Small Fast Counting generator', locator: 'https://pracrand.sourceforge.net/RNG_engines.txt' },
  bounded_queue: { id: 'kendall-1953', source: 'D. G. Kendall, Stochastic Processes Occurring in the Theory of Queues and their Analysis by the Method of the Imbedded Markov Chain, Ann. Math. Statist. 24(3), 1953', locator: 'doi:10.1214/aoms/1177728975' },
  sir: { id: 'kermack-mckendrick-1927', source: 'W. O. Kermack, A. G. McKendrick, A Contribution to the Mathematical Theory of Epidemics, Proc. R. Soc. Lond. A 115, 1927', locator: 'doi:10.1098/rspa.1927.0118' },
  gillespie: { id: 'gillespie-1977', source: 'D. T. Gillespie, Exact Stochastic Simulation of Coupled Chemical Reactions, J. Phys. Chem. 81(25), 1977', locator: 'doi:10.1021/j100540a008' },
}

/** Reject non-plain, accessor, cyclic, too deep/large, non-finite or prototype-polluting data. */
function hostile(value, depth = 0, seen = new Set(), count = { n: 0 }) {
  if (++count.n > MAX_NODES) return 'too_large'
  if (depth > MAX_DEPTH) return 'too_deep'
  const t = typeof value
  if (value === null || t === 'string' || t === 'boolean') return null
  if (t === 'number') return Number.isFinite(value) ? null : 'non_finite_number'
  if (t !== 'object') return `forbidden_type:${t}`
  if (seen.has(value)) return 'cyclic'
  seen.add(value)
  const proto = Object.getPrototypeOf(value)
  if (Array.isArray(value) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return 'non_plain_object'
  if (Object.getOwnPropertySymbols(value).length) return 'symbol_keys'
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (Array.isArray(value) && k === 'length') continue
    if (FORBIDDEN_KEYS.has(k)) return `forbidden_key:${k}`
    if (!('value' in d)) return 'accessor_property'
    const r = hostile(d.value, depth + 1, seen, count)
    if (r) return r
  }
  seen.delete(value)
  return null
}

function validate(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return 'request_not_object'
  const h = hostile(request)
  if (h) return `hostile:${h}`
  for (const k of Object.keys(request)) if (!REQUEST_KEYS.has(k)) return `unknown_request_key:${k}`
  const { requestId, engine, input, budget } = request
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 256) return 'bad_request_id'
  if (engine !== ENGINE) return 'wrong_engine'
  if ('actorId' in request && typeof request.actorId !== 'string') return 'bad_actor_id'
  if ('humanApproved' in request && typeof request.humanApproved !== 'boolean') return 'bad_human_approved'
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)) return 'bad_budget'
  for (const k of Object.keys(budget)) if (!['computeUnits', 'deadlineMs', 'seed'].includes(k)) return `unknown_budget_key:${k}`
  if (typeof budget.computeUnits !== 'number' || !(budget.computeUnits > 0)) return 'bad_compute_units'
  if (typeof budget.deadlineMs !== 'number' || !(budget.deadlineMs > 0)) return 'bad_deadline'
  if (typeof budget.seed !== 'string' || budget.seed.length > 256) return 'bad_seed'
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input_not_object'
  for (const k of Object.keys(input)) if (!INPUT_KEYS.has(k)) return `unknown_input_key:${k}`
  if (typeof input.model !== 'string' || !Object.hasOwn(MODELS, input.model)) return 'unknown_model'
  if (!Number.isSafeInteger(input.horizon) || input.horizon < 1 || input.horizon > MAX_HORIZON) return 'bad_horizon'
  const model = MODELS[input.model]
  return validateParams(model, input.params) ?? validateScript(model, input.script, input.horizon)
}

function deepFreeze(v) {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) deepFreeze(x)
    Object.freeze(v)
  }
  return v
}

/** Build a simulator for a validated input (exported for tests and replay tooling). */
export function buildSimulator(input, seed) {
  const model = MODELS[input.model]
  const sim = new Simulator(model, { seed })
  model.init(sim, input.params)
  for (const ev of input.script ?? []) sim.schedule(ev.at, ev.type, ev.payload ?? {}, SCRIPT_PRIORITY)
  return sim
}

export function run(request) {
  let reason
  try {
    reason = validate(request)
  } catch {
    reason = 'validation_threw'
  }
  if (reason) return failClosed(reason)
  try {
    const { requestId, input, budget } = request
    const seed = budget.seed
    const model = MODELS[input.model]
    const limit = Math.floor(Math.min(budget.computeUnits, budget.deadlineMs))
    const sim = buildSimulator(input, seed)
    const stop = sim.run({ until: input.horizon, maxTicks: limit })
    const repro = { seed, apiVersion: ENGINE_API_VERSION }

    if (stop.reason === 'budget_exhausted') {
      return deepFreeze({
        operational: false,
        status: 'reject',
        output: null,
        evidence: { kind: 'none', statements: [`budget_exhausted after ${sim.ticks} ticks at clock ${sim.now} < horizon ${input.horizon}`], digests: [], artifacts: [] },
        uncertainty: { kind: 'none', notes: ['no result: tick budget exhausted before horizon'] },
        citations: [],
        provenanceDigest: provenanceDigest({ requestId, engine: ENGINE, seed, input, output: null }),
        computeUnitsUsed: sim.ticks,
        repro,
        independentCriticism: ['not_run'],
        reason: 'budget_exhausted',
      })
    }

    const checks = model.invariants(sim.entities)
    const failed = checks.filter(([, ok]) => !ok).map(([name]) => name)
    if (failed.length) return failClosed(`invariant_violated:${failed.join(',')}`)

    const snap = sim.snapshot()
    const snapshotDigest = sha256Hex(canonicalize(snap))
    const output = {
      model: model.name,
      kernel: KERNEL_VERSION,
      rngAlgorithm: RNG_ALGORITHM,
      stopReason: stop.reason,
      horizon: input.horizon,
      clock: sim.now,
      ticks: sim.ticks,
      rngDraws: sim.rng.draws,
      pendingEvents: sim.queue.size,
      traceLength: sim.traceLength,
      traceDigest: sim.digest,
      snapshotDigest,
      finalState: snap.entities,
    }
    return deepFreeze({
      operational: false,
      status: 'ok',
      output,
      evidence: {
        kind: 'simulation_trace',
        statements: [
          `processed ${sim.ticks} events to clock ${sim.now} (${stop.reason})`,
          ...checks.map(([name]) => `invariant ${name}: held at end of run`),
          'replay: rerunning with the same seed and script reproduces traceDigest',
        ],
        digests: [sim.digest, snapshotDigest],
        artifacts: [{ name: 'final_snapshot', sha256: snapshotDigest }],
      },
      uncertainty: {
        kind: 'qualitative',
        notes: [
          'single stochastic realisation; outcomes vary with seed, so no interval is claimed',
          'event times are integer ticks drawn uniformly; not calibrated to real-world rates',
        ],
      },
      citations: [CITATIONS.rng, CITATIONS[model.name], ...(model.name === 'sir' ? [CITATIONS.gillespie] : [])],
      provenanceDigest: provenanceDigest({ requestId, engine: ENGINE, seed, input, output }),
      computeUnitsUsed: sim.ticks,
      repro,
      independentCriticism: ['not_run'],
    })
  } catch {
    return failClosed('internal_error')
  }
}

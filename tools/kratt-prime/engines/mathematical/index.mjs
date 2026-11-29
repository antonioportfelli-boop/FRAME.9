import { ENGINE_API_VERSION, canonicalize, failClosed, provenanceDigest, sha256Hex } from './api.mjs'
import { TickMeter } from './budget.mjs'
import { EngineError, inputError } from './errors.mjs'
import { OPS } from './ops.mjs'
import { toPlain, validateEnvelope } from './request.mjs'

/**
 * KRATT_PRIME mathematical engine (offline library, kratt-engine/v1).
 * run(request) never throws, is always operational:false, and is a pure
 * function of the request: no clock, randomness, network, env or filesystem.
 * The seed is recorded for replay; this engine draws no randomness from it.
 * input.op: 'evaluate' | 'stats' | 'linear_solve' (see README.md).
 */
export const ENGINE = 'mathematical'

function deepFreeze(o) {
  if (o !== null && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}

function failure(err, ctx) {
  const reason = err instanceof EngineError ? err.reason : 'internal:unexpected_error'
  const extra = {}
  if (ctx) {
    extra.provenanceDigest = provenanceDigest({ requestId: ctx.requestId, engine: ENGINE, seed: ctx.seed, input: ctx.input, output: null })
    extra.repro = { seed: ctx.seed, apiVersion: ENGINE_API_VERSION }
  }
  if (err instanceof EngineError && err.category === 'budget' && ctx) {
    const used = ctx.meter.reported
    extra.status = 'reject'
    extra.computeUnitsUsed = used
    extra.evidence = {
      kind: 'budget',
      statements: [`rejected: ${reason}`, `computeUnitsUsed=${used} of ${ctx.meter.limit}; citations empty because no result was produced`],
      digests: [],
      artifacts: [],
    }
  }
  return deepFreeze(failClosed(reason, extra))
}

/** Snapshot the untrusted request; a throwing getter or proxy trap is input, not a crash. */
function sanitize(request) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) throw inputError('request_not_object')
  try {
    return toPlain(request)
  } catch (err) {
    throw err instanceof EngineError ? err : inputError('unreadable_input')
  }
}

export function run(request) {
  let ctx = null
  try {
    const req = validateEnvelope(sanitize(request), ENGINE)
    const { requestId, input, budget } = req
    const meter = new TickMeter(budget.computeUnits, budget.deadlineMs)
    ctx = { requestId, seed: budget.seed, input, meter }
    const op = typeof input.op === 'string' && Object.hasOwn(OPS, input.op) ? OPS[input.op] : null
    if (!op) throw inputError('unknown_op')
    const res = op(input, meter)
    const inputDigest = sha256Hex(canonicalize(input))
    const outputDigest = sha256Hex(canonicalize(res.output))
    return deepFreeze({
      operational: false,
      status: 'ok',
      output: res.output,
      evidence: {
        kind: 'computation',
        statements: [
          ...res.statements,
          `computeUnitsUsed=${meter.used}/${meter.limit} logicalMs=${meter.logicalMs}/${budget.deadlineMs}`,
          'no independent validator ran on this result (independentCriticism=not_run)',
        ],
        digests: [inputDigest, outputDigest],
        artifacts: [
          { name: 'input.canonical.json', sha256: inputDigest },
          { name: 'output.canonical.json', sha256: outputDigest },
        ],
      },
      uncertainty: res.uncertainty,
      citations: res.citations,
      provenanceDigest: provenanceDigest({ requestId, engine: ENGINE, seed: budget.seed, input, output: res.output }),
      computeUnitsUsed: meter.used,
      repro: { seed: budget.seed, apiVersion: ENGINE_API_VERSION },
      independentCriticism: ['not_run'],
    })
  } catch (err) {
    try {
      return failure(err, ctx)
    } catch {
      return failClosed('internal:unexpected_error')
    }
  }
}

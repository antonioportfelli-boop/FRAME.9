/** Request envelope validation. Malformed, hostile, or wrong-engine => fail_closed. */

import { isPlainObject, hasCycle, walkHostile } from './plain.mjs'

const ENGINE = 'scientific'

function fail(reason) {
  return { ok: false, reason }
}

export function inspectRequest(request) {
  if (request === undefined || request === null || typeof request !== 'object') {
    return fail('request_not_object')
  }
  if (Array.isArray(request)) return fail('request_not_object')
  if (!isPlainObject(request)) return fail('request_not_plain_object')
  if (hasCycle(request)) return fail('request_cycle')
  const hostile = walkHostile(request)
  if (hostile) return fail(`request_${hostile}`)

  const { requestId, engine, input, budget } = request
  if (typeof requestId !== 'string' || requestId.length === 0) return fail('request_id_invalid')
  if (engine !== ENGINE) return fail('wrong_engine')
  if (!isPlainObject(budget)) return fail('budget_invalid')
  const { computeUnits, deadlineMs, seed } = budget
  if (typeof computeUnits !== 'number' || !Number.isFinite(computeUnits) || computeUnits <= 0) {
    return fail('budget_compute_units_invalid')
  }
  if (typeof deadlineMs !== 'number' || !Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    return fail('budget_deadline_invalid')
  }
  if (typeof seed !== 'string') return fail('budget_seed_invalid')
  if (!isPlainObject(input)) return fail('input_not_object')

  if (request.actorId !== undefined && typeof request.actorId !== 'string') {
    return fail('actor_id_invalid')
  }
  if (request.humanApproved !== undefined && typeof request.humanApproved !== 'boolean') {
    return fail('human_approved_invalid')
  }

  return {
    ok: true,
    request: {
      requestId,
      engine,
      input,
      budget: { computeUnits, deadlineMs, seed },
      actorId: request.actorId,
      humanApproved: request.humanApproved,
    },
  }
}

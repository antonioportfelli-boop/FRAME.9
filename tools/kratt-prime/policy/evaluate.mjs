/**
 * Default-deny policy evaluator for KRATT_PRIME (inactive wave).
 * Never throws. Never activates, deploys, or enables an agent.
 * Production deploy remains impossible. operational is always false.
 */
import { inspectRequest } from './inspect.mjs'
import { containsSecrets, redact } from './secrets.mjs'
import {
  isAlwaysDenied,
  isOfflineRun,
  normalizeAction,
  normalizeAgentId,
  requestsLiveIntegration,
  requestsSideEffect,
} from './actions.mjs'
import { advisoryAllow, asId, deny, failClosed } from './result.mjs'

/**
 * @param {unknown} request
 * @returns {import('./result.mjs').PolicyResult}
 */
export function evaluate(request) {
  try {
    return evaluateInner(request)
  } catch {
    return failClosed('hostile_input')
  }
}

function evaluateInner(request) {
  const inspected = inspectRequest(request)
  if (!inspected.ok) {
    return failClosed(inspected.reason)
  }

  const plain = inspected.value
  const redactedRequest = redact(plain)
  const action = normalizeAction(plain.action)
  const actorId = asId(plain.actorId)
  const validatorId = asId(plain.validatorId)
  const agentId = normalizeAgentId(plain.agentId ?? plain.agent)
  const ids = { action, actorId, validatorId, agentId, redactedRequest }

  if (containsSecrets(plain)) {
    return deny('token_field_rejected', ids)
  }

  if (actorId !== null && validatorId !== null && actorId === validatorId) {
    return deny('self_approval_denied', ids)
  }

  if (action === null) {
    return deny('default_deny', ids)
  }

  if (isAlwaysDenied(action) || requestsLiveIntegration(plain)) {
    return deny('activation_denied', {
      ...ids,
      action: isAlwaysDenied(action) ? action : action === 'run' ? 'live' : action,
    })
  }

  if (action !== 'run') {
    return deny('default_deny', ids)
  }

  if (requestsSideEffect(plain)) {
    return deny('side_effect_blocked', ids)
  }

  if (!isOfflineRun(plain)) {
    return deny('offline_required', ids)
  }

  if (agentId === null) {
    return deny('disabled_agent_required', ids)
  }

  if (actorId === null || validatorId === null) {
    return deny('independent_validation_required', ids)
  }

  const requestId = asId(plain.requestId)
  return advisoryAllow('advisory_offline_run', {
    ...ids,
    inverse: {
      description: `Revoke advisory offline run allow for agent ${agentId}${requestId ? ` request ${requestId}` : ''}`,
      action: 'revoke_advisory',
      agentId,
      requestId,
    },
  })
}

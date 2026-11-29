/** Frozen policy results. operational is always false. */
import { deepFreeze } from './inspect.mjs'
import { POLICY_API_VERSION } from './actions.mjs'

/**
 * @typedef {object} PolicyResult
 * @property {false} operational
 * @property {'deny'|'advisory'|'fail_closed'} status
 * @property {boolean} allowed
 * @property {string} reason
 * @property {string|null} action
 * @property {string|null} actorId
 * @property {string|null} validatorId
 * @property {string|null} agentId
 * @property {{ offline: true }|null} advisory
 * @property {{ description: string, action: string, agentId: string|null, requestId: string|null }|null} inverse
 * @property {unknown} redactedRequest
 * @property {string} apiVersion
 */

/**
 * @param {Partial<PolicyResult> & { status: PolicyResult['status'], reason: string, allowed: boolean }} fields
 * @returns {PolicyResult}
 */
export function makeResult(fields) {
  const result = {
    operational: false,
    status: fields.status,
    allowed: fields.allowed === true && fields.status === 'advisory',
    reason: String(fields.reason ?? 'default_deny'),
    action: fields.action ?? null,
    actorId: fields.actorId ?? null,
    validatorId: fields.validatorId ?? null,
    agentId: fields.agentId ?? null,
    advisory: fields.advisory ?? null,
    inverse: fields.inverse ?? null,
    redactedRequest: fields.redactedRequest ?? null,
    apiVersion: POLICY_API_VERSION,
  }
  if (result.allowed !== true) result.allowed = false
  if (result.status !== 'advisory') {
    result.advisory = null
    result.inverse = null
    result.allowed = false
  }
  return /** @type {PolicyResult} */ (deepFreeze(result))
}

export function failClosed(reason, extra = {}) {
  return makeResult({
    status: 'fail_closed',
    allowed: false,
    reason,
    action: extra.action ?? null,
    actorId: extra.actorId ?? null,
    validatorId: extra.validatorId ?? null,
    agentId: extra.agentId ?? null,
    redactedRequest: extra.redactedRequest ?? null,
  })
}

export function deny(reason, extra = {}) {
  return makeResult({
    status: 'deny',
    allowed: false,
    reason,
    action: extra.action ?? null,
    actorId: extra.actorId ?? null,
    validatorId: extra.validatorId ?? null,
    agentId: extra.agentId ?? null,
    redactedRequest: extra.redactedRequest ?? null,
  })
}

export function advisoryAllow(reason, extra = {}) {
  return makeResult({
    status: 'advisory',
    allowed: true,
    reason,
    action: extra.action ?? 'run',
    actorId: extra.actorId ?? null,
    validatorId: extra.validatorId ?? null,
    agentId: extra.agentId ?? null,
    advisory: { offline: true },
    inverse: extra.inverse ?? null,
    redactedRequest: extra.redactedRequest ?? null,
  })
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
export function asId(value) {
  try {
    if (typeof value !== 'string') return null
    const id = value.trim()
    return id.length > 0 ? id : null
  } catch {
    return null
  }
}

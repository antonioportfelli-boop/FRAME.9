/**
 * nx control-plane normalisers: nx.heartbeat and nx.deny.
 *
 * A heartbeat reports liveness only. A deny event records that some agent
 * asked for a side effect that this wave refuses. A heartbeat that smuggles a
 * side-effect request (`requestedAction`, `command`, `operational: true`) is
 * reclassified as nx.deny; `humanApproved` never changes that.
 */
import { classifySideEffect, findSideEffectRequest } from '../side-effects.mjs'
import { fail, firstLine, int, isObject, oneOf, str } from './util.mjs'

export const HEARTBEAT_STATUSES = Object.freeze(['up', 'degraded', 'down'])
export const CHECK_RESULTS = Object.freeze(['pass', 'warn', 'fail'])
const AGENT_RE = /^[A-Za-z0-9._-]{1,64}$/
const MAX_CHECKS = 32

function agentId(v) {
  return typeof v === 'string' && AGENT_RE.test(v) ? v : null
}

function checks(v) {
  if (!isObject(v)) return {}
  const out = {}
  let n = 0
  for (const name of Object.keys(v).sort()) {
    if (!AGENT_RE.test(name)) continue
    const r = oneOf(v[name], CHECK_RESULTS)
    if (!r) continue
    out[name] = r
    n += 1
    if (n >= MAX_CHECKS) break
  }
  return out
}

function denyRecord(payload, sideEffect, via) {
  return {
    ok: true,
    type: 'nx.deny',
    action: 'deny',
    fields: {
      actorId: agentId(payload.actorId) ?? agentId(payload.agentId),
      requestedAction: str(typeof payload[via] === 'string' ? payload[via] : sideEffect, 64),
      sideEffect,
      via,
      reason: firstLine(payload.reason, 200),
      humanApprovedClaim: payload.humanApproved === true,
      operational: false,
    },
    refs: { repo: null, ref: null, siteId: null, deployId: null, previewUrl: null },
    deny: { sideEffect, field: via },
  }
}

export function normalizeNx(event, payload) {
  if (!isObject(payload)) return fail('schema_invalid', 'nx payload not an object')
  const smuggled = findSideEffectRequest(payload)
  if (event === 'deny') {
    const requested = classifySideEffect(payload.requestedAction)
    if (!requested && !smuggled) return fail('schema_invalid', 'nx.deny: requestedAction')
    return denyRecord(payload, requested ?? smuggled.sideEffect, requested ? 'requestedAction' : smuggled.field)
  }
  if (event !== 'heartbeat') return fail('unsupported_event', `nx event ${event}`)
  if (smuggled) return denyRecord(payload, smuggled.sideEffect, smuggled.field)
  const id = agentId(payload.agentId)
  if (!id) return fail('schema_invalid', 'nx.heartbeat: agentId')
  const seq = int(payload.seq, { min: 0 })
  if (seq === null) return fail('schema_invalid', 'nx.heartbeat: seq')
  const status = oneOf(payload.status, HEARTBEAT_STATUSES)
  if (!status) return fail('schema_invalid', 'nx.heartbeat: status')
  return {
    ok: true,
    type: 'nx.heartbeat',
    action: 'read',
    fields: {
      agentId: id,
      seq,
      status,
      uptimeMs: int(payload.uptimeMs, { min: 0 }),
      version: str(payload.version, 32),
      checks: checks(payload.checks),
      operational: false,
    },
    refs: { repo: null, ref: null, siteId: null, deployId: null, previewUrl: null },
  }
}

/** Observe a frozen integration envelope produced by the shared kernels. */
import { asObject, asString } from './guards.mjs'
import { failClosed } from './_common/integration-api.mjs'
import { recordCall } from './record.mjs'

export function envelopeToCall(envelope, extras = {}) {
  const env = asObject(envelope)
  if (!env) return null
  const reason = asString(env.reason, env.status === 'ok' ? 'ok' : 'malformed_input')
  const action = asString(env.action, 'deny')
  const status = asString(env.status, 'fail_closed')
  const seed = asString(env.repro?.seed, extras.seed ?? '')
  const source = asString(extras.source, inferSource(env, extras))
  return {
    source,
    action,
    status,
    reason,
    mode: extras.mode || (reason === 'mock' ? 'mock' : undefined),
    requestId: extras.requestId || '',
    seed,
    repo: extras.repo,
    siteId: extras.siteId,
    model: extras.model,
    headers: extras.headers,
    rateLimit: extras.rateLimit,
    queueDepth: extras.queueDepth,
    durationMs: extras.durationMs,
    startedAt: extras.startedAt,
    endedAt: extras.endedAt,
    httpStatus: extras.httpStatus,
    spanName: extras.spanName,
    parent: extras.parent,
  }
}

function inferSource(env, extras) {
  if (extras.source) return extras.source
  const type = env.receipt?.source || env.output?.source
  if (type === 'github' || type === 'netlify' || type === 'openai' || type === 'nx') return type
  if (env.output?.model || env.reason === 'mock' || env.reason === 'secret_in_prompt') return 'openai'
  return 'nx'
}

export function observeEnvelope(pipeline, envelope, extras = {}) {
  const call = envelopeToCall(envelope, extras)
  if (!call) return failClosed('malformed_input', { seed: pipeline?.seed ?? '', requestId: extras.requestId, action: 'deny' })
  return recordCall(pipeline, call)
}

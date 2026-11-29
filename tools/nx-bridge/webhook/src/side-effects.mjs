/**
 * Side-effect guard. This wave every side-effecting request is denied, even
 * when the payload claims `humanApproved: true` or a token is configured.
 * Webhook deliveries are inbound notifications; nothing in this package
 * deploys, merges, pushes, publishes or enables anything in response.
 */
import { DENIED_SIDE_EFFECTS, failClosed, rejected } from '../_common/integration-api.mjs'

/** Extra aliases that senders use for the same side effects. */
export const SIDE_EFFECT_ALIASES = Object.freeze({
  deploy: 'deploy',
  'deploy.create': 'deploy',
  publish: 'publish',
  'deploy.publish': 'publish',
  rollback: 'rollback',
  merge: 'merge',
  'pr.merge': 'merge',
  push: 'push_main',
  push_main: 'push_main',
  'git.push': 'push_main',
  force_push: 'force_push',
  'force-push': 'force_push',
  create_release: 'create_release',
  release: 'create_release',
  set_env: 'set_env',
  'env.set': 'set_env',
  delete_site: 'delete_site',
  enable: 'enable_integration',
  enable_integration: 'enable_integration',
  operational: 'enable_integration',
  live_openai: 'live_openai',
  'openai.live': 'live_openai',
  github_write: 'github_write',
  'github.write': 'github_write',
})

/** Map any requested action string to a canonical denied side effect, or null. */
export function classifySideEffect(requested) {
  if (typeof requested !== 'string') return null
  const key = requested.trim().toLowerCase()
  if (DENIED_SIDE_EFFECTS.includes(key)) return key
  return Object.prototype.hasOwnProperty.call(SIDE_EFFECT_ALIASES, key) ? SIDE_EFFECT_ALIASES[key] : null
}

/**
 * Explicit side-effect API. Always denies. `humanApproved` and token presence
 * are recorded but never change the answer.
 */
export function requestSideEffect(name, { requestId = '', seed = '', humanApproved = false } = {}) {
  const canonical = classifySideEffect(name)
  if (!canonical) return failClosed('malformed_input', { requestId, seed })
  return rejected('denied_side_effect', {
    action: 'deny',
    output: { sideEffect: canonical, humanApproved: Boolean(humanApproved), operational: false },
    requestId,
    seed,
  })
}

/** Scan a verified payload for side-effect requests. */
export function findSideEffectRequest(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  for (const field of ['requestedAction', 'sideEffect', 'command']) {
    const hit = classifySideEffect(payload[field])
    if (hit) return { field, sideEffect: hit }
  }
  if (payload.operational === true) return { field: 'operational', sideEffect: 'enable_integration' }
  return null
}

/** Action classification for the default-deny policy evaluator. */

export const POLICY_API_VERSION = 'kratt-policy/v1'

export const ALWAYS_DENIED_ACTIONS = Object.freeze([
  'activate',
  'deploy',
  'enable_agent',
  'live',
  'live_integration',
])

export const ADVISORY_ACTIONS = Object.freeze(['run'])

export const KNOWN_ACTIONS = Object.freeze([
  'run',
  'compete',
  'adapt',
  'activate',
  'deploy',
  'enable_agent',
  'live',
  'live_integration',
])

const ALIASES = Object.freeze({
  run: 'run',
  engine_run: 'run',
  enginerun: 'run',
  compete: 'compete',
  competition: 'compete',
  adapt: 'adapt',
  activate: 'activate',
  activation: 'activate',
  deploy: 'deploy',
  deployment: 'deploy',
  enable_agent: 'enable_agent',
  enableagent: 'enable_agent',
  enable: 'enable_agent',
  live: 'live',
  live_integration: 'live_integration',
  liveintegration: 'live_integration',
})

const SIDE_EFFECT_KEYS = Object.freeze([
  'sideeffect',
  'sideeffects',
  'execute',
  'execution',
  'write',
  'persist',
  'mutate',
  'network',
  'send',
  'io',
  'commit',
  'apply',
  'mutatefs',
  'filesystem',
  'spawn',
  'shell',
])

function normalizeActionToken(value) {
  try {
    return String(value)
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
  } catch {
    return ''
  }
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeAction(raw) {
  const token = normalizeActionToken(raw)
  if (!token) return null
  const compact = token.replace(/_/g, '')
  if (Object.prototype.hasOwnProperty.call(ALIASES, token)) return ALIASES[token]
  if (Object.prototype.hasOwnProperty.call(ALIASES, compact)) return ALIASES[compact]
  return token
}

/**
 * @param {string | null} action
 * @returns {boolean}
 */
export function isAlwaysDenied(action) {
  return action !== null && ALWAYS_DENIED_ACTIONS.includes(action)
}

/**
 * Live-integration intent on an otherwise ordinary action (e.g. run + live:true).
 * @param {Record<string, unknown>} request
 * @returns {boolean}
 */
export function requestsLiveIntegration(request) {
  try {
    if (request.live === true || request.liveIntegration === true || request.online === true) return true
    if (request.offline === false && (request.live === true || request.integration)) return true
    const integration = request.integration
    if (typeof integration === 'string' && integration.trim() && request.live !== false) {
      if (request.mode === 'live' || request.useLive === true) return true
    }
    if (request.mode === 'live' || request.mode === 'live_integration') return true
    return false
  } catch {
    return true
  }
}

function isTruthyFlag(value) {
  return value === true || value === 1 || value === 'true' || value === 'yes'
}

/**
 * A side-effect request blocks advisory allow for an offline run.
 * @param {Record<string, unknown>} request
 * @returns {boolean}
 */
export function requestsSideEffect(request) {
  try {
    for (const key of Object.keys(request)) {
      const compact = key.toLowerCase().replace(/[_-\s]/g, '')
      if (SIDE_EFFECT_KEYS.includes(compact) && isTruthyFlag(request[key])) return true
    }
    if (Array.isArray(request.effects) && request.effects.length > 0) return true
    if (Array.isArray(request.sideEffects) && request.sideEffects.length > 0) return true
    return false
  } catch {
    return true
  }
}

/**
 * Offline intent for an engine-library run. Explicit live flags win.
 * @param {Record<string, unknown>} request
 * @returns {boolean}
 */
export function isOfflineRun(request) {
  try {
    if (requestsLiveIntegration(request)) return false
    if (request.offline === true) return true
    if (request.offline === false) return false
    // Default-closed: an advisory allow requires an explicit offline flag.
    return false
  } catch {
    return false
  }
}

export const DISABLED_AGENT_IDS = Object.freeze(
  Array.from({ length: 15 }, (_, i) => `kratt-${String(i + 1).padStart(2, '0')}`),
)

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeAgentId(raw) {
  try {
    if (typeof raw !== 'string') return null
    const id = raw.trim().toLowerCase()
    return DISABLED_AGENT_IDS.includes(id) ? id : null
  } catch {
    return null
  }
}

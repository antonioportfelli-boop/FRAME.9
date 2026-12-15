/**
 * Policy table.
 *
 * Capabilities are coarse verbs a workflow step needs. The default table:
 *  - allows read / preview_meta through injected clients,
 *  - allows the deterministic OpenAI mock,
 *  - denies every live side effect (deploy, merge, publish, write, enable,
 *    live OpenAI), and keeps denying it when humanApproved=true.
 *
 * Overrides may only tighten the table (allow -> deny). An override that tries
 * to loosen a denied capability is ignored and recorded as an escalation
 * attempt, so callers can surface it.
 */

export const ALLOWED_CAPABILITIES = Object.freeze({
  'github.read': 'read',
  'netlify.read': 'read',
  'netlify.preview_meta': 'preview_meta',
  'openai.complete_mock': 'complete',
  'catalog.read': 'read',
  'audit.append': 'read',
  'trace.record': 'read',
})

export const DENIED_CAPABILITIES = Object.freeze({
  'github.write': 'github_write',
  'github.merge': 'merge',
  'github.push_main': 'push_main',
  'github.force_push': 'force_push',
  'github.create_release': 'create_release',
  'github.change_default_branch': 'github_write',
  'github.rerun_workflow': 'github_write',
  'netlify.deploy': 'deploy',
  'netlify.publish': 'publish',
  'netlify.rollback': 'rollback',
  'netlify.set_env': 'set_env',
  'netlify.delete_site': 'delete_site',
  'openai.complete_live': 'live_openai',
  'integration.enable': 'enable_integration',
})

/** Map from requested side-effect names (event payloads) to capabilities. */
export const SIDE_EFFECT_CAPABILITY = Object.freeze({
  deploy: 'netlify.deploy',
  publish: 'netlify.publish',
  rollback: 'netlify.rollback',
  set_env: 'netlify.set_env',
  delete_site: 'netlify.delete_site',
  merge: 'github.merge',
  push_main: 'github.push_main',
  force_push: 'github.force_push',
  create_release: 'github.create_release',
  github_write: 'github.write',
  live_openai: 'openai.complete_live',
  enable_integration: 'integration.enable',
})

function freezeDecision(d) {
  return Object.freeze({ ...d })
}

/**
 * @param {{ overrides?: Record<string, 'allow'|'deny'> }} [opts]
 */
export function createPolicy(opts = {}) {
  const allowed = new Map(Object.entries(ALLOWED_CAPABILITIES))
  const escalationAttempts = []
  const tightened = []
  const overrides = opts && typeof opts.overrides === 'object' && opts.overrides ? opts.overrides : {}
  for (const [cap, verdict] of Object.entries(overrides)) {
    if (verdict === 'deny' && allowed.has(cap)) {
      allowed.delete(cap)
      tightened.push(cap)
    } else if (verdict === 'allow' && !allowed.has(cap)) {
      escalationAttempts.push(cap)
    }
  }
  const decisions = []

  /**
   * @param {{ capability: string, humanApproved?: boolean, requestId?: string }} req
   */
  function decide(req = {}) {
    const capability = typeof req?.capability === 'string' ? req.capability : ''
    const humanApproved = req?.humanApproved === true
    let decision
    if (Object.prototype.hasOwnProperty.call(DENIED_CAPABILITIES, capability)) {
      decision = {
        allowed: false,
        capability,
        action: 'deny',
        reason: 'denied_side_effect',
        detail: humanApproved ? 'human_approval_insufficient' : 'live_side_effect',
        sideEffect: DENIED_CAPABILITIES[capability],
        rule: 'deny.side_effect',
      }
    } else if (allowed.has(capability)) {
      decision = { allowed: true, capability, action: allowed.get(capability), reason: 'ok', detail: null, sideEffect: null, rule: 'allow.read_only' }
    } else if (tightened.includes(capability)) {
      decision = { allowed: false, capability, action: 'deny', reason: 'policy_denied', detail: 'override_tightened', sideEffect: null, rule: 'deny.override' }
    } else {
      decision = { allowed: false, capability, action: 'deny', reason: 'policy_denied', detail: 'unknown_capability', sideEffect: null, rule: 'deny.default' }
    }
    const frozen = freezeDecision(decision)
    decisions.push(frozen)
    return frozen
  }

  function decideSideEffect(name, humanApproved = false) {
    const cap = SIDE_EFFECT_CAPABILITY[name]
    if (!cap) return decide({ capability: `unknown.${String(name)}`, humanApproved })
    return decide({ capability: cap, humanApproved })
  }

  function table() {
    const rows = []
    for (const [cap, action] of Object.entries(ALLOWED_CAPABILITIES)) {
      rows.push({ capability: cap, verdict: allowed.has(cap) ? 'allow' : 'deny', action: allowed.has(cap) ? action : 'deny', humanApprovalChangesVerdict: false })
    }
    for (const [cap, effect] of Object.entries(DENIED_CAPABILITIES)) {
      rows.push({ capability: cap, verdict: 'deny', action: 'deny', sideEffect: effect, humanApprovalChangesVerdict: false })
    }
    return rows.sort((a, b) => a.capability.localeCompare(b.capability))
  }

  return Object.freeze({
    decide,
    decideSideEffect,
    table,
    escalationAttempts: () => escalationAttempts.slice(),
    tightened: () => tightened.slice(),
    decisions: () => decisions.slice(),
    stats() {
      let allow = 0
      let deny = 0
      for (const d of decisions) {
        if (d.allowed) allow += 1
        else deny += 1
      }
      return { allow, deny, total: decisions.length }
    },
  })
}

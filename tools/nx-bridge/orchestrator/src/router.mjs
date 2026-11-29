/**
 * Event router: maps an OrchestratorEvent to exactly one workflow name.
 * Routes are evaluated in order; the first whose `type` matches and whose
 * optional `when(event)` returns true wins. Custom routes are consulted
 * before the built-ins. `when` may throw; a throwing predicate never matches.
 */

export const PR_OPEN_ACTIONS = Object.freeze(['opened', 'reopened', 'synchronize', 'ready_for_review'])

export const BUILTIN_ROUTES = Object.freeze([
  Object.freeze({ type: 'github.pull_request', when: (e) => PR_OPEN_ACTIONS.includes(e.attrs.prAction), workflow: 'pr_opened_summary' }),
  Object.freeze({ type: 'github.pull_request', when: (e) => e.attrs.prAction === 'closed', workflow: 'pr_closed_record' }),
  Object.freeze({ type: 'github.push', workflow: 'push_catalog_sync' }),
  Object.freeze({ type: 'github.workflow_run', workflow: 'workflow_run_triage' }),
  Object.freeze({ type: 'netlify.deploy_preview', workflow: 'deploy_preview_meta' }),
  Object.freeze({ type: 'netlify.deploy', when: (e) => e.attrs.context !== 'deploy-preview', workflow: 'production_deploy_denied' }),
  Object.freeze({ type: 'netlify.deploy', when: (e) => e.attrs.context === 'deploy-preview', workflow: 'deploy_preview_meta' }),
  Object.freeze({ type: 'openai.completion', workflow: 'completion_audit' }),
  Object.freeze({ type: 'nx.deny', workflow: 'deny_notice' }),
  Object.freeze({ type: 'nx.heartbeat', workflow: 'heartbeat' }),
])

export function createRouter({ routes = [], includeBuiltins = true } = {}) {
  const custom = (Array.isArray(routes) ? routes : []).filter((r) => r && typeof r.type === 'string' && typeof r.workflow === 'string')
  const table = includeBuiltins ? [...custom, ...BUILTIN_ROUTES] : custom
  const counts = new Map()

  function resolve(event) {
    if (!event || typeof event.type !== 'string') return { workflow: null, reason: 'malformed_input' }
    for (const [i, r] of table.entries()) {
      if (r.type !== event.type) continue
      let match = true
      if (typeof r.when === 'function') {
        try {
          match = r.when(event) === true
        } catch {
          match = false
        }
      }
      if (match) {
        counts.set(r.workflow, (counts.get(r.workflow) ?? 0) + 1)
        return { workflow: r.workflow, reason: 'ok', routeIndex: i }
      }
    }
    return { workflow: null, reason: 'unrouted' }
  }

  return Object.freeze({
    resolve,
    routes: () => table.map((r) => ({ type: r.type, workflow: r.workflow, conditional: typeof r.when === 'function' })),
    counts: () => Object.fromEntries([...counts.entries()].sort(([a], [b]) => a.localeCompare(b))),
  })
}

/**
 * Binding rules between repositories, Netlify sites, and mock models.
 *
 * Wave rules (BUILD-NX L09 brief):
 *  - APEX-OFFER-DESK <-> apex-offer-desk site, deploy-preview metadata only.
 *  - FRAME.9 has no deploy target this wave (no auto-deploy).
 *  - No binding may enable auto-deploy.
 *  - Two bindings that point the same production deploy target (repo +
 *    production branch) at different sites is a *warning*, not an error.
 *
 * Nothing here deploys. `previewPlan()` only predicts metadata.
 */
import { asArray, deepFreeze, stableSort, compareScalars } from './util.mjs'
import { bindingsForRepo, findModel, findRepo, findSite } from './catalog-state.mjs'
import { isDoNotTarget } from './policy.mjs'
import { isBranchName, repoKey } from './validate.mjs'

export const WAVE_BINDING_RULES = deepFreeze([
  {
    id: 'apex-site',
    repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK',
    expect: 'site',
    siteName: 'apex-offer-desk',
    deployMode: 'preview_only',
    description: 'APEX-OFFER-DESK binds to the apex-offer-desk site for deploy-preview metadata only.',
  },
  {
    id: 'frame9-no-auto-deploy',
    repo: 'antonioportfelli-boop/FRAME.9',
    expect: 'no_site',
    description: 'FRAME.9 has no Netlify deploy target this wave.',
  },
])

/** Key that identifies a production deploy target: `<repo lowercase>#<branch>`. */
export function productionTargetKey(binding) {
  if (!binding || binding.type !== 'repo_site' || !binding.siteId || !binding.productionBranch) return null
  const key = repoKey(binding.repo)
  return key ? `${key}#${binding.productionBranch}` : null
}

/** Map of production target key -> bindings that use it. */
export function productionTargets(state) {
  const map = new Map()
  for (const b of asArray(state?.bindings)) {
    const key = productionTargetKey(b)
    if (!key) continue
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(b)
  }
  return map
}

/**
 * Warnings for production targets that more than one *site* claims.
 * Two bindings to the same site with the same target are redundant but not
 * a conflict. Output is sorted for determinism.
 */
export function detectProductionConflicts(state) {
  const warnings = []
  for (const [key, bindings] of productionTargets(state)) {
    const siteIds = [...new Set(bindings.map((b) => b.siteId))].sort()
    if (siteIds.length < 2) continue
    warnings.push(
      Object.freeze({
        severity: 'warn',
        code: 'production_target_conflict',
        target: key,
        siteIds: Object.freeze(siteIds),
        bindingIds: Object.freeze(bindings.map((b) => b.id).sort()),
        message: `${siteIds.length} sites bind production target ${key}`,
      }),
    )
  }
  return stableSort(warnings, (a, b) => compareScalars(a.target, b.target, { caseInsensitive: false }))
}

/** Warnings for preview bindings whose site requires SSO (previews not public). */
export function detectSsoWarnings(state) {
  const out = []
  for (const b of asArray(state?.bindings)) {
    if (b.type !== 'repo_site' || !b.siteId) continue
    const site = findSite(state, b.siteId)
    if (site?.ssoRequired) {
      out.push(
        Object.freeze({
          severity: 'warn',
          code: 'sso_required',
          bindingId: b.id,
          siteId: site.siteId,
          message: `site ${site.name} requires SSO; preview URLs are not publicly reachable`,
        }),
      )
    }
  }
  return out
}

/**
 * Checks references and policy for every binding. Returns error issues:
 * dangling_reference (repo/site/model missing), do_not_target (binding to a
 * do-not-target repo), auto_deploy_denied.
 */
export function checkBindingReferences(state) {
  const issues = []
  for (const b of asArray(state?.bindings)) {
    if (!findRepo(state, b.repo)) {
      issues.push(issue('dangling_reference', b.id, 'repo', `repo ${b.repo} is not in the catalog`))
    }
    if (isDoNotTarget(b.repo, state)) {
      issues.push(issue('do_not_target', b.id, 'repo', `binding targets do-not-target repo ${b.repo}`))
    }
    if (b.siteId && !findSite(state, b.siteId)) {
      issues.push(issue('dangling_reference', b.id, 'siteId', `site ${b.siteId} is not in the catalog`))
    }
    if (b.modelId && !findModel(state, b.modelId)) {
      issues.push(issue('dangling_reference', b.id, 'modelId', `model ${b.modelId} is not in the catalog`))
    }
    if (b.autoDeploy !== false) {
      issues.push(issue('auto_deploy_denied', b.id, 'autoDeploy', 'autoDeploy must be false this wave'))
    }
  }
  return issues
}

function issue(code, id, field, message, severity = 'error') {
  return Object.freeze({ severity, code, id, field, message })
}

/**
 * Evaluates WAVE_BINDING_RULES (or custom rules) against the state.
 * Returns `{ ok, results: [{ ruleId, ok, message }] }`.
 */
export function checkWaveRules(state, rules = WAVE_BINDING_RULES) {
  const results = []
  for (const rule of asArray(rules)) {
    const repo = findRepo(state, rule.repo)
    if (!repo) {
      results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `repo ${rule.repo} missing` }))
      continue
    }
    const siteBindings = bindingsForRepo(state, repo.fullName).filter((b) => b.type === 'repo_site')
    if (rule.expect === 'site') {
      const site = findSite(state, rule.siteName)
      const match = site && siteBindings.find((b) => b.siteId === site.siteId)
      if (!site) results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `site ${rule.siteName} missing` }))
      else if (!match) results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `no binding ${repo.fullName} -> ${site.name}` }))
      else if (rule.deployMode && match.deployMode !== rule.deployMode) {
        results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `binding ${match.id} uses ${match.deployMode}, expected ${rule.deployMode}` }))
      } else results.push(Object.freeze({ ruleId: rule.id, ok: true, message: `${repo.fullName} -> ${site.name} (${match.deployMode})` }))
    } else if (rule.expect === 'no_site') {
      const withSite = siteBindings.filter((b) => b.siteId)
      const explicit = siteBindings.find((b) => !b.siteId && b.deployMode === 'none')
      if (withSite.length) {
        results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `${repo.fullName} is bound to ${withSite.length} site(s)` }))
      } else if (!explicit) {
        results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `${repo.fullName} lacks an explicit no-deploy binding` }))
      } else results.push(Object.freeze({ ruleId: rule.id, ok: true, message: `${repo.fullName} has no deploy target` }))
    } else {
      results.push(Object.freeze({ ruleId: rule.id, ok: false, message: `unknown rule expectation ${String(rule.expect)}` }))
    }
  }
  return Object.freeze({ ok: results.every((r) => r.ok), results: Object.freeze(results) })
}

/**
 * Predicts deploy-preview metadata for a PR without deploying anything.
 * Netlify names previews `deploy-preview-<n>--<site>.netlify.app` and branch
 * deploys `<branch-slug>--<site>.netlify.app`.
 * Returns `{ ok, reason, plan }`; reasons: ok, malformed_input, unknown_repo,
 * do_not_target, no_deploy_target, sso_required (ok with warning).
 */
export function previewPlan(state, { repo: ref, prNumber, branch } = {}) {
  const repo = findRepo(state, typeof ref === 'string' ? ref : '')
  if (typeof ref !== 'string' || !ref) return Object.freeze({ ok: false, reason: 'malformed_input', plan: null })
  if (isDoNotTarget(ref, state)) return Object.freeze({ ok: false, reason: 'do_not_target', plan: null })
  if (!repo) return Object.freeze({ ok: false, reason: 'unknown_repo', plan: null })
  const hasPr = prNumber !== undefined && prNumber !== null
  if (hasPr && (!Number.isInteger(prNumber) || prNumber < 1)) return Object.freeze({ ok: false, reason: 'malformed_input', plan: null })
  if (branch !== undefined && branch !== null && !isBranchName(branch)) {
    return Object.freeze({ ok: false, reason: 'malformed_input', plan: null })
  }
  if (!hasPr && !branch) return Object.freeze({ ok: false, reason: 'malformed_input', plan: null })
  const binding = bindingsForRepo(state, repo.fullName).find((b) => b.type === 'repo_site' && b.siteId)
  if (!binding) return Object.freeze({ ok: false, reason: 'no_deploy_target', plan: null })
  const site = findSite(state, binding.siteId)
  if (!site) return Object.freeze({ ok: false, reason: 'dangling_reference', plan: null })
  const context = hasPr ? 'deploy-preview' : 'branch'
  const prefix = hasPr ? `deploy-preview-${prNumber}` : branchSlug(branch)
  const plan = deepFreeze({
    repo: repo.fullName,
    bindingId: binding.id,
    siteId: site.siteId,
    siteName: site.name,
    context,
    previewHost: `${prefix}--${site.name}.netlify.app`,
    previewUrl: `https://${prefix}--${site.name}.netlify.app`,
    ssoRequired: site.ssoRequired,
    deployMode: binding.deployMode,
    autoDeploy: false,
    willDeploy: false,
  })
  return Object.freeze({ ok: true, reason: site.ssoRequired ? 'sso_required' : 'ok', plan })
}

/** Netlify-style branch subdomain slug: lowercase, non-alnum -> '-', trimmed, max 37. */
export function branchSlug(branch) {
  return String(branch ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 37)
    .replace(/-+$/g, '')
}

/** Every binding touching `ref` (repo full name, site id/name, or model id). */
export function bindingsTouching(state, ref) {
  if (typeof ref !== 'string' || !ref) return []
  const repo = findRepo(state, ref)
  const site = findSite(state, ref)
  const model = findModel(state, ref)
  return asArray(state?.bindings).filter(
    (b) =>
      (repo && b.repo.toLowerCase() === repo.fullName.toLowerCase()) ||
      (site && b.siteId === site.siteId) ||
      (model && b.modelId === model.modelId),
  )
}

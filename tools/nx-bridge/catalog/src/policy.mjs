/**
 * Target policy helpers.
 *
 * Two layers decide whether a repository may be targeted by a PR this wave:
 *  1. A static, code-level do-not-target list (KRATT-PRIME under any owner).
 *     No snapshot can remove it, so a bad snapshot cannot re-enable it.
 *  2. The catalog record: `targetPolicy`, `wave`, and `workTarget`.
 *
 * Every helper is total and side-effect free. Side-effecting operations are
 * always denied via `denySideEffect()`, whatever the arguments say.
 */
import { DENIED_SIDE_EFFECTS, failClosed, ok, rejected } from '../_common/integration-api.mjs'
import { findRepo } from './catalog-state.mjs'
import { isPlainObject } from './util.mjs'
import { isBranchName, isCommitSha, parseRepoRef } from './validate.mjs'

/** Repository *names* that are never a target this wave, under any owner. */
export const STATIC_DO_NOT_TARGET_NAMES = Object.freeze(['kratt-prime'])

/** Full names surveyed as do-not-target. Kept for documentation and tests. */
export const STATIC_DO_NOT_TARGET_REPOS = Object.freeze([
  'antonioportfelli-boop/KRATT-PRIME',
  '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
])

/** Catalog-specific side effects, on top of the kernel's DENIED_SIDE_EFFECTS. */
export const CATALOG_SIDE_EFFECTS = Object.freeze([
  'enable_auto_deploy',
  'set_operational',
  'open_pr',
  'create_site',
  'link_site',
  'write_upstream',
])

export const ALL_SIDE_EFFECTS = Object.freeze([...new Set([...DENIED_SIDE_EFFECTS, ...CATALOG_SIDE_EFFECTS])])

/** Strips whitespace, `.git`, URL forms; returns the bare lowercase repo name or null. */
function bareName(ref) {
  const parsed = parseRepoRef(ref)
  if (parsed) return parsed.name.toLowerCase()
  if (typeof ref !== 'string') return null
  const t = ref.trim().replace(/\.git$/i, '')
  return /^[A-Za-z0-9._-]{1,100}$/.test(t) ? t.toLowerCase() : null
}

/**
 * True when the reference names a do-not-target repository. Accepts
 * `owner/name`, bare `name`, GitHub URLs and SSH remotes. Case-insensitive.
 * With a state, a record marked `do_not_target` also counts.
 */
export function isDoNotTarget(ref, state = null) {
  const name = bareName(ref)
  if (name && STATIC_DO_NOT_TARGET_NAMES.includes(name)) return true
  if (state) {
    const repo = findRepo(state, typeof ref === 'string' ? ref : '')
    if (repo && repo.targetPolicy === 'do_not_target') return true
  }
  return false
}

/** Lists the catalog repos that are do-not-target (static list or record policy). */
export function doNotTargetRepos(state) {
  return (state?.repos ?? []).filter((r) => r.targetPolicy === 'do_not_target' || isDoNotTarget(r.fullName))
}

function decision(allowed, reason, details = {}) {
  return Object.freeze({ allowed, reason, ...details })
}

/**
 * Decides whether `{ repo, base, baseSha }` is an allowed PR target.
 * Returns `{ allowed, reason, repo?, target? }`. Reason codes:
 * ok, malformed_input, do_not_target, unknown_repo, out_of_wave, catalog_only,
 * main_target_denied, base_mismatch, sha_format.
 */
export function checkTarget(state, request) {
  if (!isPlainObject(request)) return decision(false, 'malformed_input')
  const { repo: ref, base, baseSha } = request
  const parsed = parseRepoRef(ref)
  if (!parsed) return decision(false, 'malformed_input')
  if (isDoNotTarget(parsed.fullName)) return decision(false, 'do_not_target', { repo: parsed.fullName })
  const repo = findRepo(state, parsed.fullName)
  if (!repo) return decision(false, 'unknown_repo', { repo: parsed.fullName })
  if (repo.targetPolicy === 'do_not_target') return decision(false, 'do_not_target', { repo: repo.fullName })
  if (repo.wave === 'out_of_wave') return decision(false, 'out_of_wave', { repo: repo.fullName })
  if (repo.wave === 'catalog_only' || !repo.workTarget) return decision(false, 'catalog_only', { repo: repo.fullName })
  const target = repo.workTarget
  if (base !== undefined && base !== null) {
    if (!isBranchName(base)) return decision(false, 'malformed_input', { repo: repo.fullName })
    if (base === repo.defaultBranch && target.branch !== repo.defaultBranch) {
      return decision(false, 'main_target_denied', { repo: repo.fullName, target })
    }
    if (base !== target.branch) return decision(false, 'base_mismatch', { repo: repo.fullName, target })
  }
  if (baseSha !== undefined && baseSha !== null) {
    if (!isCommitSha(baseSha)) return decision(false, 'sha_format', { repo: repo.fullName, target })
    if (baseSha !== target.sha) return decision(false, 'base_mismatch', { repo: repo.fullName, target })
  }
  return decision(true, 'ok', { repo: repo.fullName, target })
}

/** Envelope form of checkTarget(). Never throws. */
export function targetEnvelope(state, request, extra = {}) {
  let d
  try {
    d = checkTarget(state, request)
  } catch {
    return failClosed('malformed_input', extra)
  }
  if (d.allowed) return ok('read', { repo: d.repo, base: d.target.branch, baseSha: d.target.sha }, extra)
  if (d.reason === 'malformed_input') return failClosed('malformed_input', extra)
  return rejected(d.reason, { ...extra, action: 'read', output: { repo: d.repo ?? null, target: d.target ?? null } })
}

/** The branch and SHA a PR for `ref` must start from, or null when not targetable. */
export function resolveWorkTarget(state, ref) {
  const d = checkTarget(state, { repo: ref })
  return d.allowed ? Object.freeze({ repo: d.repo, branch: d.target.branch, sha: d.target.sha }) : null
}

/** True when `branch` is the repo's default branch and the repo's work target is elsewhere. */
export function isProtectedDefault(state, ref, branch) {
  const repo = findRepo(state, ref)
  if (!repo || typeof branch !== 'string') return false
  return branch === repo.defaultBranch && (!repo.workTarget || repo.workTarget.branch !== repo.defaultBranch)
}

/**
 * Always denies. `humanApproved`, tokens, or any flag in `args` cannot change
 * that this wave. Unknown operation names are denied as malformed_input so
 * typos are visible in the audit log.
 */
export function denySideEffect(operation, args = {}) {
  const extra = {
    action: 'deny',
    requestId: isPlainObject(args) && typeof args.requestId === 'string' ? args.requestId : '',
    seed: isPlainObject(args) && typeof args.seed === 'string' ? args.seed : '',
  }
  if (typeof operation !== 'string' || !ALL_SIDE_EFFECTS.includes(operation)) return failClosed('malformed_input', extra)
  return failClosed('denied_side_effect', extra)
}

/** `operational` is false this wave; any attempt to set it true is denied. */
export function checkOperational(value) {
  return value === false ? decision(true, 'ok') : decision(false, 'operational_denied')
}

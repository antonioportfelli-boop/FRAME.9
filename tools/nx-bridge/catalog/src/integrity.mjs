/**
 * Catalog integrity checks. All checks are format/consistency checks only:
 * a SHA that passes is well-formed, not verified against GitHub.
 *
 * checkIntegrity(state) -> { ok, errors, warnings, issues }
 *  - `ok` is true when there are no `error` issues (warnings allowed).
 *  - issues are sorted by (severity, code, id, field) for determinism.
 */
import { canonicalize } from '../_common/integration-api.mjs'
import { asArray, compareScalars, stableSort } from './util.mjs'
import { normalizeRecord } from './records.mjs'
import { checkBindingReferences, detectProductionConflicts, detectSsoWarnings } from './bindings.mjs'
import { isDoNotTarget } from './policy.mjs'
import { isCommitSha } from './validate.mjs'
import { STATE_COLLECTIONS, buildState } from './catalog-state.mjs'

const SEVERITY_ORDER = { error: 0, warn: 1 }

function issue(severity, code, id, field, message) {
  return Object.freeze({ severity, code, id: id ?? '', field: field ?? '', message })
}

/** Re-normalizes a stored record and reports whether it round-trips unchanged. */
function recheckRecord(record) {
  if (!record || typeof record !== 'object') {
    return { ok: false, errors: [{ field: '', code: 'invalid_record', message: 'record must be an object' }] }
  }
  const res = normalizeRecord(record.kind, { ...record })
  if (!res.ok) return { ok: false, errors: res.errors }
  if (canonicalize(res.record) !== canonicalize(record)) {
    return { ok: false, errors: [{ field: '', code: 'not_canonical', message: 'record differs from its normalized form' }] }
  }
  return { ok: true, errors: [] }
}

/** Every SHA-bearing field in the catalog with its format verdict. */
export function shaInventory(state) {
  const out = []
  for (const r of asArray(state?.repos)) {
    if (!r || typeof r !== 'object') continue
    if (r.defaultHeadSha !== null && r.defaultHeadSha !== undefined) {
      out.push(Object.freeze({ id: r.id, field: 'defaultHeadSha', sha: r.defaultHeadSha, ok: isCommitSha(r.defaultHeadSha) }))
    }
    if (r.workTarget) {
      out.push(Object.freeze({ id: r.id, field: 'workTarget.sha', sha: r.workTarget.sha, ok: isCommitSha(r.workTarget.sha) }))
    }
  }
  return out
}

function runChecks(state) {
  const issues = []
  if (!state || typeof state !== 'object') {
    issues.push(issue('error', 'malformed_input', '', '', 'state must be an object'))
    return finish(issues)
  }
  for (const c of STATE_COLLECTIONS) {
    if (!Array.isArray(state[c])) issues.push(issue('error', 'malformed_input', '', c, `${c} must be an array`))
  }
  if (issues.length) return finish(issues)

  // 1. Each record must round-trip through its normalizer. Cross-record
  //    checks below only look at records that passed, so junk cannot throw.
  const valid = {}
  for (const c of STATE_COLLECTIONS) {
    valid[c] = []
    for (const r of state[c]) {
      const res = recheckRecord(r)
      if (res.ok) valid[c].push(r)
      else for (const e of res.errors) issues.push(issue('error', e.code === 'sha_format' ? 'sha_format' : 'invalid_record', r?.id, e.field, e.message))
    }
  }
  const checked = buildState({ ...valid, snapshotId: state.snapshotId, surveyedAt: state.surveyedAt, source: state.source })

  // 2. Duplicate ids and case-insensitive collisions.
  const seenIds = new Map()
  for (const c of STATE_COLLECTIONS) {
    for (const r of state[c]) {
      const id = String(r && typeof r === 'object' ? r.id ?? '' : '')
      seenIds.set(id, (seenIds.get(id) ?? 0) + 1)
    }
  }
  for (const [id, n] of seenIds) if (n > 1) issues.push(issue('error', 'duplicate_id', id, 'id', `${n} records share id ${id}`))
  collide(issues, checked.repos, (r) => r.fullName.toLowerCase(), 'fullName')
  collide(issues, checked.sites, (x) => x.name, 'name')
  collide(issues, checked.sites, (x) => x.currentDeploy.id, 'currentDeploy.id')
  const modelNames = []
  for (const m of checked.models) {
    modelNames.push({ id: m.id, key: m.modelId })
    for (const a of asArray(m.aliases)) modelNames.push({ id: m.id, key: a })
  }
  collide(issues, modelNames, (x) => x.key, 'aliases')

  // 3. Policy consistency.
  for (const r of checked.repos) {
    if (isDoNotTarget(r.fullName) && r.targetPolicy !== 'do_not_target') {
      issues.push(issue('error', 'policy_locked', r.id, 'targetPolicy', `${r.fullName} is on the static do-not-target list`))
    }
    if (r.targetPolicy === 'do_not_target' && r.workTarget) {
      issues.push(issue('error', 'do_not_target', r.id, 'workTarget', 'do-not-target repo carries a work target'))
    }
    if (r.workTarget && r.workTarget.branch === r.defaultBranch && r.defaultHeadSha && r.defaultHeadSha !== r.workTarget.sha) {
      issues.push(issue('warn', 'base_mismatch', r.id, 'workTarget.sha', 'work target is the default branch but SHAs differ'))
    }
    if (r.fork && r.parent && !checked.repos.some((p) => p.fullName.toLowerCase() === r.parent.toLowerCase())) {
      issues.push(issue('warn', 'dangling_reference', r.id, 'parent', `fork parent ${r.parent} is not in the catalog`))
    }
  }

  // 4. Bindings: references, policy, conflicts.
  for (const b of checkBindingReferences(checked)) issues.push(issue('error', b.code, b.id, b.field, b.message))
  for (const w of detectProductionConflicts(checked)) issues.push(issue('warn', w.code, w.bindingIds.join(','), 'productionBranch', w.message))
  for (const w of detectSsoWarnings(checked)) issues.push(issue('warn', w.code, w.bindingId, 'siteId', w.message))

  return finish(issues)
}

function collide(issues, items, keyOf, field) {
  const groups = new Map()
  for (const item of asArray(items)) {
    const key = keyOf(item)
    if (key === null || key === undefined || key === '') continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item.id)
  }
  for (const [key, ids] of groups) {
    const distinct = [...new Set(ids)]
    if (ids.length > 1) issues.push(issue('error', 'duplicate_id', distinct.sort().join(','), field, `${field} "${key}" used by ${ids.length} records`))
  }
}

function finish(issues) {
  const sorted = stableSort(
    issues,
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      compareScalars(a.code, b.code, { caseInsensitive: false }) ||
      compareScalars(a.id, b.id, { caseInsensitive: false }) ||
      compareScalars(a.field, b.field, { caseInsensitive: false }),
  )
  const errors = sorted.filter((i) => i.severity === 'error')
  const warnings = sorted.filter((i) => i.severity === 'warn')
  return Object.freeze({
    ok: errors.length === 0,
    errors: Object.freeze(errors),
    warnings: Object.freeze(warnings),
    issues: Object.freeze(sorted),
  })
}

/** Never throws: an unexpected failure is reported as a malformed_input error. */
export function checkIntegrity(state) {
  try {
    return runChecks(state)
  } catch {
    return finish([issue('error', 'malformed_input', '', '', 'integrity check could not read the state')])
  }
}

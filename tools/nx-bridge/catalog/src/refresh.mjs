/**
 * Refresh proposals from injected read clients.
 *
 * These functions read through the copied nx-integration/v1 kernels
 * (`_common/github-client.mjs`, `_common/netlify-client.mjs`,
 * `_common/openai-adapter.mjs`). They never construct a client, never call
 * `fetch`, and never apply anything: each returns a *proposal* snapshot in
 * merge mode that the caller may pass to `catalog.applySnapshot()`.
 *
 * Rules:
 *  - Do-not-target repositories are never read.
 *  - Work-target pins are not moved unless `updatePins: true`; drift is
 *    reported in `output.drift` instead.
 *  - On http_403 the refresh stops immediately (no further calls).
 */
import { isCommitSha, isIsoTimestamp, parseRepoRef } from './validate.mjs'
import { asArray, compareScalars, isPlainObject, stableSort } from './util.mjs'
import { findRepo, findSite, findModel } from './catalog-state.mjs'
import { isDoNotTarget } from './policy.mjs'
import { SNAPSHOT_FORMAT } from './snapshot.mjs'
import { digestOf } from './util.mjs'

function repoInput(record) {
  const { kind: _k, id: _i, fullName: _f, ...rest } = record
  return { ...rest, workTarget: record.workTarget ? { ...record.workTarget } : null, tags: [...record.tags] }
}

function siteInput(record) {
  const { kind: _k, id: _i, customDomain: _c, ...rest } = record
  return { ...rest, currentDeploy: { ...record.currentDeploy }, tags: [...record.tags] }
}

function proposal(source, surveyedAt, parts) {
  return {
    format: SNAPSHOT_FORMAT,
    snapshotId: `refresh-${source}-${digestOf({ surveyedAt, parts }).slice(0, 12)}`,
    surveyedAt,
    source: `refresh:${source}`,
    mode: 'merge',
    ...parts,
  }
}

function outcome(reason, output) {
  return Object.freeze({ ok: reason === 'ok' || reason === 'refresh_partial', reason, ...output })
}

function badArgs(surveyedAt) {
  return !isIsoTimestamp(surveyedAt)
}

/**
 * Reads repo metadata and branch heads for the selected repos.
 * Options: repos (full names; default: every in_wave repo), surveyedAt (ISO,
 * required — callers inject their clock), updatePins (default false),
 * requestId.
 */
export async function refreshRepos(state, github, { repos, surveyedAt, updatePins = false, requestId = '' } = {}) {
  if (!github || typeof github.getRepo !== 'function' || typeof github.getBranch !== 'function') {
    return outcome('transport_forbidden', { proposal: null, failures: [], drift: [], calls: 0 })
  }
  if (badArgs(surveyedAt)) return outcome('malformed_input', { proposal: null, failures: [], drift: [], calls: 0 })
  const selected = repos === undefined ? asArray(state?.repos).filter((r) => r.wave === 'in_wave').map((r) => r.fullName) : asArray(repos)
  const failures = []
  const drift = []
  const updated = []
  let calls = 0
  const names = stableSort(selected, (a, b) => compareScalars(String(a), String(b), { caseInsensitive: false }))
  for (const name of names) {
    const ref = parseRepoRef(name)
    if (!ref) {
      failures.push(Object.freeze({ repo: String(name), reason: 'malformed_input' }))
      continue
    }
    if (isDoNotTarget(ref.fullName, state)) {
      failures.push(Object.freeze({ repo: ref.fullName, reason: 'do_not_target' }))
      continue
    }
    const record = findRepo(state, ref.fullName)
    if (!record) {
      failures.push(Object.freeze({ repo: ref.fullName, reason: 'unknown_repo' }))
      continue
    }
    calls++
    const meta = await github.getRepo(record.owner, record.name, { requestId })
    if (meta?.reason === 'http_403') {
      failures.push(Object.freeze({ repo: record.fullName, reason: 'http_403' }))
      return outcome('http_403', { proposal: null, failures: Object.freeze(failures), drift: Object.freeze(drift), calls })
    }
    if (meta?.status !== 'ok' || !isPlainObject(meta.output?.body)) {
      failures.push(Object.freeze({ repo: record.fullName, reason: meta?.reason ?? 'transport_error' }))
      continue
    }
    const body = meta.output.body
    const next = repoInput(record)
    if (typeof body.default_branch === 'string' && body.default_branch) next.defaultBranch = body.default_branch
    if (typeof body.fork === 'boolean') next.fork = body.fork
    if (next.fork && typeof body.parent?.full_name === 'string') next.parent = body.parent.full_name
    if (!next.fork) next.parent = null
    if (isIsoTimestamp(body.pushed_at)) next.headTime = body.pushed_at

    calls++
    const head = await github.getBranch(record.owner, record.name, next.defaultBranch, { requestId })
    if (head?.reason === 'http_403') {
      failures.push(Object.freeze({ repo: record.fullName, reason: 'http_403' }))
      return outcome('http_403', { proposal: null, failures: Object.freeze(failures), drift: Object.freeze(drift), calls })
    }
    const headSha = head?.status === 'ok' ? head.output?.body?.commit?.sha : null
    if (isCommitSha(headSha)) next.defaultHeadSha = headSha
    else failures.push(Object.freeze({ repo: record.fullName, reason: head?.reason ?? 'sha_format', branch: next.defaultBranch }))

    if (record.workTarget) {
      let targetSha = null
      if (record.workTarget.branch === next.defaultBranch) {
        targetSha = isCommitSha(headSha) ? headSha : null
      } else {
        calls++
        const wt = await github.getBranch(record.owner, record.name, record.workTarget.branch, { requestId })
        if (wt?.reason === 'http_403') {
          failures.push(Object.freeze({ repo: record.fullName, reason: 'http_403' }))
          return outcome('http_403', { proposal: null, failures: Object.freeze(failures), drift: Object.freeze(drift), calls })
        }
        targetSha = wt?.status === 'ok' ? wt.output?.body?.commit?.sha : null
        if (!isCommitSha(targetSha)) failures.push(Object.freeze({ repo: record.fullName, reason: wt?.reason ?? 'sha_format', branch: record.workTarget.branch }))
      }
      if (isCommitSha(targetSha) && targetSha !== record.workTarget.sha) {
        drift.push(Object.freeze({ repo: record.fullName, branch: record.workTarget.branch, pinned: record.workTarget.sha, observed: targetSha }))
        if (updatePins) next.workTarget = { branch: record.workTarget.branch, sha: targetSha }
      }
    }
    next.surveyedAt = surveyedAt
    updated.push(next)
  }
  const reason = failures.length ? (updated.length ? 'refresh_partial' : 'refresh_failed') : 'ok'
  return outcome(reason, {
    proposal: updated.length ? proposal('github', surveyedAt, { repos: updated }) : null,
    failures: Object.freeze(failures),
    drift: Object.freeze(drift),
    calls,
  })
}

/** Maps a Netlify API site object to a catalog site input, keeping catalog-only fields from `prev`. */
export function mapNetlifySite(body, prev = null) {
  if (!isPlainObject(body)) return null
  const deploy = isPlainObject(body.published_deploy) ? body.published_deploy : isPlainObject(body.currentDeploy) ? body.currentDeploy : {}
  const sso = typeof body.ssoRequired === 'boolean' ? body.ssoRequired : typeof body.sso_required === 'boolean' ? body.sso_required : prev?.ssoRequired ?? false
  return {
    siteId: body.id ?? body.site_id ?? body.siteId,
    name: body.name,
    teamId: body.account_id ?? body.teamId ?? prev?.teamId,
    primaryUrl: body.url ?? body.primaryUrl ?? prev?.primaryUrl,
    currentDeploy: { id: deploy.id ?? prev?.currentDeploy?.id, state: deploy.state ?? prev?.currentDeploy?.state },
    ssoRequired: sso,
    claimed: typeof body.claimed === 'boolean' ? body.claimed : prev?.claimed ?? true,
    role: prev?.role ?? 'unknown',
    notes: prev?.notes ?? '',
    tags: prev ? [...prev.tags] : [],
  }
}

/**
 * Reads the site list through the injected Netlify client and proposes site
 * updates. Sites not already in the catalog are proposed only when
 * `includeNew: true`. Options: surveyedAt (required ISO), includeNew, requestId.
 */
export async function refreshSites(state, netlify, { surveyedAt, includeNew = false, requestId = '' } = {}) {
  if (!netlify || typeof netlify.getProjects !== 'function') {
    return outcome('transport_forbidden', { proposal: null, failures: [], calls: 0, unknownSites: [] })
  }
  if (badArgs(surveyedAt)) return outcome('malformed_input', { proposal: null, failures: [], calls: 0, unknownSites: [] })
  const res = await netlify.getProjects({}, { requestId })
  if (res?.reason === 'http_403') return outcome('http_403', { proposal: null, failures: [{ reason: 'http_403' }], calls: 1, unknownSites: [] })
  if (res?.status !== 'ok') return outcome(res?.reason ?? 'transport_error', { proposal: null, failures: [{ reason: res?.reason ?? 'transport_error' }], calls: 1, unknownSites: [] })
  const list = Array.isArray(res.output) ? res.output : Array.isArray(res.output?.sites) ? res.output.sites : null
  if (!list) return outcome('malformed_input', { proposal: null, failures: [{ reason: 'malformed_input' }], calls: 1, unknownSites: [] })
  const sites = []
  const unknownSites = []
  const failures = []
  for (const body of list) {
    const id = body?.id ?? body?.site_id ?? body?.siteId
    const prev = typeof id === 'string' ? findSite(state, id) : null
    if (!prev && !includeNew) {
      if (typeof id === 'string') unknownSites.push(id)
      continue
    }
    const mapped = mapNetlifySite(body, prev ? siteInput(prev) : null)
    if (!mapped) {
      failures.push(Object.freeze({ reason: 'malformed_input' }))
      continue
    }
    mapped.surveyedAt = surveyedAt
    sites.push(mapped)
  }
  const sorted = stableSort(sites, (a, b) => compareScalars(String(a.siteId), String(b.siteId), { caseInsensitive: false }))
  return outcome(failures.length ? 'refresh_partial' : 'ok', {
    proposal: sorted.length ? proposal('netlify', surveyedAt, { sites: sorted }) : null,
    failures: Object.freeze(failures),
    calls: 1,
    unknownSites: Object.freeze(unknownSites.sort()),
  })
}

/**
 * Proposes model records for adapter mock models missing from the catalog.
 * Reads `adapter.models` only; no completion call is made.
 */
export function refreshModels(state, adapter, { surveyedAt } = {}) {
  if (!adapter || !Array.isArray(adapter.models)) return outcome('transport_forbidden', { proposal: null, added: [] })
  if (badArgs(surveyedAt)) return outcome('malformed_input', { proposal: null, added: [] })
  const missing = adapter.models.filter((id) => typeof id === 'string' && !findModel(state, id)).sort()
  const models = missing.map((modelId) => ({ modelId, tier: 'general', capabilities: ['chat'], notes: 'Added from adapter mock model list.' }))
  return outcome('ok', {
    proposal: models.length ? proposal('openai', surveyedAt, { models }) : null,
    added: Object.freeze(missing),
  })
}

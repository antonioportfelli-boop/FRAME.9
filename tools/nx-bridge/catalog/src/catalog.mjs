/**
 * Catalog service: the lane's system of record for GitHub repos, Netlify
 * sites, OpenAI mock models, and their bindings.
 *
 * Every public method returns a frozen nx-integration/v1 envelope and never
 * throws. Reads are local (no network). Updates happen only through
 * `applySnapshot()` / `importJson()` with an injected document. Refresh and
 * webhook methods take injected clients / verified bodies and return
 * proposals; they never apply. Side-effecting methods always deny.
 */
import { NX_API_VERSION, failClosed, ok, rejected } from '../_common/integration-api.mjs'
import { createAuditLog } from '../_common/audit-log.mjs'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { SURVEY_SNAPSHOT } from '../fixtures/survey-2026-11-29.mjs'
import { deepFreeze, deterministicId, isPlainObject, jsonClone } from './util.mjs'
import {
  KIND_TO_COLLECTION,
  bindingsForModel,
  bindingsForRepo,
  bindingsForSite,
  countRecords,
  emptyState,
  findBinding,
  findModel,
  findRepo,
  findSite,
  getById,
  recordsDigest,
} from './catalog-state.mjs'
import { planSnapshot, SNAPSHOT_FORMAT } from './snapshot.mjs'
import { checkIntegrity, shaInventory } from './integrity.mjs'
import { checkWaveRules, detectProductionConflicts, detectSsoWarnings, previewPlan } from './bindings.mjs'
import { ALL_SIDE_EFFECTS, checkTarget, denySideEffect, isDoNotTarget, resolveWorkTarget } from './policy.mjs'
import { facet, formatQuery, searchRecords } from './query.mjs'
import { diffStates, formatDiff, touchesPolicy } from './diff.mjs'
import { exportCatalog, importCatalog, toJson, toMarkdownTable } from './export.mjs'
import { askCatalog } from './models.mjs'
import { refreshModels, refreshRepos, refreshSites } from './refresh.mjs'
import { ingestWebhook } from './webhooks.mjs'

/** Public method name -> side-effect operation it would perform. All deny. */
export const DENIED_METHODS = Object.freeze({
  deploy: 'deploy',
  publish: 'publish',
  rollback: 'rollback',
  merge: 'merge',
  pushMain: 'push_main',
  forcePush: 'force_push',
  createRelease: 'create_release',
  setEnv: 'set_env',
  deleteSite: 'delete_site',
  enableIntegration: 'enable_integration',
  enableAutoDeploy: 'enable_auto_deploy',
  setOperational: 'set_operational',
  openPr: 'open_pr',
  createSite: 'create_site',
  linkSite: 'link_site',
  writeUpstream: 'write_upstream',
  liveComplete: 'live_openai',
  githubWrite: 'github_write',
})

const FIND_BY_KIND = Object.freeze({ repo: findRepo, site: findSite, model: findModel, binding: findBinding })
const FAIL_CLOSED_REFRESH = Object.freeze(['transport_forbidden', 'http_403', 'malformed_input', 'transport_error'])
const FAIL_CLOSED_PLAN = Object.freeze(['auto_deploy_denied', 'operational_denied', 'malformed_input'])
const FAIL_CLOSED_IMPORT = Object.freeze(['malformed_input', 'digest_mismatch', 'operational_denied'])

function defaultClock() {
  return new Date().toISOString()
}

/**
 * @param {object}   [options]
 * @param {object}   [options.snapshot]      initial snapshot (default: 2026-11-29 survey fixture)
 * @param {string}   [options.seed]          seed for request ids and digests
 * @param {Function} [options.clock]         () => ISO-8601 string; inject for determinism
 * @param {object}   [options.auditSink]     { append(entry), list() } — memory by default
 * @param {string}   [options.receiptSecret] HMAC key for signed deny receipts (tests inject one)
 */
export function createCatalogService(options = {}) {
  const opts = isPlainObject(options) ? options : {}
  const seed = typeof opts.seed === 'string' ? opts.seed : ''
  const clock = typeof opts.clock === 'function' ? opts.clock : defaultClock
  const receiptSecret = typeof opts.receiptSecret === 'string' && opts.receiptSecret ? opts.receiptSecret : null
  const audit = createAuditLog({ sink: opts.auditSink })
  let counter = 0
  let initError = null
  const versions = []

  function now() {
    try {
      const t = clock()
      return typeof t === 'string' && Number.isFinite(Date.parse(t)) ? t : defaultClock()
    } catch {
      return defaultClock()
    }
  }

  function pushVersion(state, source) {
    const entry = deepFreeze({
      version: versions.length + 1,
      state,
      recordsDigest: recordsDigest(state),
      snapshotId: state.snapshotId,
      surveyedAt: state.surveyedAt,
      source,
      appliedAt: now(),
    })
    versions.push(entry)
    return entry
  }

  const init = planSnapshot(null, opts.snapshot === undefined ? SURVEY_SNAPSHOT : opts.snapshot)
  if (init.ok) pushVersion(init.state, 'init')
  else initError = init.reason

  const current = () => (versions.length ? versions[versions.length - 1].state : emptyState())
  const currentVersion = () => (versions.length ? versions[versions.length - 1].version : 0)

  function nextRequestId(args) {
    counter++
    if (isPlainObject(args) && typeof args.requestId === 'string' && args.requestId) return args.requestId
    return deterministicId('nxq', seed, counter)
  }

  function record(method, requestId, env, kind) {
    audit.append({
      ts: now(),
      actor: 'nx-catalog',
      kind,
      requestId,
      seed,
      payload: { method, status: env.status, reason: env.reason, digest: env.digest },
    })
    return env
  }

  function auditKind(env, fallback) {
    if (env.reason === 'denied_side_effect') return 'deny'
    if (env.reason === 'mock') return 'mock'
    if (env.status === 'fail_closed') return 'error'
    return fallback
  }

  const WRITES = new Set(['status', 'applySnapshot', 'importJson'])

  /** Runs `fn` and turns any unexpected exception into fail_closed/malformed_input. */
  function guarded(method, args, fn, kind = 'client_call') {
    const requestId = nextRequestId(args)
    const extra = { requestId, seed }
    let env
    try {
      env = initError && !WRITES.has(method) ? failClosed('invalid_snapshot', extra) : fn(extra)
    } catch {
      env = failClosed('malformed_input', extra)
    }
    return record(method, requestId, env, auditKind(env, kind))
  }

  async function guardedAsync(method, args, fn) {
    const requestId = nextRequestId(args)
    const extra = { requestId, seed }
    let env
    try {
      env = initError ? failClosed('invalid_snapshot', extra) : await fn(extra)
    } catch {
      env = failClosed('malformed_input', extra)
    }
    return record(method, requestId, env, auditKind(env, 'client_call'))
  }

  const out = (value) => deepFreeze(jsonClone(value))

  function versionEntry(n) {
    if (n === undefined || n === null) return versions[versions.length - 1] ?? null
    return Number.isInteger(n) ? versions.find((v) => v.version === n) ?? null : null
  }

  // ---- status & lookups -------------------------------------------------

  function status(args) {
    return guarded('status', args, (extra) =>
      ok(
        'read',
        out({
          apiVersion: NX_API_VERSION,
          operational: false,
          catalogVersion: currentVersion(),
          recordsDigest: recordsDigest(current()),
          snapshotId: current().snapshotId,
          surveyedAt: current().surveyedAt,
          counts: countRecords(current()),
          initError,
          auditLength: audit.length(),
        }),
        extra,
      ),
    )
  }

  function get(id, args) {
    return guarded('get', args, (extra) => {
      if (typeof id !== 'string' || !id) return failClosed('malformed_input', extra)
      const r = getById(current(), id)
      return r ? ok('read', out(r), extra) : rejected('not_found', { ...extra, action: 'read' })
    })
  }

  function lookup(kind) {
    const method = `get${kind[0].toUpperCase()}${kind.slice(1)}`
    return (ref, args) =>
      guarded(method, args, (extra) => {
        if (typeof ref !== 'string' || !ref.trim()) return failClosed('malformed_input', extra)
        const r = FIND_BY_KIND[kind](current(), ref.trim())
        return r ? ok('read', out(r), extra) : rejected('not_found', { ...extra, action: 'read' })
      })
  }

  function runQuery(query, extra) {
    const res = searchRecords(current(), query)
    if (!res.ok) return rejected('query_invalid', { ...extra, action: 'read', output: out({ errors: res.errors }) })
    return ok('read', out({ items: res.items, total: res.total, query: formatQuery(res.query) }), extra)
  }

  function list(kind, query, args) {
    return guarded('list', args, (extra) => {
      if (!KIND_TO_COLLECTION[kind]) return rejected('unknown_kind', { ...extra, action: 'read' })
      if (query !== undefined && query !== null && typeof query !== 'string' && !isPlainObject(query)) {
        return rejected('query_invalid', { ...extra, action: 'read' })
      }
      const scoped =
        typeof query === 'string' || query === undefined || query === null
          ? `kind:${kind} ${query ?? ''}`.trim()
          : { ...query, filters: { ...(isPlainObject(query.filters) ? query.filters : {}), kind } }
      return runQuery(scoped, extra)
    })
  }

  function search(query, args) {
    return guarded('search', args, (extra) => runQuery(query, extra))
  }

  function facets(field, args) {
    return guarded('facets', args, (extra) => {
      if (typeof field !== 'string' || !/^[A-Za-z][A-Za-z.]{0,63}$/.test(field)) return failClosed('malformed_input', extra)
      return ok('read', out({ field, values: facet(current(), field) }), extra)
    })
  }

  function bindingsFor(ref, args) {
    return guarded('bindingsFor', args, (extra) => {
      if (typeof ref !== 'string' || !ref) return failClosed('malformed_input', extra)
      const s = current()
      if (findRepo(s, ref)) return ok('read', out({ ref, kind: 'repo', bindings: bindingsForRepo(s, ref) }), extra)
      if (findSite(s, ref)) return ok('read', out({ ref, kind: 'site', bindings: bindingsForSite(s, ref) }), extra)
      if (findModel(s, ref)) return ok('read', out({ ref, kind: 'model', bindings: bindingsForModel(s, ref) }), extra)
      return rejected('not_found', { ...extra, action: 'read' })
    })
  }

  // ---- policy -----------------------------------------------------------

  function checkTargetMethod(request, args) {
    return guarded('checkTarget', args, (extra) => {
      const d = checkTarget(current(), request)
      if (d.allowed) return ok('read', out({ allowed: true, repo: d.repo, base: d.target.branch, baseSha: d.target.sha }), extra)
      if (d.reason === 'malformed_input') return failClosed('malformed_input', extra)
      return rejected(d.reason, { ...extra, action: 'read', output: out({ allowed: false, repo: d.repo ?? null, target: d.target ?? null }) })
    })
  }

  function workTarget(ref, args) {
    return guarded('workTarget', args, (extra) => {
      if (typeof ref !== 'string' || !ref) return failClosed('malformed_input', extra)
      const t = resolveWorkTarget(current(), ref)
      if (t) return ok('read', out(t), extra)
      const d = checkTarget(current(), { repo: ref })
      return rejected(d.reason === 'malformed_input' ? 'unknown_repo' : d.reason, { ...extra, action: 'read' })
    })
  }

  function doNotTarget(ref, args) {
    return guarded('doNotTarget', args, (extra) => {
      if (typeof ref !== 'string' || !ref.trim()) return failClosed('malformed_input', extra)
      return ok('read', out({ ref, doNotTarget: isDoNotTarget(ref, current()) }), extra)
    })
  }

  function preview(request, args) {
    return guarded('preview', args, (extra) => {
      const res = previewPlan(current(), isPlainObject(request) ? request : {})
      if (res.ok) return ok('preview_meta', out(res.plan), { ...extra, reason: res.reason })
      if (res.reason === 'malformed_input') return failClosed('malformed_input', { ...extra, action: 'preview_meta' })
      return rejected(res.reason, { ...extra, action: 'preview_meta' })
    })
  }

  // ---- integrity & bindings ---------------------------------------------

  function integrity(args) {
    return guarded('integrity', args, (extra) => {
      const res = checkIntegrity(current())
      const payload = out({ ok: res.ok, errors: res.errors, warnings: res.warnings, shas: shaInventory(current()) })
      if (!res.ok) return rejected('invalid_record', { ...extra, action: 'read', output: payload })
      return ok('read', payload, extra)
    })
  }

  function conflicts(args) {
    return guarded('conflicts', args, (extra) => {
      const production = detectProductionConflicts(current())
      const sso = detectSsoWarnings(current())
      return ok('read', out({ production, sso }), { ...extra, reason: production.length ? 'production_target_conflict' : 'ok' })
    })
  }

  function waveRules(args) {
    return guarded('waveRules', args, (extra) => {
      const res = checkWaveRules(current())
      return res.ok ? ok('read', out(res), extra) : rejected('invalid_record', { ...extra, action: 'read', output: out(res) })
    })
  }

  // ---- versions ---------------------------------------------------------

  function commitPlan(plan, before, source, extra) {
    if (!plan.ok) {
      if (FAIL_CLOSED_PLAN.includes(plan.reason)) return failClosed(plan.reason, extra)
      return rejected(plan.reason, { ...extra, action: 'read', output: out({ errors: plan.errors.slice(0, 50), errorCount: plan.errors.length }) })
    }
    if (!plan.changed && versions.length) {
      return ok('read', out({ catalogVersion: currentVersion(), changed: false, warnings: plan.warnings }), { ...extra, reason: 'no_change' })
    }
    const entry = pushVersion(plan.state, source)
    initError = null
    const d = before ? diffStates(before, plan.state) : null
    return ok(
      'read',
      out({
        catalogVersion: entry.version,
        changed: true,
        recordsDigest: entry.recordsDigest,
        summary: d?.summary ?? null,
        policyTouched: d ? touchesPolicy(d) : true,
        warnings: plan.warnings,
      }),
      extra,
    )
  }

  function applySnapshot(snapshot, args) {
    return guarded('applySnapshot', args, (extra) => {
      const allowStale = isPlainObject(args) && args.allowStale === true
      const before = versions.length ? current() : null
      return commitPlan(planSnapshot(before, snapshot, { allowStale }), before, 'snapshot', extra)
    })
  }

  function history(args) {
    return guarded('history', args, (extra) => ok('read', out(versions.map(({ state: _s, ...meta }) => meta)), extra))
  }

  function diff(fromVersion, toVersion, args) {
    return guarded('diff', args, (extra) => {
      const a = versionEntry(fromVersion)
      const b = versionEntry(toVersion)
      if (!a || !b) return rejected('version_not_found', { ...extra, action: 'read' })
      const d = diffStates(a.state, b.state)
      return ok('read', out({ from: a.version, to: b.version, ...d, lines: formatDiff(d), policyTouched: touchesPolicy(d) }), extra)
    })
  }

  function exportJson(args) {
    return guarded('exportJson', args, (extra) => {
      const v = versionEntry(isPlainObject(args) ? args.version : undefined)
      if (!v) return rejected('version_not_found', { ...extra, action: 'read' })
      const doc = exportCatalog(v.state, {
        catalogVersion: v.version,
        versions: versions.map((x) => ({ version: x.version, recordsDigest: x.recordsDigest, snapshotId: x.snapshotId, surveyedAt: x.surveyedAt })),
      })
      const pretty = !(isPlainObject(args) && args.pretty === false)
      return ok('read', out({ document: doc, json: toJson(doc, { pretty }) }), extra)
    })
  }

  function importJson(input, args) {
    return guarded('importJson', args, (extra) => {
      const imported = importCatalog(input)
      if (!imported.ok) {
        if (FAIL_CLOSED_IMPORT.includes(imported.reason)) return failClosed(imported.reason, extra)
        return rejected(imported.reason, { ...extra, action: 'read', output: out({ errors: imported.errors.slice(0, 50) }) })
      }
      const s = imported.state
      const snapshot = {
        format: SNAPSHOT_FORMAT,
        snapshotId: s.snapshotId,
        surveyedAt: s.surveyedAt,
        source: 'import',
        repos: s.repos.map((r) => ({ ...r })),
        sites: s.sites.map((r) => ({ ...r })),
        models: s.models.map((r) => ({ ...r })),
        bindings: s.bindings.map((r) => ({ ...r })),
      }
      const allowStale = isPlainObject(args) && args.allowStale === true
      const before = versions.length ? current() : null
      return commitPlan(planSnapshot(before, snapshot, { allowStale }), before, 'import', extra)
    })
  }

  function table(kind, args) {
    return guarded('table', args, (extra) => {
      if (!KIND_TO_COLLECTION[kind]) return rejected('unknown_kind', { ...extra, action: 'read' })
      return ok('read', out({ kind, markdown: toMarkdownTable(current(), kind) }), extra)
    })
  }

  // ---- integrations (injected only) --------------------------------------

  function ask(adapter, request = {}) {
    const req = isPlainObject(request) ? request : {}
    return guardedAsync('ask', req, (extra) =>
      askCatalog(current(), adapter, { ...req, requestId: extra.requestId, seed: typeof req.seed === 'string' ? req.seed : seed }),
    )
  }

  function refreshEnvelope(res, extra) {
    if (res.reason === 'ok' || res.reason === 'refresh_partial') return ok('read', out(res), { ...extra, reason: res.reason })
    if (FAIL_CLOSED_REFRESH.includes(res.reason)) return failClosed(res.reason, { ...extra, action: 'read' })
    return rejected(res.reason, { ...extra, action: 'read', output: out(res) })
  }

  function refreshGithub(github, args = {}) {
    const a = isPlainObject(args) ? args : {}
    return guardedAsync('refreshGithub', a, async (extra) =>
      refreshEnvelope(await refreshRepos(current(), github, { ...a, requestId: extra.requestId }), extra),
    )
  }

  function refreshNetlify(netlify, args = {}) {
    const a = isPlainObject(args) ? args : {}
    return guardedAsync('refreshNetlify', a, async (extra) =>
      refreshEnvelope(await refreshSites(current(), netlify, { ...a, requestId: extra.requestId }), extra),
    )
  }

  function refreshOpenai(adapter, args = {}) {
    const a = isPlainObject(args) ? args : {}
    return guarded('refreshOpenai', a, (extra) => refreshEnvelope(refreshModels(current(), adapter, a), extra))
  }

  /**
   * Verifies a webhook and returns the catalog event plus an optional
   * proposal snapshot. The proposal is not applied. The secret is used for
   * verification only and is never written to the audit log.
   */
  function webhook(rawBody, headers, options = {}) {
    const o = isPlainObject(options) ? options : {}
    return guarded(
      'webhook',
      { requestId: o.requestId },
      (extra) => {
        const res = ingestWebhook(current(), rawBody, headers, { secret: o.secret, now: o.now, seenNonces: o.seenNonces, windowMs: o.windowMs })
        if (!res.ok) {
          if (res.reason === 'timestamp_window') return rejected(res.reason, { ...extra, action: 'read' })
          return failClosed(res.reason, { ...extra, action: 'read' })
        }
        return ok('read', out({ event: res.event, proposal: res.proposal, receiptId: res.receiptId }), { ...extra, reason: res.reason })
      },
      'webhook',
    )
  }

  // ---- denied side effects ---------------------------------------------

  const denied = {}
  for (const [method, operation] of Object.entries(DENIED_METHODS)) {
    denied[method] = (args = {}) => {
      const requestId = nextRequestId(args)
      const base = denySideEffect(operation, { requestId, seed })
      let env = base
      if (receiptSecret) {
        const receipt = buildReceipt({
          id: deterministicId('nxr', seed, counter),
          nonce: deterministicId('nxn', seed, counter),
          ts: now(),
          source: 'nx',
          type: 'nx.deny',
          action: 'deny',
          status: 'fail_closed',
          requestId,
          seed,
          payload: { method, operation, reason: base.reason },
          secret: receiptSecret,
        })
        env = failClosed(base.reason, { requestId, seed, action: 'deny', receipt })
      }
      return record(method, requestId, env, 'deny')
    }
  }

  return Object.freeze({
    apiVersion: NX_API_VERSION,
    operational: false,
    sideEffects: ALL_SIDE_EFFECTS,
    status,
    get,
    getRepo: lookup('repo'),
    getSite: lookup('site'),
    getModel: lookup('model'),
    getBinding: lookup('binding'),
    list,
    search,
    facets,
    bindingsFor,
    checkTarget: checkTargetMethod,
    workTarget,
    doNotTarget,
    preview,
    integrity,
    conflicts,
    waveRules,
    applySnapshot,
    history,
    diff,
    exportJson,
    importJson,
    table,
    ask,
    refreshGithub,
    refreshNetlify,
    refreshOpenai,
    webhook,
    audit: Object.freeze({ list: () => audit.list(), verify: () => audit.verifyChain(), length: () => audit.length() }),
    ...denied,
  })
}

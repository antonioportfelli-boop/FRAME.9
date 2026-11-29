/**
 * `createGitHubClient` — Octokit-style, read-mostly GitHub REST client for
 * nx-bridge. All HTTP goes through an injected transport; without one every
 * read fails closed with `transport_forbidden`. Every side-effecting method
 * fails closed with `denied_side_effect`. `operational` is always false.
 */

import { NX_API_VERSION, envelope } from '../_common/integration-api.mjs'
import { createAuditHook } from './audit.mjs'
import { ACTION, REASON, STATUS } from './constants.mjs'
import { createEndpointRunner, endpointOf, registerMethod } from './endpoints.mjs'
import { createDisabledEtagCache, createEtagCache } from './etag.mjs'
import { resolveApiVersion } from './headers.mjs'
import { createPipeline } from './pipeline.mjs'
import { createReceiptFactory } from './receipts.mjs'
import { OCTOKIT_ALIASES, READ_ENDPOINTS, endpointByName } from './resources/index.mjs'
import { defaultSleep, normaliseRetryOptions } from './retry.mjs'
import { normaliseTimeout } from './timeout.mjs'
import { createTokenResolver } from './token.mjs'
import { isPlainObject, vRequestId, vSeed, validateParams } from './validate.mjs'
import { KERNEL_WRITE_ALIASES, WRITE_OPERATIONS, createWriteMethods } from './writes.mjs'

const NAMESPACES = Object.freeze(['repos', 'orgs', 'users', 'branches', 'commits', 'compare', 'contents', 'git', 'tags', 'pulls', 'issues', 'actions', 'rateLimit'])

// eslint-disable-next-line no-control-regex
const RAW_PATH_RE = /^\/(?!\/)[^\s\u0000-\u001f\u007f?#]*$/

/**
 * @param {object} [options]
 * @param {{ request: Function }|null} [options.transport] injected transport; required for any read
 * @param {Record<string,string|undefined>|null} [options.env] env map for the token resolver; omit to use the process environment, `null` to disable
 * @param {string[]} [options.tokenEnvNames] order/subset of `GITHUB_TOKEN`, `GH_TOKEN`
 * @param {string|number} [options.seed]
 * @param {() => number} [options.clock]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {number} [options.timeoutMs]
 * @param {object} [options.retry]
 * @param {boolean|{ maxEntries?: number }} [options.etag]
 * @param {object|false} [options.audit]
 * @param {boolean} [options.requireToken]
 * @param {string} [options.receiptSecret]
 * @param {number} [options.perPage]
 * @param {string} [options.userAgent]
 * @param {string} [options.apiVersion]
 */
export function createGitHubClient(options = {}) {
  const opts = isPlainObject(options) ? options : {}
  const configErrors = isPlainObject(options) || options === undefined ? [] : [{ field: '(options)', message: 'must be a plain object' }]

  const seedCheck = vSeed(opts.seed)
  if (!seedCheck.ok) configErrors.push(seedCheck.error)
  const seed = seedCheck.ok ? seedCheck.value : ''
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now()
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep
  const apiVersion = resolveApiVersion(opts.apiVersion)
  if (apiVersion === null) configErrors.push({ field: 'apiVersion', message: 'is not a supported GitHub API version' })
  if (opts.transport !== undefined && opts.transport !== null && typeof opts.transport?.request !== 'function') {
    configErrors.push({ field: 'transport', message: 'must expose request({ method, path, query, headers, body, timeoutMs })' })
  }
  if (opts.userAgent !== undefined && (typeof opts.userAgent !== 'string' || !/^[\x20-\x7e]{1,200}$/.test(opts.userAgent))) {
    configErrors.push({ field: 'userAgent', message: 'must be 1-200 printable ASCII characters' })
  }

  const resolver = createTokenResolver({ env: opts.env, names: opts.tokenEnvNames })
  const etagCache = opts.etag === false ? createDisabledEtagCache() : createEtagCache(isPlainObject(opts.etag) ? opts.etag : {})
  const receipts = createReceiptFactory({ seed, clock, secret: typeof opts.receiptSecret === 'string' ? opts.receiptSecret : null })
  const audit = createAuditHook({ log: opts.audit, clock, seed })
  const transport = typeof opts.transport?.request === 'function' ? opts.transport : null
  const pipeline = createPipeline({
    transport,
    resolver,
    seed,
    clock,
    sleep,
    timeoutMs: normaliseTimeout(opts.timeoutMs),
    retry: normaliseRetryOptions(opts.retry),
    etagCache,
    receipts,
    audit,
    requireToken: opts.requireToken === true,
    apiVersion: apiVersion ?? undefined,
    userAgent: typeof opts.userAgent === 'string' ? opts.userAgent : undefined,
  })
  const runner = createEndpointRunner({ pipeline, receipts, seed, defaultPerPage: opts.perPage })

  /** Wraps an async method so it never throws and honours config errors. */
  function guard(name, resource, fn) {
    return async (...args) => {
      if (configErrors.length) return pipeline.reject({ endpoint: name, resource, method: 'GET', path: null, query: {} }, [...configErrors])
      try {
        return await fn(...args)
      } catch (error) {
        return internalError(name, resource, error)
      }
    }
  }

  function internalError(name, resource, error) {
    const receipt = receipts.build({
      requestId: 'internal',
      endpoint: name,
      resource,
      action: ACTION.read,
      status: STATUS.failClosed,
      reason: REASON.internalError,
      payload: { error: { kind: 'internal_error', message: resolver.scrub(String(error?.message ?? error)).slice(0, 200) } },
    })
    return envelope({ status: STATUS.failClosed, action: ACTION.read, output: null, receipt, reason: REASON.internalError, seed, requestId: 'internal' })
  }

  const namespaces = Object.fromEntries(NAMESPACES.map((ns) => [ns, {}]))
  for (const endpoint of READ_ENDPOINTS) {
    const [ns, method] = endpoint.name.split('.')
    namespaces[ns][method] = registerMethod(guard(endpoint.name, ns, (params) => runner.call(endpoint, params)), endpoint)
  }
  for (const [alias, canonical] of Object.entries(OCTOKIT_ALIASES)) {
    const [ns, method] = alias.split('.')
    const [cns, cmethod] = canonical.split('.')
    if (!namespaces[ns]) namespaces[ns] = {}
    if (!namespaces[ns][method]) namespaces[ns][method] = namespaces[cns][cmethod]
  }
  const writeMethods = createWriteMethods(pipeline)
  for (const [name, fn] of Object.entries(writeMethods)) {
    const [ns, method] = name.split('.')
    if (!namespaces[ns]) namespaces[ns] = {}
    namespaces[ns][method] = guardDeny(name, fn)
  }

  /** Write methods deny even when the client config is invalid. */
  function guardDeny(name, fn) {
    return async (...args) => {
      try {
        return await fn(...args)
      } catch (error) {
        return internalError(name, name.split('.')[0], error)
      }
    }
  }

  const kernelAliases = {}
  for (const [alias, target] of Object.entries(KERNEL_WRITE_ALIASES)) {
    const [ns, method] = target.split('.')
    kernelAliases[alias] = namespaces[ns][method]
  }

  const rawRequest = guard('request', 'request', async (method, path, params) => {
    const m = typeof method === 'string' ? method.toUpperCase() : ''
    if (m !== 'GET' && m !== 'HEAD') {
      return pipeline.deny({ endpoint: `request.${m || 'UNKNOWN'}`, resource: 'request', method: m || 'UNKNOWN', path: typeof path === 'string' ? path.slice(0, 200) : null, query: {}, category: 'github_write' })
    }
    const errors = []
    if (typeof path !== 'string' || !RAW_PATH_RE.test(path) || path.includes('/../') || path.endsWith('/..') || path.length > 2048) {
      errors.push({ field: 'path', message: 'must be an absolute API path without query, fragment, "..", or control characters' })
    }
    const checked = validateParams(params, { requestId: { validator: vRequestId }, query: { validator: vQueryObject } }, { allowExtra: [] })
    if (!checked.ok) errors.push(...checked.errors)
    if (errors.length) return pipeline.reject({ endpoint: 'request', resource: 'request', method: m, path: null, query: {} }, errors)
    return pipeline.execute({
      endpoint: 'request',
      resource: 'request',
      method: m,
      path,
      query: checked.value.query ?? {},
      accept: 'application/vnd.github+json',
      requestId: checked.value.requestId,
    })
  })

  const paginate = guard('paginate', 'request', async (target, params, paginateOptions) => {
    const endpoint = typeof target === 'string' ? endpointByName(target) : endpointOf(target)
    if (!endpoint) {
      return pipeline.reject({ endpoint: 'paginate', resource: 'request', method: 'GET', path: null, query: {} }, [{ field: '(endpoint)', message: 'unknown endpoint' }])
    }
    return runner.paginate(endpoint, params, paginateOptions)
  })

  const frozenNamespaces = Object.fromEntries(Object.entries(namespaces).map(([k, v]) => [k, Object.freeze(v)]))

  return Object.freeze({
    apiVersion: NX_API_VERSION,
    operational: false,
    token: Object.freeze({ present: resolver.state.present, name: resolver.state.name, fingerprint: resolver.state.fingerprint, invalid: resolver.state.invalid }),
    config: Object.freeze({
      transport: transport ? 'injected' : 'none',
      seed,
      timeoutMs: normaliseTimeout(opts.timeoutMs),
      retry: normaliseRetryOptions(opts.retry),
      etag: opts.etag !== false,
      audit: audit.enabled,
      requireToken: opts.requireToken === true,
      errors: Object.freeze(configErrors.map((e) => Object.freeze({ ...e }))),
    }),
    ...frozenNamespaces,
    ...kernelAliases,
    request: rawRequest,
    paginate,
    endpoints: () => READ_ENDPOINTS.map(describeEndpoint),
    writeOperations: () => WRITE_OPERATIONS.map((op) => ({ ...op })),
    audit: Object.freeze({ entries: () => audit.entries(), verify: () => audit.verify(), failures: () => audit.failures() }),
    etagStats: () => etagCache.stats(),
    clearEtagCache: () => etagCache.clear(),
  })
}

function vQueryObject(value, name = 'query') {
  if (!isPlainObject(value)) return { ok: false, value: undefined, error: { field: name, message: 'must be a plain object' } }
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    if (!/^[a-z_][a-z0-9_]{0,63}$/.test(key)) return { ok: false, value: undefined, error: { field: `${name}.${key}`, message: 'invalid query key' } }
    if (typeof v === 'string' && v.length <= 1024) out[key] = v
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v
    else if (typeof v === 'boolean') out[key] = v
    else return { ok: false, value: undefined, error: { field: `${name}.${key}`, message: 'must be a string, finite number or boolean' } }
  }
  return { ok: true, value: out, error: null }
}

function describeEndpoint(endpoint) {
  return {
    name: endpoint.name,
    method: endpoint.method,
    route: endpoint.route,
    paginated: endpoint.paginated,
    itemsKey: endpoint.itemsKey,
    requiresAuth: endpoint.requiresAuth,
    accept: ['json', ...endpoint.accept],
    summary: endpoint.summary,
  }
}

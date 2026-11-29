/**
 * Endpoint definitions and invocation.
 *
 * An endpoint is a frozen description of one GitHub REST read operation:
 * its route template, path-parameter validators, query schema, pagination
 * shape and receipt metadata. `createEndpointRunner` turns definitions into
 * callable methods that validate input, expand the route and hand a request
 * spec to the pipeline. `paginate` walks `Link: rel="next"` across pages with
 * page and item ceilings.
 */

import { canonicalize, envelope, sha256Hex } from '../_common/integration-api.mjs'
import { ACTION, DEFAULTS, LIMITS, REASON, STATUS } from './constants.mjs'
import { resolveAccept, resolveApiVersion } from './headers.mjs'
import { parseLinkHeader } from './link.mjs'
import { expandRoute, routeParams } from './route.mjs'
import { isPlainObject, vBoolean, vPage, vPerPage, vRequestId, validateParams } from './validate.mjs'

const ENDPOINT_REGISTRY = new WeakMap()

/**
 * @typedef {object} EndpointDefinition
 * @property {string} name          dotted name, e.g. `repos.get`
 * @property {string} route         route template, e.g. `/repos/{owner}/{repo}`
 * @property {Record<string, Function>} path   validators for route placeholders
 * @property {Record<string, { validator: Function, default?: unknown }>} [query]
 * @property {boolean} [paginated]
 * @property {string|null} [itemsKey]  key holding the array in wrapped list responses
 * @property {boolean} [requiresAuth]
 * @property {string[]} [accept]       allowed accept aliases besides `json`
 * @property {string|null} [refParam]  parameter recorded as the receipt ref
 * @property {string[]} [optionalPath] `{+name}` placeholders that may be omitted (e.g. the contents root)
 * @property {string} summary          one-line description (README)
 */

/** @returns {Readonly<EndpointDefinition & { resource: string, method: string }>} */
export function defineEndpoint(def) {
  const [resource] = def.name.split('.')
  const placeholders = routeParams(def.route)
  for (const name of placeholders) {
    if (typeof def.path?.[name] !== 'function') throw new TypeError(`endpoint ${def.name}: no validator for {${name}}`)
  }
  return Object.freeze({
    method: 'GET',
    query: {},
    paginated: false,
    itemsKey: null,
    requiresAuth: false,
    accept: [],
    refParam: null,
    optionalPath: [],
    ...def,
    resource,
    path: Object.freeze({ ...def.path }),
    placeholders: Object.freeze(placeholders),
  })
}

/** Optional query parameter helper for endpoint tables. */
export function opt(validator, defaultValue) {
  return defaultValue === undefined ? { validator } : { validator, default: defaultValue }
}

/**
 * @param {object} cfg
 * @param {ReturnType<import('./pipeline.mjs').createPipeline>} cfg.pipeline
 * @param {ReturnType<import('./receipts.mjs').createReceiptFactory>} cfg.receipts
 * @param {string} cfg.seed
 * @param {number} [cfg.defaultPerPage]
 */
export function createEndpointRunner(cfg) {
  const defaultPerPage = Number.isSafeInteger(cfg.defaultPerPage) && cfg.defaultPerPage > 0 ? Math.min(cfg.defaultPerPage, LIMITS.perPage) : DEFAULTS.perPage

  /** Validates and normalises a call to `endpoint`; returns `{ ok, spec | errors }`. */
  function prepare(endpoint, params) {
    if (params !== undefined && params !== null && !isPlainObject(params)) {
      return { ok: false, errors: [{ field: '(params)', message: 'must be a plain object' }], partial: {} }
    }
    const input = params ?? {}
    const schema = {}
    for (const name of endpoint.placeholders) schema[name] = { validator: endpoint.path[name], required: !endpoint.optionalPath.includes(name) }
    for (const [name, rule] of Object.entries(endpoint.query)) schema[name] = rule
    if (endpoint.paginated) {
      schema.page = { validator: vPage }
      schema.per_page = { validator: vPerPage }
    }
    schema.requestId = { validator: vRequestId }
    schema.useEtag = { validator: vBoolean }
    const extras = ['accept', 'apiVersion']
    const checked = validateParams(input, schema, { allowExtra: extras })
    const errors = checked.ok ? [] : [...checked.errors]
    const accept = resolveEndpointAccept(endpoint, input.accept)
    if (accept === null) errors.push({ field: 'accept', message: `must be one of: json${endpoint.accept.length ? ', ' + endpoint.accept.join(', ') : ''}` })
    const apiVersion = resolveApiVersion(input.apiVersion)
    if (apiVersion === null) errors.push({ field: 'apiVersion', message: 'is not a supported GitHub API version' })
    const partial = partialSpec(endpoint, input)
    if (errors.length) return { ok: false, errors, partial }

    const values = checked.value
    const path = expandRoute(endpoint.route, values)
    if (path === null) return { ok: false, errors: [{ field: '(route)', message: 'could not expand route' }], partial }
    const query = {}
    for (const name of Object.keys(endpoint.query)) {
      if (values[name] !== undefined) query[name] = values[name]
    }
    let page
    let perPage
    if (endpoint.paginated) {
      page = values.page ?? 1
      perPage = values.per_page ?? defaultPerPage
      query.page = page
      query.per_page = perPage
    }
    return {
      ok: true,
      spec: {
        endpoint: endpoint.name,
        resource: endpoint.resource,
        method: endpoint.method,
        path,
        query,
        accept,
        apiVersion,
        requestId: values.requestId,
        useEtag: values.useEtag,
        requiresAuth: endpoint.requiresAuth,
        repo: values.owner && values.repo ? `${values.owner}/${values.repo}` : null,
        ref: endpoint.refParam ? (values[endpoint.refParam] ?? null) : null,
        page,
        perPage,
      },
    }
  }

  async function call(endpoint, params) {
    const prepared = prepare(endpoint, params)
    if (!prepared.ok) return cfg.pipeline.reject(prepared.partial, prepared.errors)
    return cfg.pipeline.execute(prepared.spec)
  }

  /**
   * Fetches pages of a paginated endpoint until there is no `rel="next"`,
   * `maxPages` pages were read, or `maxItems` items were collected.
   */
  async function paginate(endpoint, params, options = {}) {
    if (!endpoint || !endpoint.paginated) {
      const partial = endpoint ? partialSpec(endpoint, params ?? {}) : { endpoint: 'paginate', resource: 'request' }
      return cfg.pipeline.reject(partial, [{ field: '(endpoint)', message: 'is not a paginated endpoint' }])
    }
    const opts = isPlainObject(options) ? options : {}
    const maxPages = clampInt(opts.maxPages, DEFAULTS.maxPages, LIMITS.maxPages)
    const maxItems = clampInt(opts.maxItems, DEFAULTS.maxItems, LIMITS.maxItems)
    const base = isPlainObject(params) ? { ...params } : params
    const first = prepare(endpoint, base)
    if (!first.ok) return cfg.pipeline.reject(first.partial, first.errors)

    const items = []
    const pageReceipts = []
    let pageParams = { ...(base ?? {}) }
    let pages = 0
    let truncated = false
    let stopReason = 'last_page'
    let totalCount = null
    for (;;) {
      if (pages >= maxPages) {
        truncated = true
        stopReason = 'max_pages'
        break
      }
      if (pageParams.requestId !== undefined) pageParams.requestId = `${base.requestId}.p${pages + 1}`
      const res = await call(endpoint, pageParams)
      if (res.status !== STATUS.ok) return res
      pages += 1
      pageReceipts.push(res.receipt?.id ?? null)
      const pageItems = extractItems(endpoint, res.output.data)
      if (pageItems === null) {
        return cfg.pipeline.reject({ ...first.spec }, [{ field: '(response)', message: `page ${pages} did not contain a list` }])
      }
      if (endpoint.itemsKey && Number.isSafeInteger(res.output.data?.total_count)) totalCount = res.output.data.total_count
      for (const item of pageItems) {
        if (items.length >= maxItems) {
          truncated = true
          stopReason = 'max_items'
          break
        }
        items.push(item)
      }
      if (truncated) break
      const { links } = parseLinkHeader(res.output.headers.link)
      if (!links.next) break
      if (links.next.path !== first.spec.path || !links.next.page) {
        truncated = true
        stopReason = 'link_rejected'
        break
      }
      const currentPage = pageParams.page ?? 1
      if (links.next.page <= currentPage) {
        truncated = true
        stopReason = 'link_not_advancing'
        break
      }
      pageParams = { ...pageParams, page: links.next.page }
      if (links.next.perPage) pageParams.per_page = links.next.perPage
    }

    const requestId = base?.requestId ?? `ghp_${sha256Hex(canonicalize({ seed: cfg.seed, endpoint: endpoint.name, params: first.spec.query })).slice(0, 24)}`
    const reason = truncated ? REASON.paginationTruncated : REASON.ok
    const output = {
      endpoint: endpoint.name,
      data: items,
      pages,
      count: items.length,
      totalCount,
      truncated,
      stopReason,
    }
    const receipt = cfg.receipts.build({
      requestId,
      endpoint: `${endpoint.name}#paginate`,
      resource: endpoint.resource,
      action: ACTION.read,
      status: STATUS.ok,
      reason,
      repo: first.spec.repo,
      ref: first.spec.ref,
      payload: { pages, count: items.length, truncated, stopReason, maxPages, maxItems, pageReceipts },
    })
    return envelope({ status: STATUS.ok, action: ACTION.read, output, receipt, reason, seed: cfg.seed, requestId })
  }

  return Object.freeze({ prepare, call, paginate })
}

function resolveEndpointAccept(endpoint, accept) {
  if (accept === undefined || accept === null || accept === '' || accept === 'json') return resolveAccept('json')
  if (typeof accept !== 'string') return null
  const resolved = resolveAccept(accept)
  if (!resolved) return null
  const allowed = new Set(['json', ...endpoint.accept].map((a) => resolveAccept(a)))
  return allowed.has(resolved) ? resolved : null
}

function partialSpec(endpoint, input) {
  const src = isPlainObject(input) ? input : {}
  const owner = typeof src.owner === 'string' ? src.owner.slice(0, 64) : null
  const repo = typeof src.repo === 'string' ? src.repo.slice(0, 128) : null
  return {
    endpoint: endpoint.name,
    resource: endpoint.resource,
    method: endpoint.method,
    path: null,
    query: {},
    repo: owner && repo ? `${owner}/${repo}` : null,
    requestId: typeof src.requestId === 'string' && vRequestId(src.requestId).ok ? src.requestId : undefined,
  }
}

/** Returns the list contained in a page (`data` or `data[itemsKey]`), or null. */
export function extractItems(endpoint, data) {
  if (endpoint.itemsKey) {
    const list = data?.[endpoint.itemsKey]
    return Array.isArray(list) ? list : null
  }
  return Array.isArray(data) ? data : null
}

function clampInt(value, fallback, max) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, max) : fallback
}

/** Associates an endpoint with the bound method so `paginate(fn)` can find it. */
export function registerMethod(fn, endpoint) {
  ENDPOINT_REGISTRY.set(fn, endpoint)
  return fn
}

export function endpointOf(fn) {
  return typeof fn === 'function' ? (ENDPOINT_REGISTRY.get(fn) ?? null) : null
}

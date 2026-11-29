/**
 * Request pipeline.
 *
 *   validate → transport check → token policy → headers (+ If-None-Match)
 *   → transport with timeout → classify → bounded retry (429 / 502-504)
 *   → parse body → ETag store / 304 replay → scrub → receipt → audit → envelope
 *
 * The pipeline never throws. Every exit path returns a frozen
 * nx-integration/v1 envelope built with the shared `envelope` kernel.
 */

import { canonicalize, envelope, redactValue, sha256Hex } from '../_common/integration-api.mjs'
import { ACTION, PUBLIC_RESPONSE_HEADERS, REASON, STATUS } from './constants.mjs'
import { LOCAL_ERRORS, classifyStatus, describeError, extractGithubError } from './errors.mjs'
import { etagKey } from './etag.mjs'
import { buildRequestHeaders, normaliseResponseHeaders, pickHeaders, redactRequestHeaders } from './headers.mjs'
import { paginationSummary } from './link.mjs'
import { decideRetry } from './retry.mjs'
import { canonicalQuery } from './route.mjs'
import { withTimeout } from './timeout.mjs'

const READ_METHODS = new Set(['GET', 'HEAD'])
const TEXT_ACCEPT_RE = /\.(?:diff|patch|sha)$|\.raw\+json$|\.html\+json$/

/**
 * @param {object} cfg
 * @param {{ request: Function }|null} cfg.transport
 * @param {ReturnType<import('./token.mjs').createTokenResolver>} cfg.resolver
 * @param {string} cfg.seed
 * @param {() => number} cfg.clock
 * @param {(ms: number) => Promise<void>} cfg.sleep
 * @param {number} cfg.timeoutMs
 * @param {ReturnType<import('./retry.mjs').normaliseRetryOptions>} cfg.retry
 * @param {ReturnType<import('./etag.mjs').createEtagCache>} cfg.etagCache
 * @param {ReturnType<import('./receipts.mjs').createReceiptFactory>} cfg.receipts
 * @param {ReturnType<import('./audit.mjs').createAuditHook>} cfg.audit
 * @param {boolean} cfg.requireToken
 * @param {string} cfg.apiVersion
 * @param {string} [cfg.userAgent]
 */
export function createPipeline(cfg) {
  let counter = 0

  function nextRequestId(spec) {
    if (typeof spec.requestId === 'string' && spec.requestId) return spec.requestId
    counter += 1
    return `ghr_${sha256Hex(canonicalize({ seed: cfg.seed, endpoint: spec.endpoint ?? '', n: counter })).slice(0, 24)}`
  }

  function finish({ spec, requestId, status, reason, output, auditKind, receiptPayload, headers, attempts, httpStatus, action = ACTION.read }) {
    const receipt = cfg.receipts.build({
      requestId,
      endpoint: spec.endpoint ?? 'request',
      resource: spec.resource ?? 'request',
      action,
      status,
      reason,
      repo: spec.repo ?? null,
      ref: spec.ref ?? null,
      payload: cfg.resolver.scrub({
        method: spec.method ?? null,
        path: spec.path ?? null,
        query: spec.query ?? {},
        request: { headers: redactRequestHeaders(headers ?? {}) },
        auth: { present: cfg.resolver.state.present, envName: cfg.resolver.state.name, fingerprint: cfg.resolver.state.fingerprint },
        ...receiptPayload,
      }),
    })
    cfg.audit.record(auditKind, {
      requestId,
      endpoint: spec.endpoint,
      method: spec.method,
      path: spec.path,
      query: spec.query,
      headers,
      status,
      reason,
      attempts,
      httpStatus,
      identity: cfg.resolver.state.fingerprint ?? 'anonymous',
    })
    return envelope({
      status,
      action,
      output: status === STATUS.ok ? output : null,
      receipt,
      reason,
      seed: cfg.seed,
      requestId,
    })
  }

  function failLocal(spec, requestId, errorClass, detail, { headers, attempts = 0, httpStatus = null, github = null } = {}) {
    return finish({
      spec,
      requestId,
      status: errorClass.status,
      reason: errorClass.reason,
      output: null,
      auditKind: 'error',
      receiptPayload: { error: describeError({ errorClass, httpStatus, attempts, github, detail }) },
      headers,
      attempts,
      httpStatus,
    })
  }

  /** Denies a side-effecting call without touching the transport. */
  function deny(spec) {
    const requestId = nextRequestId(spec)
    return finish({
      spec: { ...spec, method: spec.method ?? 'WRITE' },
      requestId,
      status: STATUS.failClosed,
      reason: REASON.deniedSideEffect,
      output: null,
      auditKind: 'deny',
      action: ACTION.deny,
      receiptPayload: {
        error: describeError({ errorClass: LOCAL_ERRORS.deniedSideEffect, detail: { operation: spec.endpoint, category: spec.category ?? 'github_write', wave: 'BUILD-NX', policy: 'write_surface_disabled' } }),
        humanApproved: spec.humanApproved === true,
      },
      headers: {},
      attempts: 0,
      httpStatus: null,
    })
  }

  /** Rejects a call whose parameters failed validation. */
  function reject(spec, errors) {
    const requestId = nextRequestId(spec)
    return failLocal(spec, requestId, LOCAL_ERRORS.malformedInput, { errors })
  }

  /**
   * @param {object} spec
   * @param {string} spec.endpoint
   * @param {string} spec.resource
   * @param {string} spec.method
   * @param {string} spec.path
   * @param {object} [spec.query]
   * @param {string} spec.accept
   * @param {string} [spec.requestId]
   * @param {string|null} [spec.repo]
   * @param {string|null} [spec.ref]
   * @param {boolean} [spec.useEtag]
   * @param {boolean} [spec.requiresAuth]
   * @param {number} [spec.page]
   * @param {number} [spec.perPage]
   */
  async function execute(spec) {
    const requestId = nextRequestId(spec)
    const query = canonicalQuery(spec.query)
    const base = { ...spec, query }
    if (!READ_METHODS.has(spec.method)) return deny(base)
    if (!cfg.transport || typeof cfg.transport.request !== 'function') {
      return failLocal(base, requestId, LOCAL_ERRORS.transportForbidden, { note: 'no injected transport; network access is disabled' })
    }
    if (!cfg.resolver.state.present && (cfg.requireToken || spec.requiresAuth)) {
      return failLocal(base, requestId, LOCAL_ERRORS.missingToken, {
        envNames: cfg.resolver.state.names,
        invalidName: cfg.resolver.state.invalidName,
        requiredBy: cfg.requireToken ? 'client' : 'endpoint',
      })
    }

    const identity = cfg.resolver.state.fingerprint ?? 'anonymous'
    const cacheKey = etagKey({ method: spec.method, path: spec.path, query, accept: spec.accept, identity })
    const cached = spec.useEtag === false ? null : cfg.etagCache.peek(cacheKey)
    const headers = buildRequestHeaders({
      accept: spec.accept,
      apiVersion: spec.apiVersion ?? cfg.apiVersion,
      authorization: cfg.resolver.authorizationHeader(),
      ifNoneMatch: cached?.etag ?? null,
      userAgent: cfg.userAgent,
    })

    const waits = []
    let attempts = 0
    for (;;) {
      attempts += 1
      const outcome = await withTimeout(
        (signal) =>
          cfg.transport.request({
            method: spec.method,
            path: spec.path,
            query: { ...query },
            headers: { ...headers },
            body: null,
            timeoutMs: cfg.timeoutMs,
            signal,
          }),
        cfg.timeoutMs,
      )
      if (outcome.timedOut) {
        return failLocal(base, requestId, LOCAL_ERRORS.timeout, { timeoutMs: cfg.timeoutMs, waits }, { headers, attempts })
      }
      if ('error' in outcome) {
        return failLocal(base, requestId, LOCAL_ERRORS.transportError, { message: safeMessage(outcome.error), waits }, { headers, attempts })
      }
      const res = outcome.value
      if (!res || typeof res !== 'object' || !Number.isSafeInteger(res.status)) {
        return failLocal(base, requestId, LOCAL_ERRORS.malformedResponse, { problem: 'response is not { status, headers, body }', waits }, { headers, attempts })
      }
      const resHeaders = normaliseResponseHeaders(res.headers)
      const errorClass = classifyStatus(res.status)

      if (errorClass.retryable) {
        const decision = decideRetry({ status: res.status, headers: resHeaders, attempt: attempts, nowMs: safeClock(cfg.clock), options: cfg.retry })
        if (decision.retry) {
          waits.push({ attempt: attempts, status: res.status, waitMs: decision.waitMs, source: decision.source })
          try {
            await cfg.sleep(decision.waitMs)
          } catch {
            // A failing sleeper must not abort the call; continue immediately.
          }
          continue
        }
        const parsed = parseBody(res.body, resHeaders, spec.accept)
        return failLocal(
          base,
          requestId,
          errorClass,
          { giveUp: decision.giveUp, lastWaitMs: decision.waitMs, waitSource: decision.source, waits, rateLimit: rateLimitSnapshot(resHeaders) },
          { headers, attempts, httpStatus: res.status, github: parsed.ok ? extractGithubError(parsed.value) : null },
        )
      }

      if (errorClass.status !== STATUS.ok) {
        const parsed = parseBody(res.body, resHeaders, spec.accept)
        const detail = { waits, rateLimit: rateLimitSnapshot(resHeaders) }
        if (errorClass.reason === REASON.httpRedirect && resHeaders.location) detail.location = resHeaders.location
        if (res.status === 403) detail.policy = 'single_attempt_no_retry'
        return failLocal(base, requestId, errorClass, detail, {
          headers,
          attempts,
          httpStatus: res.status,
          github: parsed.ok ? extractGithubError(parsed.value) : null,
        })
      }

      const publicHeaders = pickHeaders(resHeaders, PUBLIC_RESPONSE_HEADERS)
      if (res.status === 304) {
        if (!cached) {
          return failLocal(base, requestId, LOCAL_ERRORS.malformedResponse, { problem: '304 without a cached representation', waits }, { headers, attempts, httpStatus: 304 })
        }
        cfg.etagCache.get(cacheKey)
        const output = buildOutput({ spec, status: 304, data: cached.data, headers: { ...cached.headers, ...publicHeaders }, etag: cached.etag, notModified: true, attempts })
        return finish({
          spec: base,
          requestId,
          status: STATUS.ok,
          reason: REASON.notModified,
          output,
          auditKind: 'client_call',
          receiptPayload: { response: receiptResponse(304, publicHeaders, attempts, waits, true) },
          headers,
          attempts,
          httpStatus: 304,
        })
      }

      let data = null
      if (spec.method !== 'HEAD' && res.status !== 204) {
        const parsed = parseBody(res.body, resHeaders, spec.accept)
        if (!parsed.ok) {
          return failLocal(base, requestId, LOCAL_ERRORS.malformedResponse, { problem: parsed.problem, waits }, { headers, attempts, httpStatus: res.status })
        }
        data = parsed.value
      }
      data = cfg.resolver.scrub(redactValue(data))
      const etag = typeof resHeaders.etag === 'string' ? resHeaders.etag : null
      if (etag && spec.useEtag !== false && spec.method === 'GET') {
        cfg.etagCache.set(cacheKey, { etag, data, headers: publicHeaders })
      }
      const output = buildOutput({ spec, status: res.status, data, headers: publicHeaders, etag, notModified: false, attempts })
      return finish({
        spec: base,
        requestId,
        status: STATUS.ok,
        reason: REASON.ok,
        output,
        auditKind: 'client_call',
        receiptPayload: { response: receiptResponse(res.status, publicHeaders, attempts, waits, false) },
        headers,
        attempts,
        httpStatus: res.status,
      })
    }
  }

  return Object.freeze({ execute, deny, reject })
}

function buildOutput({ spec, status, data, headers, etag, notModified, attempts }) {
  return {
    endpoint: spec.endpoint,
    httpStatus: status,
    data,
    etag,
    notModified,
    attempts,
    pagination: paginationSummary(headers.link, { page: spec.page, perPage: spec.perPage }),
    rateLimit: rateLimitSnapshot(headers),
    headers,
  }
}

function receiptResponse(status, headers, attempts, waits, notModified) {
  return {
    httpStatus: status,
    attempts,
    waits,
    notModified,
    githubRequestId: headers['x-github-request-id'] ?? null,
    etag: headers.etag ?? null,
  }
}

/** Extracts the numeric rate-limit headers; absent values are `null`. */
export function rateLimitSnapshot(headers) {
  const num = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null)
  return {
    limit: num(headers?.['x-ratelimit-limit']),
    remaining: num(headers?.['x-ratelimit-remaining']),
    reset: num(headers?.['x-ratelimit-reset']),
    used: num(headers?.['x-ratelimit-used']),
    resource: typeof headers?.['x-ratelimit-resource'] === 'string' ? headers['x-ratelimit-resource'] : null,
  }
}

/**
 * Parses a transport body. Objects and arrays are used as-is (after a
 * structured clone through JSON to drop functions and prototypes); strings and
 * byte arrays are decoded and parsed as JSON unless the Accept header asked
 * for a text representation.
 */
export function parseBody(body, headers, accept) {
  if (body === undefined || body === null) return { ok: true, value: null }
  let text = null
  if (typeof body === 'string') text = body
  else if (body instanceof Uint8Array) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    } catch {
      return { ok: false, problem: 'body is not valid UTF-8' }
    }
  }
  const wantsText = typeof accept === 'string' && TEXT_ACCEPT_RE.test(accept)
  const contentType = headers?.['content-type'] ?? ''
  if (text !== null) {
    if (wantsText && !/json/i.test(contentType)) return { ok: true, value: text }
    if (text.trim() === '') return { ok: true, value: null }
    try {
      return { ok: true, value: JSON.parse(text) }
    } catch {
      return { ok: false, problem: 'body is not valid JSON' }
    }
  }
  if (typeof body === 'object') {
    try {
      return { ok: true, value: JSON.parse(JSON.stringify(body)) }
    } catch {
      return { ok: false, problem: 'body is not JSON-serialisable' }
    }
  }
  if (typeof body === 'number' || typeof body === 'boolean') return { ok: true, value: body }
  return { ok: false, problem: `unsupported body type ${typeof body}` }
}

function safeClock(clock) {
  try {
    const v = clock()
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

function safeMessage(error) {
  try {
    const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    return redactValue(text.slice(0, 300))
  } catch {
    return 'transport threw a non-printable value'
  }
}

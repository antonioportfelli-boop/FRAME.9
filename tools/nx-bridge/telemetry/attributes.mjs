/** Extract low-cardinality, redacted attributes from an integration call. */
import { DEFAULT_TRACE_ATTRIBUTE_KEYS } from './constants.mjs'
import { asFinite, asInteger, asObject, asString } from './guards.mjs'
import { publicHeaders, rateLimitFromHeaders } from './headers.mjs'
import { catalogResource, resourceLabel } from './labels.mjs'
import { redactAll } from './redaction.mjs'
import { classifyCall } from './taxonomy/classify.mjs'

export function extractResource(input) {
  const src = asObject(input) || {}
  const repo = asString(src.repo, '') || asString(src.attributes?.repo, '')
  const site = asString(src.siteId, '') || asString(src.site, '') || asString(src.attributes?.siteId, '')
  const model = asString(src.model, '') || asString(src.attributes?.model, '')
  const raw = repo || site || model || asString(src.resource, '')
  return Object.freeze({
    repo: repo || null,
    site: site || null,
    model: model || null,
    raw: raw || null,
    catalog: catalogResource(raw) || catalogResource(repo) || catalogResource(site),
    label: resourceLabel(raw || repo || site || 'other'),
  })
}

export function extractDuration(input, clockNow) {
  const src = asObject(input) || {}
  if (asFinite(src.durationMs, null) !== null) return asFinite(src.durationMs, 0)
  const start = asFinite(src.startedAt, null)
  const end = asFinite(src.endedAt, clockNow)
  if (start === null || end === null || end < start) return null
  return end - start
}

export function extractRateLimit(input) {
  const src = asObject(input) || {}
  if (src.rateLimit && typeof src.rateLimit === 'object') {
    return Object.freeze({
      remaining: asInteger(src.rateLimit.remaining, null),
      limit: asInteger(src.rateLimit.limit, null),
      reset: asInteger(src.rateLimit.reset, null),
      used: asInteger(src.rateLimit.used, null),
    })
  }
  return rateLimitFromHeaders(src.headers)
}

export function extractQueueDepth(input) {
  const src = asObject(input) || {}
  return asInteger(src.queueDepth ?? src.queue?.depth, null)
}

export function buildAttributes(input) {
  const src = asObject(input) || {}
  const cls = classifyCall(src)
  const resource = extractResource(src)
  const headers = publicHeaders(src.headers)
  const raw = redactAll({
    source: cls.source,
    action: cls.action,
    status: cls.status,
    reason: cls.reason,
    mode: cls.mode,
    result_class: cls.resultClass,
    resource: resource.label,
    model: resource.model,
    repo: resource.catalog ? resource.label : undefined,
    site: resource.site && resource.catalog ? resource.label : undefined,
    http_status: asInteger(src.httpStatus, null),
    queue_depth: extractQueueDepth(src),
    ratelimit_remaining: extractRateLimit(src).remaining,
    duration_ms: extractDuration(src, src.now),
    requestId: asString(src.requestId, ''),
  })
  const out = {}
  for (const key of DEFAULT_TRACE_ATTRIBUTE_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') out[key] = raw[key]
  }
  if (raw.requestId) out.requestId = raw.requestId
  if (Object.keys(headers).length) out.headers = headers
  return Object.freeze({
    classification: cls,
    resource,
    attributes: Object.freeze(out),
    headers,
    rateLimit: extractRateLimit(src),
    queueDepth: extractQueueDepth(src),
    durationMs: extractDuration(src, src.now),
  })
}

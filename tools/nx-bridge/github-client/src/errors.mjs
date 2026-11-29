/**
 * Typed error map. Translates HTTP statuses and transport failures into the
 * nx-integration/v1 `status` / `reason` pair plus a structured `error` object
 * that is placed in the receipt (never in `output`).
 */

import { redactValue } from '../_common/integration-api.mjs'
import { REASON, STATUS } from './constants.mjs'

/**
 * @typedef {object} ErrorClass
 * @property {'ok'|'reject'|'fail_closed'} status
 * @property {string} reason
 * @property {string} kind  short human label
 * @property {boolean} retryable whether the retry policy may consider it
 */

const STATUS_TABLE = Object.freeze({
  401: { status: STATUS.reject, reason: REASON.http401, kind: 'unauthorized', retryable: false },
  403: { status: STATUS.failClosed, reason: REASON.http403, kind: 'forbidden', retryable: false },
  404: { status: STATUS.reject, reason: REASON.http404, kind: 'not_found', retryable: false },
  409: { status: STATUS.reject, reason: REASON.http409, kind: 'conflict', retryable: false },
  422: { status: STATUS.reject, reason: REASON.http422, kind: 'validation_failed', retryable: false },
  429: { status: STATUS.reject, reason: REASON.http429, kind: 'rate_limited', retryable: true },
})

/** @returns {ErrorClass} */
export function classifyStatus(status) {
  if (!Number.isSafeInteger(status) || status < 100 || status > 599) {
    return { status: STATUS.reject, reason: REASON.malformedResponse, kind: 'invalid_status', retryable: false }
  }
  if (status >= 200 && status < 300) return { status: STATUS.ok, reason: REASON.ok, kind: 'success', retryable: false }
  if (status === 304) return { status: STATUS.ok, reason: REASON.notModified, kind: 'not_modified', retryable: false }
  if (STATUS_TABLE[status]) return { ...STATUS_TABLE[status] }
  if (status >= 300 && status < 400) return { status: STATUS.reject, reason: REASON.httpRedirect, kind: 'redirect', retryable: false }
  if (status >= 500) {
    const retryable = status === 502 || status === 503 || status === 504
    return { status: STATUS.reject, reason: REASON.http5xx, kind: 'server_error', retryable }
  }
  return { status: STATUS.reject, reason: REASON.httpUnexpected, kind: 'unexpected_status', retryable: false }
}

/** Error classes for failures that happen before or around the HTTP exchange. */
export const LOCAL_ERRORS = Object.freeze({
  malformedInput: Object.freeze({ status: STATUS.reject, reason: REASON.malformedInput, kind: 'malformed_input' }),
  missingToken: Object.freeze({ status: STATUS.failClosed, reason: REASON.missingToken, kind: 'missing_token' }),
  transportForbidden: Object.freeze({ status: STATUS.failClosed, reason: REASON.transportForbidden, kind: 'no_transport' }),
  transportError: Object.freeze({ status: STATUS.failClosed, reason: REASON.transportError, kind: 'transport_threw' }),
  timeout: Object.freeze({ status: STATUS.failClosed, reason: REASON.timeout, kind: 'timeout' }),
  malformedResponse: Object.freeze({ status: STATUS.reject, reason: REASON.malformedResponse, kind: 'malformed_response' }),
  deniedSideEffect: Object.freeze({ status: STATUS.failClosed, reason: REASON.deniedSideEffect, kind: 'denied_side_effect' }),
  internalError: Object.freeze({ status: STATUS.failClosed, reason: REASON.internalError, kind: 'internal_error' }),
})

const MAX_MESSAGE = 500

function clip(text) {
  if (typeof text !== 'string') return null
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text
}

/**
 * Extracts GitHub's error document (`message`, `documentation_url`, `errors`)
 * from a response body. All strings are clipped and redacted.
 */
export function extractGithubError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const out = {}
  if (typeof body.message === 'string') out.message = clip(body.message)
  if (typeof body.documentation_url === 'string') out.documentationUrl = clip(body.documentation_url)
  if (typeof body.status === 'string') out.status = clip(body.status)
  if (Array.isArray(body.errors)) {
    out.errors = body.errors.slice(0, 20).map((item) => {
      if (typeof item === 'string') return { message: clip(item) }
      if (!item || typeof item !== 'object') return {}
      const entry = {}
      for (const key of ['resource', 'field', 'code', 'message']) {
        if (typeof item[key] === 'string') entry[key] = clip(item[key])
      }
      return entry
    })
  }
  return Object.keys(out).length ? redactValue(out) : null
}

/** Builds the receipt-level error description. */
export function describeError({ errorClass, httpStatus = null, attempts = 0, github = null, detail = null }) {
  const description = {
    kind: errorClass.kind,
    reason: errorClass.reason,
    httpStatus,
    attempts,
  }
  if (github) description.github = github
  if (detail && typeof detail === 'object') description.detail = redactValue(detail)
  return description
}

/** Validation errors from `validateParams` rendered for a receipt. */
export function describeValidation(errors) {
  const list = Array.isArray(errors) ? errors.slice(0, 20) : []
  return list.map((e) => ({ field: String(e?.field ?? ''), message: String(e?.message ?? '') }))
}

/**
 * Audit hook. Wraps the shared hash-chained audit log and records one entry
 * per client call. The `Authorization` header is replaced before the payload
 * reaches the log (the log's own key-based redaction is a second layer), and
 * the credential appears only as its 12-character fingerprint under
 * `identity` (`anonymous` when no token is configured).
 *
 * A failing sink never affects the client call: errors are counted and
 * swallowed.
 */

import { createAuditLog } from '../_common/audit-log.mjs'
import { redactValue } from '../_common/integration-api.mjs'
import { redactRequestHeaders } from './headers.mjs'

export const AUDIT_ACTOR = 'nx-bridge/github-client'

/**
 * @param {object} [options]
 * @param {object|false|null} [options.log] an audit log from `createAuditLog`, a sink
 *   `{ append(entry), list() }`, `false` to disable, or omitted for an in-memory log
 * @param {() => number} options.clock
 * @param {string} [options.actor]
 * @param {string} [options.seed]
 */
export function createAuditHook({ log, clock, actor = AUDIT_ACTOR, seed = '' } = {}) {
  if (log === false) return disabledHook()
  let target
  if (log && typeof log.append === 'function' && typeof log.verifyChain === 'function') {
    target = log
  } else if (log && typeof log.append === 'function' && typeof log.list === 'function') {
    target = createAuditLog({ sink: log })
  } else {
    target = createAuditLog()
  }
  let failures = 0

  function record(kind, { requestId = '', endpoint, method, path, query, headers, status, reason, attempts, httpStatus, identity } = {}) {
    const payload = {
      endpoint: endpoint ?? null,
      method: method ?? null,
      path: path ?? null,
      query: query ?? {},
      headers: redactRequestHeaders(headers),
      status: status ?? null,
      reason: reason ?? null,
      attempts: Number.isSafeInteger(attempts) ? attempts : 0,
      httpStatus: Number.isSafeInteger(httpStatus) ? httpStatus : null,
      identity: identity ?? 'anonymous',
    }
    let ts
    try {
      ts = new Date(clock()).toISOString()
    } catch {
      ts = new Date(0).toISOString()
    }
    try {
      const res = target.append({ ts, actor, kind, payload: redactValue(payload), requestId, seed })
      if (!res || res.status !== 'ok') failures += 1
    } catch {
      failures += 1
    }
  }

  return Object.freeze({
    enabled: true,
    record,
    entries: () => safeList(target),
    verify: () => safeVerify(target),
    failures: () => failures,
  })
}

function safeList(target) {
  try {
    return target.list()
  } catch {
    return []
  }
}

function safeVerify(target) {
  try {
    return target.verifyChain()
  } catch {
    return { ok: false, breakAt: -1 }
  }
}

function disabledHook() {
  return Object.freeze({
    enabled: false,
    record() {},
    entries: () => [],
    verify: () => ({ ok: true, breakAt: 0, length: 0 }),
    failures: () => 0,
  })
}

/**
 * Injected-transport caller with timeout, bounded retries and a typed status
 * map. The package never calls fetch; if no transport is injected the caller
 * returns `transport_forbidden`.
 *
 * transport.request({ method, path, url, query, headers, body, timeoutMs })
 *   -> Promise<{ status, headers, body }>
 */
import { isRetryableStatus, reasonForStatus, REASONS } from './reason-codes.mjs'
import { descriptorIsRedacted } from './request-builder.mjs'

export const DEFAULT_RETRY = Object.freeze({ maxRetries: 2, baseDelayMs: 250, maxDelayMs: 4000 })

/** Exponential backoff schedule (deterministic, no jitter). */
export function backoffDelay(attempt, { baseDelayMs = 250, maxDelayMs = 4000 } = {}) {
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt))
}

/** Parse Retry-After (seconds or HTTP date) into milliseconds relative to `now`. */
export function parseRetryAfter(value, now = 0) {
  if (value === undefined || value === null || value === '') return null
  const s = String(value).trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000)
  const t = Date.parse(s)
  if (Number.isFinite(t)) return Math.max(0, t - now)
  return null
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
  return key === undefined ? undefined : headers[key]
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timeout: true }), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Call the transport. Resolves to
 * { ok, status, headers, body, reason, attempts, retryAfterMs, delays }.
 * Never rejects.
 */
export async function callTransport(transport, descriptor, options = {}) {
  const retry = { ...DEFAULT_RETRY, ...(options.retry ?? {}) }
  const sleep = typeof options.sleep === 'function' ? options.sleep : defaultSleep
  const now = typeof options.now === 'function' ? options.now : () => 0
  const timeoutMs = Number.isFinite(descriptor?.timeoutMs) ? descriptor.timeoutMs : 30000
  const result = { ok: false, status: 0, headers: {}, body: null, reason: REASONS.TRANSPORT_ERROR, attempts: 0, retryAfterMs: null, delays: [] }
  if (!transport || typeof transport.request !== 'function') return { ...result, reason: REASONS.TRANSPORT_FORBIDDEN }
  if (!descriptorIsRedacted(descriptor)) return { ...result, reason: REASONS.MALFORMED_INPUT }
  for (let attempt = 0; attempt <= retry.maxRetries; attempt += 1) {
    result.attempts = attempt + 1
    let res
    try {
      res = await withTimeout(Promise.resolve(transport.request({ ...descriptor })), timeoutMs)
    } catch {
      result.reason = REASONS.TRANSPORT_ERROR
      return result
    }
    if (res && res.__timeout) {
      result.reason = REASONS.TIMEOUT
      return result
    }
    if (!res || typeof res !== 'object' || !Number.isInteger(res.status)) {
      result.reason = REASONS.TRANSPORT_ERROR
      return result
    }
    result.status = res.status
    result.headers = res.headers && typeof res.headers === 'object' ? { ...res.headers } : {}
    result.body = res.body ?? null
    result.reason = reasonForStatus(res.status)
    if (res.status >= 200 && res.status < 300) {
      result.ok = true
      return result
    }
    if (res.status === 403) return result
    result.retryAfterMs = parseRetryAfter(headerValue(result.headers, 'retry-after'), now())
    if (!isRetryableStatus(res.status) || attempt === retry.maxRetries) return result
    const delay = result.retryAfterMs ?? backoffDelay(attempt, retry)
    if (delay > retry.maxDelayMs) return result
    result.delays.push(delay)
    await sleep(delay)
  }
  return result
}

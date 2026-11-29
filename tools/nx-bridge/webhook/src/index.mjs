/**
 * Public entry point for tools/nx-bridge/webhook.
 *
 *   import { createWebhookHandler, handle } from './src/index.mjs'
 *
 * `createWebhookHandler(config).handle(raw, headers)` is the primary API.
 * `handle(raw, headers, config)` is a convenience wrapper that keeps one
 * handler (and therefore one nonce store) per config object.
 * `operational` is always false.
 */
import { failClosed } from '../_common/integration-api.mjs'
import { createWebhookHandler } from './handler.mjs'

export const operational = false
export const WEBHOOK_PACKAGE = 'nx-bridge/webhook'

const handlers = new WeakMap()

/** Convenience wrapper. Without a config object it fails closed (no secrets). */
export function handle(raw, headers, config) {
  if (!config || typeof config !== 'object') return failClosed('missing_token')
  let h = handlers.get(config)
  if (!h) {
    h = createWebhookHandler(config)
    handlers.set(config, h)
  }
  return h.handle(raw, headers, config.route ? { expectedSource: config.route } : {})
}

export { createWebhookHandler, DEFAULT_GITHUB_NONCE_TTL_MS, DEFAULT_REQUIRE_TIMESTAMP } from './handler.mjs'
export { REASONS, REASON_CODES, statusFor, httpStatusFor, isKnownReason } from './reasons.mjs'
export { HEADER_MAPS, SECURITY_HEADERS, normalizeHeaders, detectSource } from './headers.mjs'
export { parseStrictJson, extractFormField } from './strict-json.mjs'
export { parseContentType, checkContentType, ALLOWED_MEDIA_TYPES } from './content-type.mjs'
export { readRawBody, DEFAULT_MAX_BODY_BYTES } from './body.mjs'
export { systemClock, fixedClock, manualClock } from './clock.mjs'
export { createNonceStore } from './nonce-store.mjs'
export { createRateLimiter, DEFAULT_RATE_LIMITS } from './rate-limit.mjs'
export { checkWindow, DEFAULT_WINDOW_MS, DEFAULT_FUTURE_SKEW_MS } from './timestamp.mjs'
export { createSecretTable } from './secrets.mjs'
export { requestSideEffect, classifySideEffect, findSideEffectRequest } from './side-effects.mjs'
export { normalizeEvent } from './normalize/index.mjs'
export { createReceiptFactory, verifyReceipt } from './receipt.mjs'
export { createWebhookAudit } from './audit.mjs'
export { createHttpAdapter } from './http-adapter.mjs'
export { createMockEmitter, syntheticSecret, syntheticWhsec } from './mock-emitter.mjs'

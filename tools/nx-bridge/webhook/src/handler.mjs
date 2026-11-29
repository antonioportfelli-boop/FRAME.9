/**
 * Webhook handler: the single pure entry point `handle(raw, headers)`.
 *
 * Pipeline (each step fails closed and is audited):
 *
 *   1. clock read                       internal_error
 *   2. header normalisation             malformed_input / header_invalid
 *   3. duplicated security headers      header_duplicate
 *   4. source detection / route match   unknown_source / ambiguous_source / source_mismatch
 *   5. per-source rate limit            rate_limited
 *   6. Content-Type allow-list          unsupported_media_type
 *   7. body cap + strict UTF-8          body_too_large / body_empty / invalid_utf8
 *   8. Content-Length consistency       header_invalid / malformed_input
 *   9. secret presence                  missing_token
 *  10. provider signature over raw bytes signature_invalid / signature_downgrade / nonce_missing / timestamp_missing
 *  11. strict JSON (no duplicate keys)  json_invalid / duplicate_key / prototype_key / json_too_deep / number_unsafe
 *  12. timestamp window                 timestamp_missing / timestamp_window
 *  13. nonce replay check + record      replay / nonce_store_full
 *  14. event normalisation              unsupported_event / schema_invalid
 *  15. side-effect guard                denied_side_effect (receipt type nx.deny)
 *  16. signed receipt                   ok
 *
 * The handler holds state only in the injected nonce store, rate limiter and
 * audit sink; given the same clock, seed and stores it is deterministic.
 */
import { envelope } from '../_common/integration-api.mjs'
import { createWebhookAudit, hexDigest } from './audit.mjs'
import { checkContentLength, DEFAULT_MAX_BODY_BYTES, readRawBody } from './body.mjs'
import { isoAt, readClock, systemClock } from './clock.mjs'
import { ALLOWED_MEDIA_TYPES, checkContentType } from './content-type.mjs'
import { detectSource, normalizeHeaders, pickHeaders, securityDuplicates } from './headers.mjs'
import { createNonceStore } from './nonce-store.mjs'
import { normalizeEvent } from './normalize/index.mjs'
import { createRateLimiter } from './rate-limit.mjs'
import { statusFor } from './reasons.mjs'
import { createReceiptFactory } from './receipt.mjs'
import { createSecretTable } from './secrets.mjs'
import { extractFormField, parseStrictJson } from './strict-json.mjs'
import { checkWindow, DEFAULT_FUTURE_SKEW_MS, DEFAULT_WINDOW_MS, parseIsoInstant } from './timestamp.mjs'
import { verifyGithub } from './verify/github.mjs'
import { verifyNetlify } from './verify/netlify.mjs'
import { verifyNx } from './verify/nx.mjs'
import { verifyOpenai } from './verify/openai.mjs'

export const DEFAULT_GITHUB_NONCE_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_REQUIRE_TIMESTAMP = Object.freeze({ github: false, netlify: true, openai: true, nx: true })

const VERIFIERS = Object.freeze({ github: verifyGithub, netlify: verifyNetlify, openai: verifyOpenai, nx: verifyNx })

function bodyCapFor(maxBodyBytes, source) {
  if (Number.isSafeInteger(maxBodyBytes) && maxBodyBytes > 0) return maxBodyBytes
  if (maxBodyBytes && typeof maxBodyBytes === 'object') {
    const v = maxBodyBytes[source]
    if (Number.isSafeInteger(v) && v > 0) return v
  }
  return DEFAULT_MAX_BODY_BYTES
}

function positive(v, fallback) {
  return Number.isFinite(v) && v > 0 ? v : fallback
}

/**
 * Create a handler. All dependencies are injectable; defaults are in-memory.
 *
 * @param {object} [config]
 * @param {Record<string,string>} [config.secrets]  per-source verification secrets
 * @param {string} [config.receiptSecret]           receipt signing secret
 * @param {object} [config.env]                      optional env object for NX_WEBHOOK_SECRET (never read implicitly)
 * @param {{now(): number}} [config.clock]
 * @param {string} [config.seed]
 */
export function createWebhookHandler(config = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  const clock = cfg.clock ?? systemClock()
  const seed = typeof cfg.seed === 'string' ? cfg.seed : ''
  const secrets = createSecretTable({ secrets: cfg.secrets, receiptSecret: cfg.receiptSecret, env: cfg.env })
  const nonceStore = cfg.nonceStore ?? createNonceStore({ capacity: cfg.nonceCapacity })
  const rateLimiter = cfg.rateLimiter ?? createRateLimiter({ limits: cfg.rateLimits })
  const audit = cfg.audit ?? createWebhookAudit({ sink: cfg.auditSink, clock })
  const receipts = createReceiptFactory({ secret: secrets.receipt(), seed })
  const windowMs = positive(cfg.windowMs, DEFAULT_WINDOW_MS)
  const futureSkewMs = positive(cfg.futureSkewMs, DEFAULT_FUTURE_SKEW_MS)
  const githubNonceTtlMs = positive(cfg.githubNonceTtlMs, DEFAULT_GITHUB_NONCE_TTL_MS)
  const requireTimestamp = { ...DEFAULT_REQUIRE_TIMESTAMP, ...(cfg.requireTimestamp ?? {}) }
  // A source may tighten but never loosen the timestamp requirement for sources that always send one.
  requireTimestamp.openai = true
  requireTimestamp.nx = true
  const allowedMediaTypes = cfg.allowedMediaTypes ?? ALLOWED_MEDIA_TYPES
  const counters = {}

  function finish(reason, ctx) {
    const status = statusFor(reason)
    counters[reason] = (counters[reason] ?? 0) + 1
    const out = envelope({
      status,
      action: ctx.action ?? (status === 'ok' ? 'read' : 'deny'),
      output: ctx.output ?? null,
      receipt: ctx.receipt ?? null,
      reason,
      seed,
      requestId: ctx.requestId ?? '',
    })
    try {
      audit.record({
        status,
        reason,
        source: ctx.source ?? null,
        type: ctx.receipt?.type ?? null,
        requestId: ctx.requestId ?? '',
        receiptId: ctx.receipt?.id ?? null,
        bodySha256: ctx.bodySha256 ?? null,
        signatureSha256: ctx.signatureSha256 ?? null,
        nonceSha256: ctx.nonceSha256 ?? null,
        bytes: ctx.bytes ?? null,
        detail: ctx.detail ?? null,
        seed,
      })
    } catch {
      // An audit sink failure must not turn into an accepted delivery or a throw.
      counters.audit_error = (counters.audit_error ?? 0) + 1
    }
    return out
  }

  function run(raw, headers, options) {
    const ctx = {}
    const nowMs = readClock(clock)
    if (nowMs === null) return finish('internal_error', { ...ctx, detail: 'clock' })

    const h = normalizeHeaders(headers)
    if (!h.ok) return finish(h.code, { ...ctx, detail: h.detail })
    const dup = securityDuplicates(h.duplicates)
    if (dup.length) return finish('header_duplicate', { ...ctx, detail: dup.join(',') })

    const expected = options && typeof options.expectedSource === 'string' ? options.expectedSource : null
    if (expected !== null && !VERIFIERS[expected]) return finish('malformed_input', { ...ctx, detail: 'expectedSource' })
    const src = detectSource(h.map, expected)
    if (!src.ok) {
      rateLimiter.take('unknown', nowMs)
      return finish(src.code, { ...ctx, detail: src.detail })
    }
    const source = src.source
    ctx.source = source
    const picked = pickHeaders(h.map, source)
    ctx.signatureSha256 = hexDigest(picked.signature ?? picked.legacySignature ?? null)

    const rl = rateLimiter.take(source, nowMs)
    if (!rl.ok) return finish('rate_limited', { ...ctx, output: { retryAfterMs: rl.retryAfterMs }, detail: source })

    const ct = checkContentType(source, h.map.get('content-type') ?? null, allowedMediaTypes)
    if (!ct.ok) return finish(ct.code, { ...ctx, detail: ct.detail })

    const body = readRawBody(raw, { maxBytes: bodyCapFor(cfg.maxBodyBytes, source) })
    if (!body.ok) return finish(body.code, { ...ctx, detail: body.detail })
    ctx.bytes = body.length
    ctx.bodySha256 = hexDigest(body.bytes)
    const cl = checkContentLength(h.map.get('content-length') ?? null, body.length)
    if (!cl.ok) return finish(cl.code, { ...ctx, detail: cl.detail })

    const secret = secrets.get(source)
    if (!secret) return finish('missing_token', { ...ctx, detail: `${source} secret` })
    if (!secrets.receipt()) return finish('missing_token', { ...ctx, detail: 'receipt secret' })

    const v = VERIFIERS[source]({ bytes: body.bytes, headers: picked, secret, nowMs })
    if (!v.ok) return finish(v.code, { ...ctx, detail: v.detail })
    ctx.requestId = v.requestId
    ctx.nonceSha256 = hexDigest(v.nonce)

    let jsonText = body.text
    if (ct.form) {
      const f = extractFormField(body.text, 'payload')
      if (!f.ok) return finish(f.code, { ...ctx, detail: f.detail })
      jsonText = f.value
    }
    const parsed = parseStrictJson(jsonText)
    if (!parsed.ok) return finish(parsed.code, { ...ctx, detail: `${parsed.detail}@${parsed.offset}` })
    const payload = parsed.value

    let tsMs = v.timestampMs
    if (tsMs === null && source === 'netlify' && payload && typeof payload === 'object') {
      tsMs = parseIsoInstant(payload.updated_at)
    }
    if (tsMs === null) {
      if (requireTimestamp[source]) return finish('timestamp_missing', { ...ctx, detail: source })
    } else {
      const w = checkWindow(tsMs, nowMs, { windowMs, futureSkewMs })
      if (!w.ok) return finish(w.code, { ...ctx, detail: w.detail })
    }

    const ttlMs = source === 'github' && tsMs === null ? githubNonceTtlMs : windowMs + futureSkewMs
    const n = nonceStore.checkAndRecord(source, v.nonce, { nowMs, ttlMs })
    if (n.result === 'replay') return finish('replay', { ...ctx, detail: source })
    if (n.result === 'full') return finish('nonce_store_full', { ...ctx, detail: source })
    if (n.result !== 'fresh') return finish('nonce_missing', { ...ctx, detail: source })

    const norm = normalizeEvent(source, v.event, payload)
    if (!norm.ok) return finish(norm.code, { ...ctx, detail: norm.detail })

    const denied = norm.deny ?? null
    const type = denied ? 'nx.deny' : norm.type
    const action = denied ? 'deny' : norm.action
    const status = denied ? 'reject' : 'ok'
    const built = receipts.build({
      ts: isoAt(nowMs),
      source,
      type,
      action,
      status,
      refs: norm.refs,
      requestId: v.requestId,
      fields: norm.fields,
      event: v.event ?? (source === 'openai' ? norm.fields.eventType : null),
      nonce: v.nonce,
      extra: denied ? { deniedFrom: norm.type, sideEffect: denied.sideEffect, via: denied.field } : {},
    })
    if (!built.ok) return finish(built.code, { ...ctx, detail: built.detail })
    const output = {
      source,
      type,
      event: built.receipt.payloadRedacted.event,
      receiptId: built.receipt.id,
      fields: built.receipt.payloadRedacted.fields,
    }
    if (denied) {
      return finish('denied_side_effect', { ...ctx, action: 'deny', receipt: built.receipt, output: { ...output, sideEffect: denied.sideEffect, operational: false } })
    }
    return finish('ok', { ...ctx, action, receipt: built.receipt, output })
  }

  /** Public API. Never throws; always returns a frozen envelope. */
  function handle(raw, headers, options = {}) {
    try {
      return run(raw, headers, options)
    } catch {
      return finish('internal_error', { detail: 'exception' })
    }
  }

  return Object.freeze({
    handle,
    stats: () => ({
      reasons: { ...counters },
      nonce: nonceStore.stats(),
      rate: rateLimiter.stats(),
      secrets: secrets.describe(),
      auditLength: audit.length(),
    }),
    verifyAuditChain: () => audit.verifyChain(),
    auditEntries: () => audit.list(),
    operational: false,
  })
}

/**
 * Audit event taxonomy and strict validators.
 *
 * Every append goes through `validateAuditInput`, which checks the common envelope
 * (kind, actor, requestId, repo, siteId, payload) and then the kind-specific payload
 * contract. Validation collects ALL failing reasons (stable order) so a caller sees
 * the full picture in one round-trip. Validators never throw.
 */
import { DENIED_SIDE_EFFECTS, NX_RECEIPT_TYPES, NX_SOURCES } from '../_common/integration-api.mjs'
import { isHexDigest } from '../_common/receipt-digest.mjs'
import { VALIDATION_REASONS as V } from './reason-codes.mjs'

export const AUDIT_KINDS = Object.freeze(['client_call', 'webhook', 'deny', 'mock', 'error'])
export const CLIENT_SOURCES = Object.freeze(['github', 'netlify', 'openai'])
export const HTTP_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
export const INPUT_FIELDS = Object.freeze(['kind', 'actor', 'requestId', 'repo', 'siteId', 'receiptDigest', 'payload'])

export const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/
export const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
export const SITE_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})$/
export const OPERATION_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/
export const SIDE_EFFECT_RE = /^[a-z][a-z0-9_.:-]{0,63}$/
export const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/
export const MAX_ERROR_MESSAGE = 1024
export const MAX_SEED_LENGTH = 256

/**
 * Kind specifications: required and optional payload fields. Exposed so the README
 * and callers can introspect the contract instead of re-deriving it.
 */
export const KIND_SPECS = Object.freeze({
  client_call: Object.freeze({
    required: Object.freeze(['source', 'operation']),
    optional: Object.freeze(['method', 'httpStatus', 'durationMs', 'status', 'reason', 'path']),
    description: 'An outbound GitHub / Netlify / OpenAI client call (read, preview_meta, complete).',
  }),
  webhook: Object.freeze({
    required: Object.freeze(['source', 'type', 'receiptId']),
    optional: Object.freeze(['status', 'action', 'nonce']),
    description: 'A webhook receipt accepted or rejected by verifyWebhook.',
  }),
  deny: Object.freeze({
    required: Object.freeze(['sideEffect', 'reason']),
    optional: Object.freeze(['source', 'method']),
    description: 'A side-effect request that was denied (deploy, merge, push, enable, ...).',
  }),
  mock: Object.freeze({
    required: Object.freeze(['source', 'seed']),
    optional: Object.freeze(['model', 'operation', 'tokens']),
    description: 'A deterministic mock response served instead of a live call.',
  }),
  error: Object.freeze({
    required: Object.freeze(['code']),
    optional: Object.freeze(['message', 'source', 'operation']),
    description: 'A failure (transport, timeout, http_4xx/5xx, malformed response).',
  }),
})

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function nonEmptyString(v, max = 4096) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max
}

/** Iterative, cycle-safe depth measurement. Returns Infinity on a cycle. */
export function measureDepth(value, limit = 64) {
  if (value === null || typeof value !== 'object') return 0
  // Each frame is { node, depth, exit }. An exit frame removes `node` from the
  // current DFS path once all of its children have been processed.
  const stack = [{ node: value, depth: 1, exit: false }]
  const onPath = new Set()
  let max = 0
  while (stack.length) {
    const frame = stack.pop()
    if (frame.exit) {
      onPath.delete(frame.node)
      continue
    }
    if (onPath.has(frame.node)) return Infinity
    if (frame.depth > max) max = frame.depth
    if (max > limit) return max
    onPath.add(frame.node)
    stack.push({ node: frame.node, depth: frame.depth, exit: true })
    const children = Array.isArray(frame.node) ? frame.node : Object.values(frame.node)
    for (const child of children) {
      if (child !== null && typeof child === 'object') stack.push({ node: child, depth: frame.depth + 1, exit: false })
    }
  }
  return max
}

function validateClientCall(p, reasons) {
  if (!CLIENT_SOURCES.includes(p.source)) reasons.push(V.sourceInvalid)
  if (typeof p.operation !== 'string' || !OPERATION_RE.test(p.operation)) reasons.push(V.operationMissing)
  if (p.method !== undefined && !HTTP_METHODS.includes(p.method)) reasons.push(V.methodInvalid)
  if (p.httpStatus !== undefined && !(Number.isInteger(p.httpStatus) && p.httpStatus >= 100 && p.httpStatus <= 599)) {
    reasons.push(V.httpStatusInvalid)
  }
  if (p.durationMs !== undefined && !(typeof p.durationMs === 'number' && Number.isFinite(p.durationMs) && p.durationMs >= 0)) {
    reasons.push(V.durationInvalid)
  }
}

function validateWebhook(p, reasons, input) {
  if (!NX_SOURCES.includes(p.source)) reasons.push(V.sourceInvalid)
  if (!NX_RECEIPT_TYPES.includes(p.type)) reasons.push(V.receiptTypeInvalid)
  if (!nonEmptyString(p.receiptId, 128)) reasons.push(V.receiptIdMissing)
  if (input.receiptDigest !== undefined && !isHexDigest(input.receiptDigest)) reasons.push(V.receiptDigestInvalid)
}

function validateDeny(p, reasons) {
  if (typeof p.sideEffect !== 'string' || !SIDE_EFFECT_RE.test(p.sideEffect)) reasons.push(V.sideEffectMissing)
  if (typeof p.reason !== 'string' || !CODE_RE.test(p.reason)) reasons.push(V.denyReasonMissing)
  if (p.source !== undefined && !NX_SOURCES.includes(p.source)) reasons.push(V.sourceInvalid)
}

function validateMock(p, reasons) {
  if (!NX_SOURCES.includes(p.source)) reasons.push(V.sourceInvalid)
  if (typeof p.seed !== 'string' || p.seed.length > MAX_SEED_LENGTH) reasons.push(V.seedInvalid)
}

function validateError(p, reasons) {
  if (typeof p.code !== 'string' || !CODE_RE.test(p.code)) reasons.push(V.errorCodeMissing)
  if (p.message !== undefined && (typeof p.message !== 'string' || p.message.length > MAX_ERROR_MESSAGE)) {
    reasons.push(V.errorMessageTooLong)
  }
  if (p.source !== undefined && !NX_SOURCES.includes(p.source)) reasons.push(V.sourceInvalid)
}

const KIND_VALIDATORS = Object.freeze({
  client_call: validateClientCall,
  webhook: validateWebhook,
  deny: validateDeny,
  mock: validateMock,
  error: validateError,
})

/**
 * Validate an append input. Returns a frozen
 * `{ ok, reasons, normalized }` where `normalized` is only set when ok.
 * `options.defaultActor` fills a missing actor; `options.maxPayloadDepth` bounds nesting.
 */
export function validateAuditInput(input, options = {}) {
  const reasons = []
  const defaultActor = typeof options.defaultActor === 'string' ? options.defaultActor : 'nx'
  const maxDepth = Number.isInteger(options.maxPayloadDepth) ? options.maxPayloadDepth : 32
  if (!isPlainObject(input)) {
    return Object.freeze({ ok: false, reasons: Object.freeze([V.inputNotObject]), normalized: null })
  }
  for (const k of Object.keys(input)) {
    if (!INPUT_FIELDS.includes(k)) {
      reasons.push(V.unknownField)
      break
    }
  }
  const kindOk = AUDIT_KINDS.includes(input.kind)
  if (!kindOk) reasons.push(V.kindInvalid)
  const actor = input.actor === undefined ? defaultActor : input.actor
  if (typeof actor !== 'string' || !ACTOR_RE.test(actor)) reasons.push(V.actorInvalid)
  const requestId = input.requestId === undefined || input.requestId === '' ? '' : input.requestId
  if (requestId !== '' && (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId))) reasons.push(V.requestIdInvalid)
  if (input.repo !== undefined && input.repo !== null && (typeof input.repo !== 'string' || !REPO_RE.test(input.repo))) {
    reasons.push(V.repoInvalid)
  }
  if (input.siteId !== undefined && input.siteId !== null && (typeof input.siteId !== 'string' || !SITE_ID_RE.test(input.siteId))) {
    reasons.push(V.siteIdInvalid)
  }
  const payload = input.payload === undefined ? {} : input.payload
  const payloadIsObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
  if (!payloadIsObject) {
    reasons.push(V.payloadNotObject)
  } else {
    const depth = measureDepth(payload, maxDepth)
    if (depth > maxDepth) reasons.push(V.payloadTooDeep)
    else if (kindOk) KIND_VALIDATORS[input.kind](payload, reasons, input)
  }
  if (input.receiptDigest !== undefined && input.kind !== 'webhook' && !isHexDigest(input.receiptDigest)) {
    reasons.push(V.receiptDigestInvalid)
  }
  if (reasons.length) {
    return Object.freeze({ ok: false, reasons: Object.freeze([...new Set(reasons)]), normalized: null })
  }
  return Object.freeze({
    ok: true,
    reasons: Object.freeze([]),
    normalized: Object.freeze({
      kind: input.kind,
      actor,
      requestId,
      repo: input.repo ?? null,
      siteId: input.siteId ?? null,
      receiptDigest: input.receiptDigest ?? null,
      payload,
    }),
  })
}

/** True when `kind` is one of the five audit kinds. */
export function isAuditKind(kind) {
  return AUDIT_KINDS.includes(kind)
}

/** True when `name` is a side effect the frozen contract denies this wave. */
export function isDeniedSideEffect(name) {
  return DENIED_SIDE_EFFECTS.includes(name)
}

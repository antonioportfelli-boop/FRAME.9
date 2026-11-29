/**
 * Public API of the nx-bridge schema lane (nx-integration/v1).
 *
 * Every exported function that takes caller input returns a frozen result
 * envelope from _common/integration-api.mjs and never throws. `operational`
 * is always false. Side-effecting operations exist only to deny.
 */
import { NX_API_VERSION, failClosed, ok, redactValue, rejected } from '../_common/integration-api.mjs'
import { HOSTILE_CODES } from './error-codes.mjs'
import { countByCode } from './format-errors.mjs'
import { migrateReport as planMigration } from './migrate-report.mjs'
import { PINNED_API_VERSION, SCHEMA_NAMES, pinnedRegistry, toSchemaUri } from './registry.mjs'
import { safeParseJson } from './safe-json.mjs'
import { verifyApiVersion, verifyAuditChain, verifyEnvelopeDigest, verifyReceiptSignature } from './semantic.mjs'

export { ERROR_CODES, ERROR_CODE_LIST, HOSTILE_CODES, describeError, isErrorCode } from './error-codes.mjs'
export { REASON_CODES, REASON_CODE_LIST, describeReason, isReasonCode, reasonAllowsStatus, renderReasonTable } from './reason-codes.mjs'
export { FORMATS, FORMAT_NAMES, checkFormat } from './formats.mjs'
export { createValidator, validateOnce, DRAFT_2020_12 } from './validator.mjs'
export { checkSchema, SUPPORTED_KEYWORDS, UNSUPPORTED_KEYWORDS } from './meta.mjs'
export { createRegistry, pinnedRegistry, SCHEMA_NAMES, SCHEMA_FILES, SCHEMA_BASE, PINNED_API_VERSION, toSchemaUri } from './registry.mjs'
export { safeParseJson } from './safe-json.mjs'
export { inspectInstance, DEFAULT_LIMITS } from './hostile.mjs'
export { formatErrors, countByCode, groupByPath, primaryErrors, toLogRecord } from './format-errors.mjs'
export { verifyEnvelopeDigest, verifyAuditChain, verifyReceiptSignature, verifyApiVersion, envelopeDigest } from './semantic.mjs'

/** True when the registry pin and the shared kernel agree (asserted by tests). */
export const PIN_AGREES = PINNED_API_VERSION === NX_API_VERSION

const SIDE_EFFECTS = Object.freeze([
  'registerRemoteSchema',
  'fetchSchema',
  'publishRegistry',
  'writeFixtures',
  'enableLiveValidation',
  'setOperational',
])

function extra(opts) {
  return {
    seed: typeof opts?.seed === 'string' ? opts.seed : '',
    requestId: typeof opts?.requestId === 'string' ? opts.requestId : '',
  }
}

function slim(errors) {
  return errors.map((e) => ({ code: e.code, instancePath: e.instancePath }))
}

/** Shape the validator result as envelope output. Errors are redacted before they leave. */
function outputFor(name, result) {
  return redactValue({
    schema: name,
    apiVersion: PINNED_API_VERSION,
    valid: result.valid,
    errorCount: result.errors.length,
    counts: countByCode(result.errors),
    errors: result.errors.map((e) => ({ code: e.code, instancePath: e.instancePath, schemaPath: e.schemaPath, keyword: e.keyword })),
  })
}

function isHostile(errors) {
  return errors.length > 0 && errors.every((e) => HOSTILE_CODES.includes(e.code))
}

/**
 * Validate an in-memory artefact against a pinned schema name (`envelope`,
 * `receipt#signedReceipt`, `audit-entry#chain`, ...).
 *   valid    -> status ok,          reason ok,               output.valid=true
 *   invalid  -> status reject,      reason malformed_input,  output.errors
 *   hostile  -> status fail_closed, reason hostile_input,    output null
 *   unknown  -> status reject,      reason schema_unknown
 */
export function validateArtefact(name, value, opts = {}) {
  const ex = extra(opts)
  try {
    if (!toSchemaUri(name)) {
      return rejected('schema_unknown', { ...ex, action: 'read', output: { schema: String(name).slice(0, 64), known: SCHEMA_NAMES } })
    }
    const registry = opts.registry ?? pinnedRegistry()
    const result = registry.validate(name, value, { maxErrors: opts.maxErrors })
    if (result.valid) return ok('read', outputFor(name, result), ex)
    if (isHostile(result.errors)) return failClosed('hostile_input', { ...ex, action: 'read' })
    return rejected('malformed_input', { ...ex, action: 'read', output: outputFor(name, result) })
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Parse untrusted JSON text strictly, then validate. */
export function validateRawJson(name, text, opts = {}) {
  const ex = extra(opts)
  try {
    const parsed = safeParseJson(text, opts.jsonLimits)
    if (!parsed.ok) {
      if (isHostile(parsed.errors)) return failClosed('hostile_input', { ...ex, action: 'read' })
      return rejected('malformed_input', { ...ex, action: 'read', output: { schema: String(name), valid: false, errors: slim(parsed.errors) } })
    }
    return validateArtefact(name, parsed.value, opts)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/**
 * Full envelope check: schema, pinned version and digest. `envelopeRequestId`
 * must be the one the producer used (it is hashed into the digest but not stored).
 */
export function checkEnvelope(envelopeValue, opts = {}) {
  const ex = extra(opts)
  try {
    const shape = validateArtefact('envelope', envelopeValue, opts)
    if (shape.status !== 'ok') return shape
    const version = verifyApiVersion(envelopeValue)
    if (!version.ok) return rejected('version_unpinned', { ...ex, action: 'read', output: { errors: slim(version.errors) } })
    const digest = verifyEnvelopeDigest(envelopeValue, { requestId: opts.envelopeRequestId ?? '' })
    if (!digest.ok) return rejected('malformed_input', { ...ex, action: 'read', output: { errors: slim(digest.errors) } })
    return ok('read', { schema: 'envelope', valid: true, digestVerified: true }, ex)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Schema + hash-chain check for an audit log export. */
export function checkAuditChain(entries, opts = {}) {
  const ex = extra(opts)
  try {
    const shape = validateArtefact('audit-entry#chain', entries, opts)
    if (shape.status !== 'ok') return shape
    const chain = verifyAuditChain(entries)
    if (!chain.ok) return rejected('malformed_input', { ...ex, action: 'read', output: { errors: slim(chain.errors) } })
    return ok('read', { schema: 'audit-entry#chain', valid: true, length: entries.length, chainVerified: true }, ex)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Schema + HMAC check for a signed receipt. The secret is injected and never echoed. */
export function checkSignedReceipt(receipt, { secret, ...opts } = {}) {
  const ex = extra(opts)
  try {
    if (typeof secret !== 'string' || secret === '') return failClosed('missing_token', { ...ex, action: 'read' })
    const shape = validateArtefact('receipt#signedReceipt', receipt, opts)
    if (shape.status !== 'ok') return shape
    const sig = verifyReceiptSignature(receipt, secret)
    if (!sig.ok) return failClosed('signature_invalid', { ...ex, action: 'read' })
    return ok('read', { schema: 'receipt#signedReceipt', valid: true, signatureVerified: true }, ex)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Report-only migration plan wrapped in an envelope. Never mutates `doc`. */
export function migrateReport(doc, opts = {}) {
  const ex = extra(opts)
  try {
    const report = planMigration(doc, { schema: opts.schema ?? 'envelope', registry: opts.registry ?? pinnedRegistry() })
    if (report.reason === 'hostile_input') return failClosed('hostile_input', { ...ex, action: 'read' })
    if (report.reason === 'schema_unknown') return rejected('schema_unknown', { ...ex, action: 'read' })
    if (report.reason === 'malformed_input') return failClosed('malformed_input', { ...ex, action: 'read' })
    if (report.reason === 'version_unpinned') return rejected('version_unpinned', { ...ex, action: 'read', output: redactValue(report) })
    return ok('read', redactValue(report), ex)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Pinned registry summary; read-only. */
export function describeRegistry(opts = {}) {
  const ex = extra(opts)
  try {
    const r = pinnedRegistry()
    return ok('read', { apiVersion: r.apiVersion, healthy: r.healthy, schemas: [...SCHEMA_NAMES], ids: [...r.ids()], anchorCount: r.anchors().length }, ex)
  } catch {
    return failClosed('malformed_input', { ...ex, action: 'read' })
  }
}

/** Side-effecting operations: always denied this wave, whatever the arguments. */
export const denied = Object.freeze(
  Object.fromEntries(SIDE_EFFECTS.map((name) => [name, (args = {}) => failClosed('denied_side_effect', { ...extra(args), action: 'deny' })])),
)

export const SIDE_EFFECT_NAMES = SIDE_EFFECTS
export const operational = false

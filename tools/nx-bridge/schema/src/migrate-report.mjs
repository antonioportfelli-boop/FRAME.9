/**
 * Report-only migration planner. Given a document and a target schema it lists
 * the steps that would bring the document to nx-integration/v1. It NEVER
 * applies them: the input is not mutated (verified by digest before and
 * after), and no transformed document is returned.
 *
 * Known legacy shape: the BUILD-25K KRATT engine result (`kratt-engine/v1`),
 * which carries `provenanceDigest`, `computeUnitsUsed`, `evidence`,
 * `uncertainty`, `citations` and `independentCriticism` at the top level.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { inspectInstance } from './hostile.mjs'
import { PINNED_API_VERSION, pinnedRegistry, toSchemaUri } from './registry.mjs'

export const KNOWN_LEGACY_VERSIONS = Object.freeze(['kratt-engine/v1'])

const KRATT_PAYLOAD_KEYS = Object.freeze(['evidence', 'uncertainty', 'citations', 'independentCriticism', 'computeUnitsUsed'])

/** Validator error code -> proposed step operation. */
export const STEP_FOR_CODE = Object.freeze({
  required_missing: 'add',
  additional_property: 'remove',
  const_mismatch: 'set',
  enum_mismatch: 'review',
  type_mismatch: 'review',
  format_invalid: 'review',
  pattern_mismatch: 'review',
  string_too_long: 'review',
  string_too_short: 'review',
  number_too_small: 'review',
  number_too_large: 'review',
  false_schema: 'remove',
})

function step(op, path, note, extra = {}) {
  return Object.freeze({ op, path, note, manual: op === 'add' || op === 'review' || extra.manual === true, ...extra })
}

export function declaredVersion(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  if (doc.repro && typeof doc.repro === 'object' && typeof doc.repro.apiVersion === 'string') return doc.repro.apiVersion
  if (typeof doc.apiVersion === 'string') return doc.apiVersion
  return null
}

function krattEnvelopeSteps(doc) {
  const steps = []
  if (Object.prototype.hasOwnProperty.call(doc, 'provenanceDigest')) {
    steps.push(step('rename', '/provenanceDigest', 'becomes /digest; value must be recomputed over { requestId, action, seed, output, reason }', { to: '/digest', manual: true }))
  }
  for (const k of KRATT_PAYLOAD_KEYS) {
    if (Object.prototype.hasOwnProperty.call(doc, k)) {
      steps.push(step('move', `/${k}`, 'engine payload moves under /output', { to: `/output/${k}` }))
    }
  }
  steps.push(step('set', '/repro/apiVersion', 'pin the integration contract version', { value: PINNED_API_VERSION }))
  if (!Object.prototype.hasOwnProperty.call(doc, 'action')) steps.push(step('add', '/action', 'choose read | preview_meta | complete | deny'))
  if (!Object.prototype.hasOwnProperty.call(doc, 'receipt')) steps.push(step('set', '/receipt', 'engine results carry no receipt', { value: null }))
  if (!Object.prototype.hasOwnProperty.call(doc, 'reason')) {
    const suggested = doc.status === 'ok' ? 'ok' : doc.status === 'reject' ? 'reject' : 'malformed_input'
    steps.push(step('add', '/reason', `suggested ${suggested} from status ${String(doc.status)}`, { suggested }))
  }
  if (!Object.prototype.hasOwnProperty.call(doc, 'output')) steps.push(step('set', '/output', 'collect moved payload keys here', { value: {} }))
  return steps
}

function emptyReport(schema, reason, errors = []) {
  return freezeReport({
    schema,
    applicable: false,
    reason,
    declaredVersion: null,
    pinned: false,
    validBefore: false,
    steps: [],
    blocking: 0,
    inputDigest: null,
    digestAfter: null,
    mutated: false,
    errors,
  })
}

/**
 * Plan a migration of `doc` to `schema` (a registry name such as `envelope`).
 * Returns a frozen report; never throws and never mutates `doc`.
 */
export function migrateReport(doc, { schema = 'envelope', registry = pinnedRegistry() } = {}) {
  try {
    const hostile = inspectInstance(doc)
    if (!hostile.ok) {
      return emptyReport(schema, 'hostile_input', hostile.errors.map((e) => ({ code: e.code, instancePath: e.instancePath })))
    }
    if (!toSchemaUri(schema)) return emptyReport(String(schema), 'schema_unknown')
    const inputDigest = sha256Hex(canonicalize(doc))
    const declared = declaredVersion(doc)
    const before = registry.validate(schema, doc)
    const steps = []
    const seen = new Set()
    const add = (s) => {
      const key = `${s.op}:${s.path}`
      if (seen.has(key)) return
      // A rename/move already covers a later remove of the same path.
      if (s.op === 'remove' && (seen.has(`rename:${s.path}`) || seen.has(`move:${s.path}`))) return
      seen.add(key)
      steps.push(s)
    }
    const isLegacyKratt = declared === 'kratt-engine/v1' && schema === 'envelope' && doc && typeof doc === 'object' && !Array.isArray(doc)
    if (isLegacyKratt) for (const s of krattEnvelopeSteps(doc)) add(s)
    if (!before.valid) {
      for (const e of before.errors) {
        const op = STEP_FOR_CODE[e.code]
        if (!op) continue
        if (op === 'set') add(step('set', e.instancePath, e.message, { value: e.params?.expected ?? null }))
        else if (op === 'add') {
          // A required key that a legacy step already supplies is not a separate step.
          if (seen.has(`set:${e.instancePath}`) || seen.has(`add:${e.instancePath}`)) continue
          if ([...seen].some((k) => k.startsWith('rename:') && e.instancePath === '/digest')) continue
          add(step('add', e.instancePath, e.message))
        } else add(step(op, e.instancePath, `${e.code}: ${e.message}`))
      }
    }
    const digestAfter = sha256Hex(canonicalize(doc))
    const blocking = steps.filter((s) => s.manual).length
    let reason = 'ok'
    if (declared !== null && declared !== PINNED_API_VERSION && !KNOWN_LEGACY_VERSIONS.includes(declared)) reason = 'version_unpinned'
    return freezeReport({
      schema,
      applicable: before.valid || steps.length > 0,
      reason,
      declaredVersion: declared,
      pinned: declared === PINNED_API_VERSION,
      validBefore: before.valid,
      steps,
      blocking,
      inputDigest,
      digestAfter,
      mutated: inputDigest !== digestAfter,
      errors: before.errors.map((e) => ({ code: e.code, instancePath: e.instancePath })),
    })
  } catch {
    return emptyReport(String(schema), 'malformed_input')
  }
}

function freezeReport(r) {
  return Object.freeze({
    apiVersion: PINNED_API_VERSION,
    reportOnly: true,
    ...r,
    steps: Object.freeze([...r.steps]),
    errors: Object.freeze(r.errors.map((e) => Object.freeze(e))),
  })
}

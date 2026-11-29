/**
 * KRATT_PRIME evidence engine (offline library, inactive this wave).
 * run(request, context?) conforms to kratt-engine/v1 (see BUILD-25K ENGINE-API.md). It judges
 * evidence; it cannot activate, deploy or enable anything. operational is always false.
 *
 * input.mode:
 *   'seal'   { mode, items, citations, scientific }  -> build + verify + matrix + attestation
 *   'verify' { mode, bundle }                        -> verify + matrix + attestation
 * context (optional, not part of the JSON request): { attestationKey } ephemeral test key only.
 */
import { ENGINE_API_VERSION, deepFreeze, failClosed, provenanceDigest } from './api.mjs'
import { createAttestation } from './attestation.mjs'
import { BudgetExceeded, createMeter } from './budget.mjs'
import { buildBundle, verifyBundle } from './bundle.mjs'
import { assessScientific } from './matrix.mjs'
import { hasOnlyKeys, isNonEmptyString, isPlainObject, toPlainData } from './safe.mjs'

export const ENGINE = 'evidence'
const REQUEST_KEYS = ['requestId', 'engine', 'input', 'budget', 'actorId', 'humanApproved']
const MODE_KEYS = { seal: ['mode', 'items', 'citations', 'scientific'], verify: ['mode', 'bundle'] }

function closed(reason, seed = '') {
  const base = failClosed(reason)
  return deepFreeze({ ...base, evidence: { ...base.evidence }, uncertainty: { ...base.uncertainty }, repro: { seed, apiVersion: ENGINE_API_VERSION } })
}

function validateRequest(req) {
  if (!isPlainObject(req)) return 'request_not_object'
  if (!hasOnlyKeys(req, REQUEST_KEYS)) return 'request_unknown_field'
  if (!isNonEmptyString(req.requestId, 128)) return 'request_id_invalid'
  if (req.engine !== ENGINE) return 'wrong_engine'
  const b = req.budget
  if (!isPlainObject(b) || !hasOnlyKeys(b, ['computeUnits', 'deadlineMs', 'seed'])) return 'budget_invalid'
  if (!(typeof b.computeUnits === 'number' && b.computeUnits > 0)) return 'budget_invalid'
  if (!(typeof b.deadlineMs === 'number' && b.deadlineMs > 0)) return 'budget_invalid'
  if (!isNonEmptyString(b.seed, 256)) return 'seed_invalid'
  if ('actorId' in req && !isNonEmptyString(req.actorId, 128)) return 'actor_invalid'
  if ('humanApproved' in req && typeof req.humanApproved !== 'boolean') return 'human_approved_invalid'
  const input = req.input
  if (!isPlainObject(input) || !Object.hasOwn(MODE_KEYS, input.mode)) return 'input_mode_invalid'
  if (!hasOnlyKeys(input, MODE_KEYS[input.mode])) return 'input_unknown_field'
  return null
}

function readContext(context) {
  if (context === undefined || context === null) return { ok: true, key: undefined }
  if (typeof context !== 'object' || Array.isArray(context)) return { ok: false }
  const keys = Reflect.ownKeys(context)
  if (!keys.every((k) => k === 'attestationKey')) return { ok: false }
  const desc = Object.getOwnPropertyDescriptor(context, 'attestationKey')
  if (desc && !('value' in desc)) return { ok: false }
  return { ok: true, key: desc ? desc.value : undefined }
}

function result({ req, status, output, statements, digests, artifacts, uncertainty, citations, criticism, used, reason }) {
  const seed = req.budget.seed
  const body = {
    operational: false,
    status,
    output,
    evidence: { kind: 'evidence_bundle_judgement', statements, digests, artifacts },
    uncertainty,
    citations,
    provenanceDigest: provenanceDigest({ requestId: req.requestId, engine: ENGINE, seed, input: req.input, output }),
    computeUnitsUsed: used,
    repro: { seed, apiVersion: ENGINE_API_VERSION },
    independentCriticism: criticism,
  }
  if (reason) body.reason = reason
  return deepFreeze(JSON.parse(JSON.stringify(body)))
}

function uncertaintyOf(bundle, notes) {
  const u = bundle.scientific.uncertainty
  if (isPlainObject(u) && ['interval', 'categorical', 'qualitative'].includes(u.kind)) {
    const out = { kind: u.kind, notes: [...(Array.isArray(u.notes) ? u.notes.filter((n) => typeof n === 'string') : []), ...notes] }
    if (u.kind === 'interval' && isPlainObject(u.bounds)) out.bounds = { lo: u.bounds.lo, hi: u.bounds.hi, unit: u.bounds.unit }
    return out
  }
  return { kind: 'qualitative', notes: ['source declared no usable uncertainty', ...notes] }
}

function criticismOf(bundle) {
  const list = bundle.scientific.independentCriticism
  if (!Array.isArray(list) || list.length === 0) return ['not_run']
  return list.filter((c) => isPlainObject(c) && typeof c.finding === 'string').map((c) => `${c.by}: ${c.finding}`)
}

function budgetReject(req, used) {
  return result({
    req,
    status: 'reject',
    output: null,
    statements: ['compute budget exhausted before a judgement; citations empty on reject'],
    digests: [],
    artifacts: [],
    uncertainty: { kind: 'none', notes: ['budget_exceeded'] },
    citations: [],
    criticism: ['not_run'],
    used,
    reason: 'budget_exceeded',
  })
}

function judge(req, key, meter) {
  const seed = req.budget.seed
  const verifyFailed = (errors) =>
    result({
      req,
      status: 'fail_closed',
      output: null,
      statements: ['bundle failed verification; nothing was accepted'],
      digests: [],
      artifacts: [],
      uncertainty: { kind: 'none', notes: errors },
      citations: [],
      criticism: ['not_run'],
      used: meter.used,
      reason: 'bundle_verification_failed',
    })
  const overBudget = () => budgetReject(req, meter.used)

  let bundle
  if (req.input.mode === 'seal') {
    const built = buildBundle({ items: req.input.items, citations: req.input.citations, scientific: req.input.scientific }, meter)
    if (!built.ok) return built.errors.includes('budget_exceeded') ? overBudget() : verifyFailed(built.errors)
    bundle = built.bundle
  } else {
    bundle = req.input.bundle
  }
  const verification = verifyBundle(bundle, meter)
  if (!verification.ok) return verification.errors.includes('budget_exceeded') ? overBudget() : verifyFailed(verification.errors)

  meter.tick(5)
  const matrix = assessScientific(bundle, { actorId: req.actorId })
  meter.tick(2)
  const attestation = createAttestation({ bundleDigest: verification.bundleDigest, rootDigest: verification.rootDigest, seed }, key)
  if (!attestation.ok) return closed(attestation.reason, seed)

  const status = matrix.complete ? 'ok' : 'reject'
  const output = {
    mode: req.input.mode,
    judgement: matrix.complete ? 'EVIDENCE_ACCEPTED' : 'EVIDENCE_INCOMPLETE',
    canActivate: false,
    bundleDigest: verification.bundleDigest,
    rootDigest: verification.rootDigest,
    receiptCount: bundle.receipts.length,
    matrix,
    attestation: attestation.record,
  }
  if (req.input.mode === 'seal') output.bundle = bundle
  return result({
    req,
    status,
    output,
    statements: [
      `verified ${bundle.items.length} item(s), ${bundle.citations.length} citation(s), ${bundle.receipts.length} receipt(s)`,
      `scientific matrix ${matrix.complete ? 'complete' : `incomplete: ${matrix.missing.join(', ')}`}`,
      `attestation ${attestation.record.status}`,
    ],
    digests: [verification.bundleDigest, verification.rootDigest],
    artifacts: [{ name: 'evidence-bundle', sha256: verification.bundleDigest }],
    uncertainty: uncertaintyOf(bundle, matrix.complete ? [] : matrix.missing),
    citations: bundle.citations.map((c) => {
      const out = { id: c.id, source: c.source, locator: c.locator }
      if (typeof c.quoted === 'string') out.quoted = c.quoted
      return out
    }),
    criticism: criticismOf(bundle),
    used: meter.used,
    reason: matrix.complete ? undefined : 'scientific_matrix_incomplete',
  })
}

export function run(request, context) {
  let seed = ''
  try {
    const clean = toPlainData(request)
    if (!clean.ok) return closed(`malformed_request:${clean.reason}`)
    const req = clean.value
    const invalid = validateRequest(req)
    if (invalid) return closed(invalid)
    seed = req.budget.seed
    const ctx = readContext(context)
    if (!ctx.ok) return closed('context_invalid', seed)
    const meter = createMeter(req.budget.computeUnits, req.budget.deadlineMs)
    try {
      return judge(req, ctx.key, meter)
    } catch (error) {
      if (error instanceof BudgetExceeded) return budgetReject(req, meter.used)
      throw error
    }
  } catch {
    return closed('engine_internal_error', seed)
  }
}

export default run

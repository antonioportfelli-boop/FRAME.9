/**
 * Orchestrator events.
 *
 * Inbound NxReceipts (INTEGRATION-API.md "Webhook / receipt schema") are
 * normalised into frozen OrchestratorEvents. Normalisation never throws; it
 * returns `{ ok: true, event }` or `{ ok: false, reason, detail }`.
 */
import { NX_RECEIPT_TYPES, NX_SOURCES, canonicalize, containsSecretShape, sha256Hex } from '../_common/integration-api.mjs'
import { isIsoTimestamp } from './clock.mjs'

export const PRIORITY_LANES = Object.freeze(['critical', 'high', 'normal', 'low'])

/** Default priority per receipt type. Production deploys and deny notices are urgent because they must be refused visibly. */
export const DEFAULT_PRIORITY = Object.freeze({
  'nx.deny': 'critical',
  'netlify.deploy': 'high',
  'github.pull_request': 'high',
  'github.workflow_run': 'high',
  'github.push': 'normal',
  'netlify.deploy_preview': 'normal',
  'openai.completion': 'low',
  'nx.heartbeat': 'low',
})

/** Side effects an inbound event may *ask* for. The policy table denies all of them. */
export const REQUESTABLE_SIDE_EFFECTS = Object.freeze([
  'deploy',
  'publish',
  'rollback',
  'merge',
  'push_main',
  'force_push',
  'create_release',
  'set_env',
  'delete_site',
  'enable_integration',
  'live_openai',
  'github_write',
])

const PR_NUMBER_MAX = 10_000_000

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function str(v, max = 512) {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null
}

function int(v) {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 && n < PR_NUMBER_MAX ? n : null
}

export function sourceOfType(type) {
  if (typeof type !== 'string') return null
  const dot = type.indexOf('.')
  return dot > 0 ? type.slice(0, dot) : null
}

function githubAttrs(type, p) {
  const attrs = {}
  if (type === 'github.pull_request') {
    const pr = isPlainObject(p.pull_request) ? p.pull_request : {}
    attrs.prAction = str(p.action, 64)
    attrs.prNumber = int(p.number ?? pr.number)
    attrs.title = str(pr.title, 300)
    attrs.headRef = str(pr.head?.ref, 255)
    attrs.baseRef = str(pr.base?.ref, 255)
    attrs.headSha = str(pr.head?.sha, 64)
    attrs.draft = pr.draft === true
    attrs.merged = pr.merged === true
  } else if (type === 'github.push') {
    attrs.after = str(p.after, 64)
    attrs.before = str(p.before, 64)
    attrs.forced = p.forced === true
    attrs.commitCount = Array.isArray(p.commits) ? p.commits.length : 0
  } else if (type === 'github.workflow_run') {
    const run = isPlainObject(p.workflow_run) ? p.workflow_run : {}
    attrs.runId = int(run.id)
    attrs.runName = str(run.name, 200)
    attrs.conclusion = str(run.conclusion, 32)
    attrs.runStatus = str(run.status, 32)
    attrs.headBranch = str(run.head_branch, 255)
    attrs.headSha = str(run.head_sha, 64)
  }
  return attrs
}

function netlifyAttrs(type, p) {
  return {
    context: str(p.context, 32) ?? (type === 'netlify.deploy' ? 'production' : 'deploy-preview'),
    state: str(p.state, 32),
    commitRef: str(p.commit_ref, 64),
    branch: str(p.branch, 255),
  }
}

function openaiAttrs(p) {
  return {
    model: str(p.model, 64),
    promptDigest: str(p.promptDigest, 64),
    completionSource: str(p.source, 32),
  }
}

/**
 * Validate a receipt-shaped object and turn it into an OrchestratorEvent.
 * @param {object} receipt NxReceipt (frozen or plain)
 * @param {{ priorityOverrides?: Record<string,string> }} [opts]
 */
export function normalizeReceipt(receipt, opts = {}) {
  try {
    if (!isPlainObject(receipt)) return { ok: false, reason: 'malformed_input', detail: 'receipt_not_object' }
    const { id, ts, source, type } = receipt
    if (!str(id, 128)) return { ok: false, reason: 'malformed_input', detail: 'id' }
    if (!isIsoTimestamp(ts)) return { ok: false, reason: 'malformed_input', detail: 'ts' }
    if (!NX_SOURCES.includes(source)) return { ok: false, reason: 'malformed_input', detail: 'source' }
    if (!NX_RECEIPT_TYPES.includes(type)) return { ok: false, reason: 'unknown_event_type', detail: String(type) }
    if (sourceOfType(type) !== source) return { ok: false, reason: 'malformed_input', detail: 'source_type_mismatch' }
    const payload = receipt.payloadRedacted ?? {}
    if (!isPlainObject(payload)) return { ok: false, reason: 'malformed_input', detail: 'payloadRedacted' }
    if (containsSecretShape(receipt)) return { ok: false, reason: 'secret_in_payload', detail: 'receipt' }

    let attrs = {}
    if (source === 'github') attrs = githubAttrs(type, payload)
    else if (source === 'netlify') attrs = netlifyAttrs(type, payload)
    else if (source === 'openai') attrs = openaiAttrs(payload)

    const requested = Array.isArray(payload.requestedSideEffects)
      ? payload.requestedSideEffects.filter((s) => typeof s === 'string')
      : typeof payload.requestedSideEffect === 'string'
        ? [payload.requestedSideEffect]
        : []
    const unknownRequested = requested.filter((s) => !REQUESTABLE_SIDE_EFFECTS.includes(s))
    if (unknownRequested.length) return { ok: false, reason: 'malformed_input', detail: 'requested_side_effect' }

    const overrides = isPlainObject(opts.priorityOverrides) ? opts.priorityOverrides : {}
    const lane = PRIORITY_LANES.includes(overrides[type]) ? overrides[type] : DEFAULT_PRIORITY[type]
    // Anything asking for a side effect is escalated so the denial is visible early.
    const priority = requested.length && lane !== 'critical' ? 'high' : lane

    const event = {
      id,
      ts,
      tsMs: Date.parse(ts),
      source,
      type,
      priority,
      repo: str(receipt.repo, 200),
      ref: str(receipt.ref, 255),
      siteId: str(receipt.siteId, 64),
      deployId: str(receipt.deployId, 64),
      previewUrl: str(receipt.previewUrl, 512),
      requestId: typeof receipt.requestId === 'string' ? receipt.requestId : '',
      seed: typeof receipt.seed === 'string' ? receipt.seed : '',
      humanApproved: payload.humanApproved === true,
      requestedSideEffects: Object.freeze(requested.slice().sort()),
      attrs: Object.freeze(attrs),
      payloadDigest: sha256Hex(canonicalize(payload)),
      receipt,
    }
    event.idempotencyKey = idempotencyKeyFor(event)
    return { ok: true, event: Object.freeze(event) }
  } catch {
    return { ok: false, reason: 'internal_error', detail: 'normalize_threw' }
  }
}

/**
 * Idempotency key: same logical event => same key, even if redelivered with a
 * different receipt id or nonce. Built from type, repo/site scope and the
 * payload digest. The receipt id is deliberately excluded.
 */
export function idempotencyKeyFor(event) {
  const scope = event.repo ?? event.siteId ?? event.source
  return `idem_${sha256Hex(canonicalize({ type: event.type, scope, ref: event.ref ?? null, deployId: event.deployId ?? null, payloadDigest: event.payloadDigest })).slice(0, 40)}`
}

export function priorityRank(priority) {
  const i = PRIORITY_LANES.indexOf(priority)
  return i < 0 ? PRIORITY_LANES.length : i
}

/** Short, redaction-safe description for traces and the status board. */
export function describeEvent(event) {
  if (!event || typeof event !== 'object') return 'invalid-event'
  const a = event.attrs ?? {}
  switch (event.type) {
    case 'github.pull_request':
      return `${event.repo ?? '?'}#${a.prNumber ?? '?'} ${a.prAction ?? '?'} ${a.headRef ?? '?'}->${a.baseRef ?? '?'}`
    case 'github.push':
      return `${event.repo ?? '?'} push ${event.ref ?? '?'} (${a.commitCount ?? 0} commits${a.forced ? ', forced' : ''})`
    case 'github.workflow_run':
      return `${event.repo ?? '?'} run ${a.runId ?? '?'} ${a.runStatus ?? '?'}/${a.conclusion ?? '-'}`
    case 'netlify.deploy_preview':
    case 'netlify.deploy':
      return `${event.siteId ?? '?'} ${a.context ?? '?'} ${event.deployId ?? '?'} ${a.state ?? '?'}`
    case 'openai.completion':
      return `completion ${a.model ?? '?'} ${a.completionSource ?? '?'}`
    case 'nx.deny':
      return `deny ${event.requestedSideEffects.join(',') || '-'}`
    case 'nx.heartbeat':
      return 'heartbeat'
    default:
      return String(event.type)
  }
}

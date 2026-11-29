/** Frozen BUILD-NX helpers. Copy into a lane tree. No network. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const NX_API_VERSION = 'nx-integration/v1'
export const NX_SOURCES = Object.freeze(['github', 'netlify', 'openai', 'nx'])
export const NX_STATUSES = Object.freeze(['ok', 'reject', 'fail_closed'])
export const NX_ACTIONS = Object.freeze(['read', 'preview_meta', 'complete', 'deny'])
export const NX_RECEIPT_TYPES = Object.freeze([
  'github.push',
  'github.pull_request',
  'github.workflow_run',
  'netlify.deploy_preview',
  'netlify.deploy',
  'openai.completion',
  'nx.heartbeat',
  'nx.deny',
])
export const ENV_NAMES = Object.freeze({
  github: Object.freeze(['GITHUB_TOKEN', 'GH_TOKEN']),
  netlify: Object.freeze(['NETLIFY_AUTH_TOKEN', 'NETLIFY_TOKEN']),
  openai: Object.freeze(['OPENAI_API_KEY']),
  webhook: Object.freeze(['NX_WEBHOOK_SECRET']),
})
export const SECRET_KEY_RE = /token|secret|authorization|password|api[_-]?key|cookie|set-cookie/i
export const SECRET_VALUE_RE = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|nfp_[A-Za-z0-9]{8,}|nf_[A-Za-z0-9]{8,}|Bearer\s+\S+)/g

export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

export function hmacSha256Hex(secret, s) {
  return createHmac('sha256', String(secret)).update(String(s), 'utf8').digest('hex')
}

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
  } catch {
    return false
  }
}

export function fingerprint(secret) {
  if (!secret) return null
  return sha256Hex(secret).slice(0, 12)
}

export function redactValue(value) {
  if (typeof value === 'string') return value.replace(SECRET_VALUE_RE, '[REDACTED]')
  if (Array.isArray(value)) return value.map(redactValue)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v)
    }
    return out
  }
  return value
}

export function containsSecretShape(value) {
  const c = canonicalize(value)
  SECRET_VALUE_RE.lastIndex = 0
  return SECRET_VALUE_RE.test(c)
}

export function resolveToken(env, names) {
  const source = env && typeof env === 'object' ? env : {}
  for (const name of names) {
    const raw = source[name]
    if (typeof raw === 'string' && raw.trim()) {
      const token = raw.trim()
      return Object.freeze({ present: true, name, fingerprint: fingerprint(token), token })
    }
  }
  return Object.freeze({ present: false, name: null, fingerprint: null, token: null })
}

export function publicTokenState(resolved) {
  return Object.freeze({
    present: Boolean(resolved?.present),
    name: resolved?.present ? resolved.name : null,
    fingerprint: resolved?.present ? resolved.fingerprint : null,
  })
}

export function makeId(prefix = 'nxr') {
  return `${prefix}_${randomBytes(16).toString('hex')}`
}

export function envelope({ status, action, output, receipt, reason, seed, requestId }) {
  const body = {
    operational: false,
    status,
    action,
    output: output ?? null,
    receipt: receipt ?? null,
    reason: reason ?? (status === 'ok' ? 'ok' : 'reject'),
    repro: { seed: seed ?? '', apiVersion: NX_API_VERSION },
  }
  body.digest = sha256Hex(canonicalize({ requestId: requestId ?? '', action, seed: body.repro.seed, output: body.output, reason: body.reason }))
  return Object.freeze(body)
}

export function failClosed(reason, extra = {}) {
  return envelope({
    status: 'fail_closed',
    action: extra.action ?? 'deny',
    output: null,
    receipt: extra.receipt ?? null,
    reason,
    seed: extra.seed ?? '',
    requestId: extra.requestId ?? '',
  })
}

export function ok(action, output, extra = {}) {
  return envelope({
    status: 'ok',
    action,
    output,
    receipt: extra.receipt ?? null,
    reason: extra.reason ?? 'ok',
    seed: extra.seed ?? '',
    requestId: extra.requestId ?? '',
  })
}

export function rejected(reason, extra = {}) {
  return envelope({
    status: 'reject',
    action: extra.action ?? 'deny',
    output: extra.output ?? null,
    receipt: extra.receipt ?? null,
    reason,
    seed: extra.seed ?? '',
    requestId: extra.requestId ?? '',
  })
}

export const DENIED_SIDE_EFFECTS = Object.freeze([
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

/**
 * Secret resolution for the webhook verifier.
 *
 * Secrets are supplied explicitly (`secrets: { github, netlify, openai, nx }`
 * plus `receiptSecret`) or, when the caller passes an `env` object, resolved
 * from `NX_WEBHOOK_SECRET` through the copied token resolver. This module
 * never reads `process.env` on its own; callers decide whether to pass it.
 *
 * Public views expose only `{ present, name, fingerprint }` where the
 * fingerprint is `sha256(secret).slice(0, 12)`.
 */
import { ENV_NAMES, fingerprint, publicTokenState, resolveToken } from '../_common/integration-api.mjs'

export const SOURCE_SECRET_KEYS = Object.freeze(['github', 'netlify', 'openai', 'nx'])
export const MIN_SECRET_LENGTH = 16

function usable(value) {
  return typeof value === 'string' && value.length >= MIN_SECRET_LENGTH
}

/**
 * Build a secret table. Returns `{ get(source), receipt(), describe() }` where
 * `get` returns the raw secret or null; `describe` is safe to log.
 */
export function createSecretTable({ secrets = {}, receiptSecret, env } = {}) {
  const table = {}
  const resolvedEnv = env && typeof env === 'object' ? resolveToken(env, ENV_NAMES.webhook) : null
  for (const src of SOURCE_SECRET_KEYS) {
    const explicit = secrets && typeof secrets === 'object' ? secrets[src] : undefined
    if (usable(explicit)) table[src] = { secret: explicit, origin: 'explicit' }
    else if (resolvedEnv?.present && usable(resolvedEnv.token)) table[src] = { secret: resolvedEnv.token, origin: resolvedEnv.name }
    else table[src] = { secret: null, origin: null }
  }
  const receipt = usable(receiptSecret)
    ? { secret: receiptSecret, origin: 'explicit' }
    : resolvedEnv?.present && usable(resolvedEnv.token)
      ? { secret: resolvedEnv.token, origin: resolvedEnv.name }
      : { secret: null, origin: null }

  function describe() {
    const out = {}
    for (const src of SOURCE_SECRET_KEYS) {
      out[src] = { present: Boolean(table[src].secret), origin: table[src].origin, fingerprint: fingerprint(table[src].secret) }
    }
    out.receipt = { present: Boolean(receipt.secret), origin: receipt.origin, fingerprint: fingerprint(receipt.secret) }
    out.env = resolvedEnv ? publicTokenState(resolvedEnv) : { present: false, name: null, fingerprint: null }
    return out
  }

  return Object.freeze({
    get: (source) => (Object.prototype.hasOwnProperty.call(table, source) ? table[source].secret : null),
    receipt: () => receipt.secret,
    describe,
  })
}

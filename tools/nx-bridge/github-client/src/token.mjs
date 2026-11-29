/**
 * Token resolver. This is the only module in the client that reads the
 * environment. It accepts the contract env names (`GITHUB_TOKEN`, `GH_TOKEN`)
 * and nothing else, and it never hands the raw token back to callers: the
 * only way to use the token is `authorizationHeader()`, which the request
 * pipeline calls when building headers for the injected transport.
 */

import { ENV_NAMES, fingerprint } from '../_common/integration-api.mjs'

export const GITHUB_TOKEN_ENV_NAMES = ENV_NAMES.github

// Characters that would allow header injection or indicate a pasted file.
// eslint-disable-next-line no-control-regex
const UNSAFE_TOKEN_RE = /[\s\u0000-\u001f\u007f]/

/**
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env] environment map; `undefined` reads `process.env`, `null` disables env access
 * @param {string[]} [options.names] subset/order of the allowed env names
 */
export function createTokenResolver({ env, names } = {}) {
  const order = normaliseNames(names)
  const source = env === undefined ? readProcessEnv() : env !== null && typeof env === 'object' ? env : {}
  let token = null
  let name = null
  let invalid = false
  let invalidName = null

  for (const candidate of order) {
    let raw
    try {
      raw = source[candidate]
    } catch {
      raw = undefined
    }
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (UNSAFE_TOKEN_RE.test(trimmed) || trimmed.length > 4096) {
      invalid = true
      invalidName = invalidName ?? candidate
      continue
    }
    token = trimmed
    name = candidate
    break
  }

  const state = Object.freeze({
    present: token !== null,
    name,
    fingerprint: token ? fingerprint(token) : null,
    invalid: token === null && invalid,
    invalidName: token === null ? invalidName : null,
    names: Object.freeze([...order]),
  })

  return Object.freeze({
    state,
    authorizationHeader() {
      return token ? `Bearer ${token}` : null
    },
    /**
     * Deep copy of `value` with every verbatim occurrence of the resolved token
     * replaced. Protects against a server (or fake) echoing the credential.
     */
    scrub(value) {
      return token ? scrubValue(value, token) : value
    },
    /** True if `value` contains the resolved token verbatim (leak detection). */
    leaks(value) {
      if (!token) return false
      try {
        return JSON.stringify(value)?.includes(token) ?? false
      } catch {
        return false
      }
    },
  })
}

function scrubValue(value, token, depth = 0) {
  if (depth > 64) return null
  if (typeof value === 'string') return value.includes(token) ? value.split(token).join('[REDACTED]') : value
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, token, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[scrubValue(k, token, depth + 1)] = scrubValue(v, token, depth + 1)
    return out
  }
  return value
}

function readProcessEnv() {
  try {
    return typeof process !== 'undefined' && process.env ? process.env : {}
  } catch {
    return {}
  }
}

function normaliseNames(names) {
  if (!Array.isArray(names) || names.length === 0) return [...GITHUB_TOKEN_ENV_NAMES]
  const allowed = new Set(GITHUB_TOKEN_ENV_NAMES)
  const out = []
  for (const n of names) {
    if (allowed.has(n) && !out.includes(n)) out.push(n)
  }
  return out.length ? out : [...GITHUB_TOKEN_ENV_NAMES]
}

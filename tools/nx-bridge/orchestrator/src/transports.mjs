/**
 * Deterministic scripted transports for the GitHub, Netlify and OpenAI
 * clients. They never touch the network: each call is matched against a
 * route table and every call is recorded (with credential headers stripped)
 * so tests can assert exactly what would have gone out.
 *
 * Route value forms:
 *   response                       -> returned on every call
 *   [r1, r2, ...]                  -> returned in order; the last one repeats
 *   (req, callIndex) => response   -> computed
 * A response of `{ throw: true }` makes the transport throw (transport_error).
 */
import { redactValue } from '../_common/integration-api.mjs'

const CREDENTIAL_HEADER_RE = /^(authorization|cookie|x-api-key)$/i

function stripCredentials(headers) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  for (const [k, v] of Object.entries(headers)) {
    if (CREDENTIAL_HEADER_RE.test(k)) out[k] = v ? '[present]' : '[absent]'
    else out[k] = v
  }
  return out
}

export function createScriptedTransport({ keyOf, routes = {}, fallback = { status: 404, body: { message: 'Not Found' } }, label = 'scripted' } = {}) {
  const key = typeof keyOf === 'function' ? keyOf : (req) => `${req?.method ?? 'GET'} ${req?.path ?? ''}`
  const table = new Map(Object.entries(routes ?? {}))
  const counters = new Map()
  const calls = []

  async function request(req) {
    const k = key(req)
    const n = counters.get(k) ?? 0
    counters.set(k, n + 1)
    const credential = Object.values(stripCredentials(req?.headers)).includes('[present]')
    calls.push(Object.freeze({ key: k, index: n, credential, request: redactValue({ ...req, headers: stripCredentials(req?.headers) }) }))
    let route = table.has(k) ? table.get(k) : fallback
    if (typeof route === 'function') route = route(req, n)
    else if (Array.isArray(route)) route = route[Math.min(n, route.length - 1)]
    if (route && route.throw) throw new Error(`${label}: scripted failure for ${k}`)
    return route ?? fallback
  }

  return Object.freeze({
    label,
    request,
    calls: () => calls.slice(),
    callCount: (k) => (k === undefined ? calls.length : counters.get(k) ?? 0),
    setRoute(k, v) {
      table.set(k, v)
      counters.delete(k)
    },
    /** True when any recorded call carried a credential header (should be false in tests). */
    sawCredential: () => calls.some((c) => c.credential),
  })
}

export function githubKey(req) {
  return `${req?.method ?? 'GET'} ${req?.path ?? ''}`
}

export function netlifyKey(req) {
  const p = req?.params ?? {}
  const parts = [req?.operation ?? '?']
  if (p.siteId) parts.push(p.siteId)
  if (p.deployId) parts.push(p.deployId)
  return parts.join(' ')
}

export function openaiKey(req) {
  return `${req?.model ?? '?'}`
}

export function createGithubTransport(routes = {}, opts = {}) {
  return createScriptedTransport({ keyOf: githubKey, routes, label: 'github', ...opts })
}

export function createNetlifyTransport(routes = {}, opts = {}) {
  return createScriptedTransport({ keyOf: netlifyKey, routes, label: 'netlify', ...opts })
}

export function createOpenaiTransport(routes = {}, opts = {}) {
  return createScriptedTransport({ keyOf: openaiKey, routes, label: 'openai', fallback: { status: 200, body: { choices: [] } }, ...opts })
}

/**
 * Wrap `globalThis.fetch` so any accidental network call is counted and
 * refused. Returns a restore function and a counter. Used by tests to prove
 * the orchestrator performs no network I/O.
 */
export function installNetworkTripwire(target = globalThis) {
  const original = target.fetch
  let attempts = 0
  target.fetch = async () => {
    attempts += 1
    throw new Error('network disabled by nx-orchestrator tripwire')
  }
  return Object.freeze({
    attempts: () => attempts,
    restore() {
      target.fetch = original
    },
  })
}

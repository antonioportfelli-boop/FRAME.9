/** Netlify deploy-preview metadata client. No deploys. Injected transport only. */
// Local copy (BUILD-NX L02): env defaults to {} so the client never reads process.env unless a caller injects it.
import { ENV_NAMES, failClosed, ok, rejected, publicTokenState, redactValue, resolveToken } from './integration-api.mjs'

export const NETLIFY_FIXTURES = Object.freeze([
  Object.freeze({
    name: 'kratt-fabric',
    siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942',
    primaryUrl: 'http://kratt-fabric.netlify.app',
    deployId: '6b09b607805084bf9ffa1a49',
    state: 'ready',
    sso: false,
  }),
  Object.freeze({
    name: 'architect-3xtrinity',
    siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5',
    primaryUrl: 'http://architect-3xtrinity.netlify.app',
    deployId: '6acaf6dbb69e967e39629c62',
    state: 'ready',
    sso: true,
  }),
  Object.freeze({
    name: 'apex-offer-desk',
    siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f',
    primaryUrl: 'http://apex-offer-desk.netlify.app',
    deployId: '6ab86a657189d8ae2f4df66f',
    state: 'ready',
    sso: false,
  }),
])

export const NETLIFY_DENIED = Object.freeze([
  'createDeploy',
  'upload',
  'publish',
  'lock',
  'unlock',
  'rollback',
  'deleteSite',
  'setEnvVar',
])

export function createNetlifyClient({ env = {}, transport = null, seed = '' } = {}) {
  const resolved = resolveToken(env, ENV_NAMES.netlify)

  async function read(operation, params, requestId) {
    if (!transport || typeof transport.request !== 'function') {
      return failClosed('transport_forbidden', { seed, requestId, action: 'preview_meta' })
    }
    const headers = { Accept: 'application/json' }
    if (resolved.present) headers.Authorization = `Bearer ${resolved.token}`
    let res
    try {
      res = await transport.request({ operation, params: params ?? {}, headers, timeoutMs: 10_000 })
    } catch {
      return failClosed('transport_error', { seed, requestId, action: 'preview_meta' })
    }
    const status = Number(res?.status ?? 200)
    if (status === 403) return failClosed('http_403', { seed, requestId, action: 'preview_meta' })
    if (status !== 200) return rejected(`http_${status}`, { seed, requestId, action: 'preview_meta' })
    return ok('preview_meta', redactValue(res.body ?? null), { seed, requestId })
  }

  const denied = Object.fromEntries(
    NETLIFY_DENIED.map((name) => [
      name,
      async (args = {}) => failClosed('denied_side_effect', { seed, requestId: args.requestId, action: 'deny' }),
    ]),
  )

  return Object.freeze({
    apiVersion: 'nx-integration/v1',
    token: publicTokenState(resolved),
    fixtures: NETLIFY_FIXTURES,
    getProjects: (params, args = {}) => read('get-projects', params, args.requestId),
    getProject: (siteId, args = {}) =>
      siteId ? read('get-project', { siteId }, args.requestId) : failClosed('malformed_input', { seed, requestId: args.requestId }),
    getDeploy: (deployId, args = {}) =>
      deployId ? read('get-deploy', { deployId }, args.requestId) : failClosed('malformed_input', { seed, requestId: args.requestId }),
    getDeployForSite: (siteId, deployId, args = {}) =>
      siteId && deployId
        ? read('get-deploy-for-site', { siteId, deployId }, args.requestId)
        : failClosed('malformed_input', { seed, requestId: args.requestId }),
    ...denied,
  })
}

export function fixtureByName(name) {
  return NETLIFY_FIXTURES.find((s) => s.name === name) ?? null
}

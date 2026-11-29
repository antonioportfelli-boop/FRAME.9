/** Injected mock transport. Never calls the network. Never logs secrets. */
import { publicHeaders } from '../headers.mjs'
import { redactAll } from '../redaction.mjs'
import { SITE_FIXTURES, REPO_FIXTURES } from './catalog.mjs'

export function createMockTransport({ seed = 'fixture', clock } = {}) {
  const calls = []

  async function request(args) {
    const publicReq = redactAll({
      method: args?.method ?? 'GET',
      path: args?.path ?? args?.operation ?? '',
      query: args?.query ?? {},
      headers: publicHeaders(args?.headers),
      operation: args?.operation ?? null,
      params: args?.params ?? {},
    })
    calls.push(Object.freeze({ at: clock?.now?.() ?? calls.length, ...publicReq }))
    if (args?.path === '/rate_limit') {
      return {
        status: 200,
        headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4999' },
        body: { resources: { core: { limit: 5000, remaining: 4999 } } },
      }
    }
    if (typeof args?.path === 'string' && args.path.startsWith('/repos/')) {
      const repo = REPO_FIXTURES.find((r) => args.path.includes(r.repo.split('/')[1]))
      return { status: 200, headers: { 'x-ratelimit-remaining': '4998' }, body: { full_name: repo?.repo ?? 'unknown', default_branch: repo?.base ?? 'main' } }
    }
    if (args?.operation === 'get-projects') {
      return { status: 200, headers: {}, body: SITE_FIXTURES.map((s) => ({ id: s.siteId, name: s.name, url: s.primaryUrl })) }
    }
    if (args?.operation === 'get-project') {
      const site = SITE_FIXTURES.find((s) => s.siteId === args?.params?.siteId)
      return site
        ? { status: 200, headers: {}, body: { id: site.siteId, name: site.name, url: site.primaryUrl } }
        : { status: 404, headers: {}, body: { message: 'not found' } }
    }
    if (args?.statusOverride) return { status: args.statusOverride, headers: {}, body: {} }
    return { status: 200, headers: {}, body: { seed, ok: true } }
  }

  return Object.freeze({
    request,
    calls: () => Object.freeze(calls.slice()),
  })
}

export function createForbiddenTransport() {
  return Object.freeze({
    request: async () => {
      throw new Error('transport must not be used in this test')
    },
  })
}

export function createStatusTransport(status, body = {}) {
  return Object.freeze({
    request: async () => ({ status, headers: {}, body }),
  })
}

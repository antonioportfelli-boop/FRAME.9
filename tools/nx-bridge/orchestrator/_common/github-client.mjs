/** GitHub read-mostly client kernel. Live HTTP only through an injected transport. */
// Local copy (BUILD-NX L02): env defaults to {} so the client never reads process.env unless a caller injects it.
import {
  ENV_NAMES,
  failClosed,
  ok,
  rejected,
  publicTokenState,
  redactValue,
  resolveToken,
  sha256Hex,
} from './integration-api.mjs'

export const GITHUB_READ_PATHS = Object.freeze({
  userRepos: '/user/repos',
  orgRepos: (org) => `/orgs/${org}/repos`,
  repo: (owner, repo) => `/repos/${owner}/${repo}`,
  branches: (owner, repo) => `/repos/${owner}/${repo}/branches`,
  branch: (owner, repo, branch) => `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`,
  commits: (owner, repo) => `/repos/${owner}/${repo}/commits`,
  commit: (owner, repo, ref) => `/repos/${owner}/${repo}/commits/${ref}`,
  pulls: (owner, repo) => `/repos/${owner}/${repo}/pulls`,
  pull: (owner, repo, n) => `/repos/${owner}/${repo}/pulls/${n}`,
  issues: (owner, repo) => `/repos/${owner}/${repo}/issues`,
  issue: (owner, repo, n) => `/repos/${owner}/${repo}/issues/${n}`,
  actionsRuns: (owner, repo) => `/repos/${owner}/${repo}/actions/runs`,
  rateLimit: '/rate_limit',
})

export const GITHUB_WRITE_METHODS = Object.freeze([
  'createFile',
  'mergePull',
  'createRelease',
  'addCollaborator',
  'changeDefaultBranch',
  'rerunWorkflow',
])

const STATUS_REASON = Object.freeze({
  401: 'http_401',
  403: 'http_403',
  404: 'http_404',
  409: 'http_409',
  422: 'http_422',
  429: 'http_429',
})

export function createGithubClient({ env = {}, transport = null, seed = '' } = {}) {
  const resolved = resolveToken(env, ENV_NAMES.github)

  async function request(method, path, { query, body, requestId } = {}) {
    if (method !== 'GET' && method !== 'HEAD') {
      return failClosed('denied_side_effect', { seed, requestId, action: 'deny' })
    }
    if (!transport || typeof transport.request !== 'function') {
      return failClosed('transport_forbidden', { seed, requestId, action: 'read' })
    }
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    if (resolved.present) headers.Authorization = `Bearer ${resolved.token}`
    let res
    try {
      res = await transport.request({ method, path, query: query ?? {}, headers, body: body ?? null, timeoutMs: 10_000 })
    } catch {
      return failClosed('transport_error', { seed, requestId, action: 'read' })
    }
    const status = Number(res?.status)
    if (status === 403) return failClosed('http_403', { seed, requestId, action: 'read' })
    if (status !== 200 && status !== 304) {
      return rejected(STATUS_REASON[status] ?? `http_${status || 'unknown'}`, { seed, requestId, action: 'read' })
    }
    return ok('read', redactValue({ path, status, body: res.body ?? null, headers: publicHeaders(res.headers) }), {
      seed,
      requestId,
    })
  }

  const writes = Object.fromEntries(
    GITHUB_WRITE_METHODS.map((name) => [
      name,
      async (args = {}) => failClosed('denied_side_effect', { seed, requestId: args.requestId, action: 'deny' }),
    ]),
  )

  return Object.freeze({
    apiVersion: 'nx-integration/v1',
    token: publicTokenState(resolved),
    request,
    getRepo: (owner, repo, args) => request('GET', GITHUB_READ_PATHS.repo(owner, repo), args),
    listBranches: (owner, repo, args) => request('GET', GITHUB_READ_PATHS.branches(owner, repo), args),
    getBranch: (owner, repo, branch, args) => request('GET', GITHUB_READ_PATHS.branch(owner, repo, branch), args),
    listCommits: (owner, repo, args) => request('GET', GITHUB_READ_PATHS.commits(owner, repo), args),
    listPulls: (owner, repo, args) => request('GET', GITHUB_READ_PATHS.pulls(owner, repo), args),
    listRuns: (owner, repo, args) => request('GET', GITHUB_READ_PATHS.actionsRuns(owner, repo), args),
    rateLimit: (args) => request('GET', GITHUB_READ_PATHS.rateLimit, args),
    ...writes,
  })
}

function publicHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {}
  const allow = new Set(['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'link', 'etag', 'x-github-request-id'])
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    if (allow.has(String(k).toLowerCase())) out[String(k).toLowerCase()] = v
  }
  return out
}

export function etagFor(body) {
  return `"${sha256Hex(JSON.stringify(body)).slice(0, 16)}"`
}

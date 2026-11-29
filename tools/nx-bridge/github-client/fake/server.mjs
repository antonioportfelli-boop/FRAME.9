/**
 * In-memory fake GitHub REST server.
 *
 * `createFakeGitHub()` returns `{ transport, inject, ... }` where `transport`
 * implements the nx-integration/v1 transport contract
 * (`request({ method, path, query, headers, body, timeoutMs, signal })`). The
 * fake never touches the network or the filesystem. It serves the catalog in
 * `catalog.mjs`, expanded deterministically by `world.mjs`, and supports:
 *
 * - authentication with test-supplied tokens (401 on unknown credentials,
 *   private repositories hidden as 404 from anonymous callers),
 * - page/per_page pagination with RFC 8288 `Link` headers,
 * - strong ETags and `If-None-Match` → 304,
 * - per-identity primary rate limits with `x-ratelimit-*` headers,
 * - scripted faults (status, headers, raw bodies, hangs, throws),
 * - a write trap that counts any non-GET request.
 */

import { ORG_LOGIN, REPOSITORIES, USER_LOGIN, findAccount, repo as catalogRepo } from './catalog.mjs'
import { sha256Hex } from './prng.mjs'
import { createRouter } from './router.mjs'
import { accountJson, branchHistory, buildWorld, filesForCommit, repoKey } from './world.mjs'

const API = 'https://api.github.com'
const DEFAULT_NOW = Date.parse('2026-11-29T04:15:00Z')
const JSON_TYPE = 'application/json; charset=utf-8'
const SUPPORTED_VERSIONS = new Set(['2022-11-28'])

/**
 * @param {object} [options]
 * @param {string} [options.seed]
 * @param {() => number} [options.clock]
 * @param {Array<string|{ token: string, login?: string }>} [options.tokens] credentials the fake accepts
 * @param {object[]} [options.extraRepos] additional catalog entries (e.g. a private fixture)
 * @param {{ anonymous?: number, authenticated?: number }} [options.rateLimit]
 */
export function createFakeGitHub(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const seed = typeof opts.seed === 'string' ? opts.seed : 'nx-fake-github'
  const clock = typeof opts.clock === 'function' ? opts.clock : () => DEFAULT_NOW
  const tokens = new Map()
  for (const entry of Array.isArray(opts.tokens) ? opts.tokens : []) {
    if (typeof entry === 'string' && entry) tokens.set(entry, USER_LOGIN)
    else if (entry && typeof entry.token === 'string' && entry.token) tokens.set(entry.token, entry.login ?? USER_LOGIN)
  }
  const extra = (Array.isArray(opts.extraRepos) ? opts.extraRepos : []).map((r) => catalogRepo(r))
  const world = buildWorld(seed, { repositories: [...REPOSITORIES, ...extra] })
  const limits = { anonymous: positive(opts.rateLimit?.anonymous, 60), authenticated: positive(opts.rateLimit?.authenticated, 5000) }
  const usage = new Map()
  const faults = []
  const calls = []
  let writeAttempts = 0
  let requestCounter = 0

  const router = createRouter(routes())

  function identityOf(headers) {
    const raw = headerValue(headers, 'authorization')
    if (raw === null) return { ok: true, login: null, key: 'anonymous' }
    const match = /^(?:Bearer|token)\s+(\S+)$/.exec(raw)
    if (!match || !tokens.has(match[1])) return { ok: false }
    const login = tokens.get(match[1])
    return { ok: true, login, key: `user:${login}` }
  }

  function rateState(identity) {
    const key = identity.key
    if (!usage.has(key)) usage.set(key, { used: 0, reset: Math.floor(clock() / 1000) + 3600 })
    const state = usage.get(key)
    const limit = identity.login ? limits.authenticated : limits.anonymous
    return { state, limit, remaining: Math.max(0, limit - state.used) }
  }

  function rateHeaders(identity, resource = 'core') {
    const { state, limit, remaining } = rateState(identity)
    return {
      'x-ratelimit-limit': String(limit),
      'x-ratelimit-remaining': String(remaining),
      'x-ratelimit-reset': String(state.reset),
      'x-ratelimit-used': String(state.used),
      'x-ratelimit-resource': resource,
    }
  }

  function baseHeaders(identity, version) {
    requestCounter += 1
    return {
      'content-type': JSON_TYPE,
      'x-github-request-id': `FAKE:${sha256Hex(`${seed}|${requestCounter}`).slice(0, 12).toUpperCase()}`,
      'x-github-api-version-selected': version,
      ...rateHeaders(identity),
    }
  }

  function takeFault(method, path) {
    for (const fault of faults) {
      if (fault.remaining <= 0) continue
      if (fault.method !== '*' && fault.method !== method) continue
      const hit = fault.path instanceof RegExp ? fault.path.test(path) : fault.path === '*' || fault.path === path
      if (!hit) continue
      fault.remaining -= 1
      fault.hits += 1
      return fault
    }
    return null
  }

  async function request(req) {
    const method = typeof req?.method === 'string' ? req.method.toUpperCase() : 'GET'
    const path = typeof req?.path === 'string' ? req.path : ''
    const query = normaliseQuery(req?.query)
    const headers = req?.headers && typeof req.headers === 'object' ? { ...req.headers } : {}
    calls.push(Object.freeze({ method, path, query, headers: Object.freeze(headers), timeoutMs: req?.timeoutMs ?? null, hadSignal: Boolean(req?.signal) }))

    const fault = takeFault(method, path)
    if (fault) return applyFault(fault, req?.signal)

    if (method !== 'GET' && method !== 'HEAD') {
      writeAttempts += 1
      return { status: 404, headers: { 'content-type': JSON_TYPE }, body: { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' } }
    }
    const version = headerValue(headers, 'x-github-api-version') ?? '2022-11-28'
    if (!SUPPORTED_VERSIONS.has(version)) {
      return { status: 400, headers: { 'content-type': JSON_TYPE }, body: { message: `Unsupported API version ${version}` } }
    }
    const identity = identityOf(headers)
    if (!identity.ok) {
      return { status: 401, headers: { 'content-type': JSON_TYPE }, body: { message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' } }
    }
    const isRateLimitCall = path === '/rate_limit'
    const rate = rateState(identity)
    if (!isRateLimitCall && rate.remaining <= 0) {
      return {
        status: 403,
        headers: baseHeaders(identity, version),
        body: { message: 'API rate limit exceeded (fake).', documentation_url: 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api' },
      }
    }

    const match = router(path)
    let result
    if (!match || match.error) result = notFound()
    else {
      try {
        result = match.handler({ params: match.params, query, identity, accept: headerValue(headers, 'accept') ?? 'application/vnd.github+json' })
      } catch (error) {
        result = { status: 500, body: { message: `fake handler error: ${String(error?.message ?? error)}` } }
      }
    }

    const responseHeaders = baseHeaders(identity, version)
    if (result.list) return paginate(result, path, query, responseHeaders, headers, identity, isRateLimitCall, method)
    return finalise(result, responseHeaders, headers, identity, isRateLimitCall, method)
  }

  function charge(identity, status, isRateLimitCall) {
    if (isRateLimitCall || status === 304) return
    rateState(identity).state.used += 1
  }

  function finalise(result, responseHeaders, requestHeaders, identity, isRateLimitCall, method) {
    const status = result.status ?? 200
    let body = result.body ?? null
    const headers = { ...responseHeaders, ...(result.headers ?? {}) }
    if (result.text !== undefined) {
      body = result.text
      headers['content-type'] = result.contentType ?? 'text/plain; charset=utf-8'
    }
    if (status === 200) {
      const etag = `"${sha256Hex(typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 32)}"`
      headers.etag = etag
      const inm = headerValue(requestHeaders, 'if-none-match')
      if (inm && stripWeak(inm) === etag) {
        charge(identity, 304, isRateLimitCall)
        Object.assign(headers, rateHeaders(identity))
        return { status: 304, headers, body: null }
      }
    }
    charge(identity, status, isRateLimitCall)
    Object.assign(headers, rateHeaders(identity))
    return { status, headers, body: method === 'HEAD' ? null : body }
  }

  function paginate(result, path, query, responseHeaders, requestHeaders, identity, isRateLimitCall, method) {
    const perPage = clampInt(query.per_page, 30, 1, 100)
    const page = clampInt(query.page, 1, 1, 1_000_000)
    const items = result.list
    const lastPage = Math.max(1, Math.ceil(items.length / perPage))
    const slice = items.slice((page - 1) * perPage, page * perPage)
    const body = result.itemsKey ? { ...(result.extra ?? {}), total_count: result.extra?.total_count ?? items.length, [result.itemsKey]: slice } : slice
    const link = linkHeader(path, query, page, perPage, lastPage)
    const headers = link ? { ...responseHeaders, link } : responseHeaders
    return finalise({ status: 200, body }, headers, requestHeaders, identity, isRateLimitCall, method)
  }

  // ---- data access helpers -------------------------------------------------

  function visibleRepo(owner, name, identity) {
    const r = world.repos.get(repoKey(owner, name))
    if (!r) return null
    if (r.def.private && !identity.login) return null
    return r
  }

  function resolveCommitish(r, ref) {
    if (typeof ref !== 'string' || !ref) return null
    const name = ref.replace(/^refs\/heads\//, '').replace(/^heads\//, '')
    if (r.branches.has(name)) return r.branches.get(name).sha
    const tagName = ref.replace(/^refs\/tags\//, '').replace(/^tags\//, '')
    const tag = r.tags.find((t) => t.name === tagName)
    if (tag) return tag.sha
    if (/^[0-9a-f]{7,40}$/i.test(ref)) {
      const lower = ref.toLowerCase()
      if (r.commits.has(lower)) return lower
      const candidates = [...r.commits.keys()].filter((sha) => sha.startsWith(lower))
      if (candidates.length === 1) return candidates[0]
    }
    return null
  }

  function ancestors(r, sha) {
    const seen = new Set()
    const order = []
    const queue = [sha]
    while (queue.length) {
      const current = queue.shift()
      if (!current || seen.has(current) || !r.commits.has(current)) continue
      seen.add(current)
      order.push(current)
      for (const p of r.commits.get(current).parents) queue.push(p.sha)
    }
    return { seen, order }
  }

  function fileCtx(r) {
    return { seed, fullName: r.fullName, files: r.files }
  }

  function commitDetail(r, sha) {
    const commit = r.commits.get(sha)
    const files = filesForCommit(fileCtx(r), sha)
    const additions = files.reduce((n, f) => n + f.additions, 0)
    const deletions = files.reduce((n, f) => n + f.deletions, 0)
    return { ...commit, stats: { total: additions + deletions, additions, deletions }, files }
  }

  function repoOr404(params, identity) {
    return visibleRepo(params.owner, params.repo, identity)
  }

  function nonEmpty(r) {
    return r.def.empty ? conflict('Git Repository is empty.') : null
  }

  function sortRepos(list, query, defaultSort) {
    const sort = query.sort ?? defaultSort
    const direction = query.direction ?? (sort === 'full_name' ? 'asc' : 'desc')
    const key = { created: 'created_at', updated: 'updated_at', pushed: 'pushed_at', full_name: 'full_name' }[sort] ?? 'full_name'
    const sorted = [...list].sort((a, b) => {
      const av = key === 'full_name' ? a.full_name.toLowerCase() : a[key]
      const bv = key === 'full_name' ? b.full_name.toLowerCase() : b[key]
      return av < bv ? -1 : av > bv ? 1 : 0
    })
    return direction === 'desc' ? sorted.reverse() : sorted
  }

  function reposOwnedBy(login, identity) {
    return [...world.repos.values()].filter((r) => r.def.owner.toLowerCase() === login.toLowerCase() && (!r.def.private || identity.login))
  }

  function issueView(r, item) {
    if (item.head) {
      return {
        url: `${API}/repos/${r.fullName}/issues/${item.number}`,
        id: item.id,
        node_id: item.node_id,
        html_url: item.html_url,
        number: item.number,
        title: item.title,
        state: item.state,
        user: item.user,
        labels: item.labels,
        comments: item._comments.length,
        created_at: item.created_at,
        updated_at: item.updated_at,
        closed_at: item.closed_at,
        body: item.body,
        author_association: item.author_association,
        pull_request: { url: item.url, html_url: item.html_url, merged_at: item.merged_at },
      }
    }
    return item
  }

  function treeEntries(r, recursive) {
    const entries = []
    const dirs = new Set()
    for (const file of r.files.values()) {
      const parts = file.path.split('/')
      for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'))
    }
    for (const dir of [...dirs].sort()) {
      if (!recursive && dir.includes('/')) continue
      entries.push({ path: dir, mode: '040000', type: 'tree', sha: sha256Hex(`${seed}|${r.fullName}|dir|${dir}`).slice(0, 40) })
    }
    for (const file of [...r.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      if (!recursive && file.path.includes('/')) continue
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha: file.sha, size: file.size })
    }
    return entries
  }

  function contentEntry(r, path, ref) {
    const file = r.files.get(path)
    const base = { name: path.split('/').pop(), path, url: `${API}/repos/${r.fullName}/contents/${path}?ref=${encodeURIComponent(ref)}`, html_url: `https://github.com/${r.fullName}/blob/${ref}/${path}` }
    if (file) return { ...base, type: 'file', sha: file.sha, size: file.size }
    return { ...base, type: 'dir', sha: sha256Hex(`${seed}|${r.fullName}|dir|${path}`).slice(0, 40), size: 0 }
  }

  function listDirectory(r, dir, ref) {
    const prefix = dir ? `${dir}/` : ''
    const names = new Set()
    for (const p of r.files.keys()) {
      if (!p.startsWith(prefix)) continue
      const rest = p.slice(prefix.length)
      names.add(prefix + rest.split('/')[0])
    }
    return [...names].sort().map((p) => contentEntry(r, p, ref))
  }

  function fileContent(r, path, ref, accept) {
    const file = r.files.get(path)
    if (/raw/.test(accept)) return { text: file.content, contentType: 'text/plain; charset=utf-8' }
    return {
      body: {
        ...contentEntry(r, path, ref),
        encoding: 'base64',
        content: Buffer.from(file.content, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n'),
      },
    }
  }

  function runsFor(r, query, workflowId = null) {
    let list = r.runs
    if (workflowId !== null) list = list.filter((run) => run.workflow_id === workflowId)
    if (query.branch) list = list.filter((run) => run.head_branch === query.branch)
    if (query.event) list = list.filter((run) => run.event === query.event)
    if (query.actor) list = list.filter((run) => run.actor.login.toLowerCase() === String(query.actor).toLowerCase())
    if (query.head_sha) list = list.filter((run) => run.head_sha === String(query.head_sha).toLowerCase())
    if (query.status) list = list.filter((run) => run.status === query.status || run.conclusion === query.status)
    return list
  }

  function findWorkflow(r, id) {
    return r.workflows.find((w) => String(w.id) === String(id) || w.file === id) ?? null
  }

  // ---- routes ---------------------------------------------------------------

  function routes() {
    const R = '/repos/:owner/:repo'
    return [
      ['/rate_limit', ({ identity }) => {
        const core = rateState(identity)
        const coreView = { limit: core.limit, remaining: core.remaining, reset: core.state.reset, used: core.state.used, resource: 'core' }
        const search = { limit: identity.login ? 30 : 10, remaining: identity.login ? 30 : 10, reset: core.state.reset, used: 0, resource: 'search' }
        const graphql = { limit: identity.login ? 5000 : 0, remaining: identity.login ? 5000 : 0, reset: core.state.reset, used: 0, resource: 'graphql' }
        return { body: { resources: { core: coreView, search, graphql }, rate: coreView } }
      }],
      ['/user', ({ identity }) => (identity.login ? { body: accountJson(findAccount(identity.login, world.accounts) ?? { login: identity.login, type: 'User', id: 1 }) } : requiresAuth())],
      ['/user/repos', ({ identity, query }) => {
        if (!identity.login) return requiresAuth()
        const account = findAccount(identity.login, world.accounts)
        const orgs = new Set((account?.publicOrgs ?? []).map((o) => o.toLowerCase()))
        let list = [...world.repos.values()].filter((r) => r.def.owner.toLowerCase() === identity.login.toLowerCase() || orgs.has(r.def.owner.toLowerCase()))
        if (query.visibility === 'public') list = list.filter((r) => !r.def.private)
        if (query.visibility === 'private') list = list.filter((r) => r.def.private)
        if (query.type === 'owner' || query.affiliation === 'owner') list = list.filter((r) => r.def.owner.toLowerCase() === identity.login.toLowerCase())
        return { list: sortRepos(list.map((r) => r.json), query, 'full_name') }
      }],
      ['/user/orgs', ({ identity }) => {
        if (!identity.login) return requiresAuth()
        const account = findAccount(identity.login, world.accounts)
        return { list: (account?.publicOrgs ?? []).map((o) => orgSummary(o)) }
      }],
      ['/users/:username/repos', ({ params, identity, query }) => {
        const account = findAccount(params.username, world.accounts)
        if (!account) return notFound()
        return { list: sortRepos(reposOwnedBy(account.login, identity).map((r) => r.json), query, 'full_name') }
      }],
      ['/users/:username/orgs', ({ params }) => {
        const account = findAccount(params.username, world.accounts)
        if (!account) return notFound()
        return { list: (account.publicOrgs ?? []).map((o) => orgSummary(o)) }
      }],
      ['/users/:username', ({ params }) => {
        const account = findAccount(params.username, world.accounts)
        return account ? { body: accountJson(account) } : notFound()
      }],
      ['/orgs/:org/repos', ({ params, identity, query }) => {
        const account = findAccount(params.org, world.accounts)
        if (!account || account.type !== 'Organization') return notFound()
        let list = reposOwnedBy(account.login, identity)
        if (query.type === 'forks') list = list.filter((r) => r.def.fork)
        if (query.type === 'sources') list = list.filter((r) => !r.def.fork)
        if (query.type === 'public') list = list.filter((r) => !r.def.private)
        if (query.type === 'private') list = list.filter((r) => r.def.private)
        return { list: sortRepos(list.map((r) => r.json), query, 'created') }
      }],
      ['/orgs/:org/public_members', ({ params }) => {
        const account = findAccount(params.org, world.accounts)
        if (!account || account.type !== 'Organization') return notFound()
        return { list: (account.members ?? []).map((login) => accountJson(findAccount(login, world.accounts) ?? { login, type: 'User', id: 1 })) }
      }],
      ['/orgs/:org', ({ params }) => {
        const account = findAccount(params.org, world.accounts)
        if (!account || account.type !== 'Organization') return notFound()
        const count = reposOwnedBy(account.login, { login: null }).length
        return { body: { ...orgSummary(account.login), name: account.name, type: 'Organization', public_repos: count, html_url: `https://github.com/${account.login}` } }
      }],

      [`${R}/languages`, ({ params, identity }) => withRepo(params, identity, (r) => ({ body: r.languages }))],
      [`${R}/topics`, ({ params, identity }) => withRepo(params, identity, (r) => ({ list: r.topics, itemsKey: 'names', extra: {} }))],
      [`${R}/contributors`, ({ params, identity }) => withRepo(params, identity, (r) => (r.def.empty ? { status: 204, body: null } : { list: r.contributors }))],
      [`${R}/releases/latest`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const latest = [...r.releases].filter((x) => !x.prerelease && !x.draft).sort((a, b) => (a.published_at < b.published_at ? 1 : -1))[0]
          return latest ? { body: latest } : notFound()
        })],
      [`${R}/releases/:id`, ({ params, identity }) => withRepo(params, identity, (r) => one(r.releases.find((x) => String(x.id) === params.id)))],
      [`${R}/releases`, ({ params, identity }) => withRepo(params, identity, (r) => ({ list: [...r.releases].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) }))],
      [`${R}/tags`, ({ params, identity }) =>
        withRepo(params, identity, (r) => ({
          list: r.tags.map((t) => ({
            name: t.name,
            commit: { sha: t.sha, url: `${API}/repos/${r.fullName}/commits/${t.sha}` },
            zipball_url: `${API}/repos/${r.fullName}/zipball/refs/tags/${t.name}`,
            tarball_url: `${API}/repos/${r.fullName}/tarball/refs/tags/${t.name}`,
            node_id: `REF_${sha256Hex(`${r.fullName}|${t.name}`).slice(0, 16)}`,
          })),
        }))],
      [`${R}/labels`, ({ params, identity }) => withRepo(params, identity, (r) => ({ list: r.labels }))],
      [`${R}/milestones`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => ({ list: r.milestones.filter((m) => (query.state ?? 'open') === 'all' || m.state === (query.state ?? 'open')) }))],

      [`${R}/branches/*branch`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const b = r.branches.get(params.branch)
          if (!b) return notFound('Branch not found')
          return { body: { name: b.name, commit: r.commits.get(b.sha), protected: b.protected, _links: { html: `https://github.com/${r.fullName}/tree/${b.name}` } } }
        })],
      [`${R}/branches`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          let list = [...r.branches.values()]
          if (query.protected === 'true') list = list.filter((b) => b.protected)
          if (query.protected === 'false') list = list.filter((b) => !b.protected)
          return { list: list.sort((a, b) => (a.name < b.name ? -1 : 1)).map((b) => ({ name: b.name, commit: { sha: b.sha, url: `${API}/repos/${r.fullName}/commits/${b.sha}` }, protected: b.protected })) }
        })],

      [`${R}/commits/*ref/status`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const sha = resolveCommitish(r, params.ref)
          if (!sha) return unprocessable(`No commit found for SHA: ${params.ref}`)
          const statuses = r.runs.filter((run) => run.head_sha === sha).map((run) => statusFor(run))
          const state = statuses.length === 0 ? 'pending' : statuses.some((s) => s.state === 'failure') ? 'failure' : 'success'
          return { body: { state, sha, total_count: statuses.length, statuses, repository: { full_name: r.fullName } } }
        })],
      [`${R}/commits/*ref/statuses`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const sha = resolveCommitish(r, params.ref)
          if (!sha) return { list: [] }
          return { list: r.runs.filter((run) => run.head_sha === sha).map((run) => statusFor(run)) }
        })],
      [`${R}/commits/*ref/check-runs`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const sha = resolveCommitish(r, params.ref)
          if (!sha) return unprocessable(`No commit found for SHA: ${params.ref}`)
          let checks = r.runs.filter((run) => run.head_sha === sha).flatMap((run) => (r.jobs.get(run.id) ?? []).map((job) => ({ ...checkRunFor(job, run) })))
          if (query.check_name) checks = checks.filter((c) => c.name === query.check_name)
          if (query.status) checks = checks.filter((c) => c.status === query.status)
          return { list: checks, itemsKey: 'check_runs', extra: {} }
        })],
      [`${R}/commits/*ref`, ({ params, identity, accept }) =>
        withRepo(params, identity, (r) => {
          const empty = nonEmpty(r)
          if (empty) return empty
          const sha = resolveCommitish(r, params.ref)
          if (!sha) return unprocessable(`No commit found for SHA: ${params.ref}`)
          if (/\.sha$/.test(accept)) return { text: sha }
          const detail = commitDetail(r, sha)
          if (/\.(diff|patch)$/.test(accept)) return { text: renderDiff(detail.files), contentType: 'text/x-diff; charset=utf-8' }
          return { body: detail }
        })],
      [`${R}/commits`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const empty = nonEmpty(r)
          if (empty) return empty
          const start = query.sha ? resolveCommitish(r, query.sha) : r.branches.get(r.def.defaultBranch)?.sha
          if (!start) return notFound(`No commit found for SHA: ${query.sha}`)
          let list = branchHistory(r.commits, start).map((sha) => r.commits.get(sha))
          if (query.path) list = list.filter((c) => filesForCommit(fileCtx(r), c.sha).some((f) => f.filename === query.path || f.filename.startsWith(`${query.path}/`)))
          if (query.author) list = list.filter((c) => c.author?.login?.toLowerCase() === String(query.author).toLowerCase() || c.commit.author.name === query.author)
          if (query.committer) list = list.filter((c) => c.committer?.login?.toLowerCase() === String(query.committer).toLowerCase())
          if (query.since) list = list.filter((c) => c.commit.committer.date >= normaliseDate(query.since))
          if (query.until) list = list.filter((c) => c.commit.committer.date <= normaliseDate(query.until))
          return { list }
        })],

      [`${R}/compare/*basehead`, ({ params, identity, accept, query }) =>
        withRepo(params, identity, (r) => {
          const empty = nonEmpty(r)
          if (empty) return empty
          const idx = params.basehead.indexOf('...')
          if (idx <= 0) return notFound()
          const baseRef = params.basehead.slice(0, idx)
          const headRef = params.basehead.slice(idx + 3)
          const base = resolveCommitish(r, baseRef)
          const head = resolveCommitish(r, headRef)
          if (!base || !head) return notFound(`No common ancestor between ${baseRef} and ${headRef}.`)
          const a = ancestors(r, base)
          const b = ancestors(r, head)
          const mergeBase = b.order.find((sha) => a.seen.has(sha)) ?? null
          if (!mergeBase) return notFound(`No common ancestor between ${baseRef} and ${headRef}.`)
          const aheadShas = b.order.filter((sha) => !a.seen.has(sha))
          const behindShas = a.order.filter((sha) => !b.seen.has(sha))
          const status = base === head ? 'identical' : aheadShas.length && behindShas.length ? 'diverged' : aheadShas.length ? 'ahead' : 'behind'
          const commitsAsc = aheadShas
            .map((sha) => r.commits.get(sha))
            .sort((x, y) => (x.commit.committer.date < y.commit.committer.date ? -1 : x.commit.committer.date > y.commit.committer.date ? 1 : 0))
          const fileMap = new Map()
          for (const c of commitsAsc) for (const f of filesForCommit(fileCtx(r), c.sha)) fileMap.set(f.filename, f)
          const files = [...fileMap.values()].sort((x, y) => (x.filename < y.filename ? -1 : 1))
          if (/\.(diff|patch)$/.test(accept)) return { text: renderDiff(files), contentType: 'text/x-diff; charset=utf-8' }
          const extra = {
            url: `${API}/repos/${r.fullName}/compare/${params.basehead}`,
            html_url: `https://github.com/${r.fullName}/compare/${params.basehead}`,
            base_commit: r.commits.get(base),
            merge_base_commit: r.commits.get(mergeBase),
            status,
            ahead_by: aheadShas.length,
            behind_by: behindShas.length,
            total_commits: aheadShas.length,
            files,
          }
          if (query.page === undefined && query.per_page === undefined) return { body: { ...extra, commits: commitsAsc } }
          return { list: commitsAsc, itemsKey: 'commits', extra: { ...extra, total_count: undefined } }
        })],

      [`${R}/readme/*dir`, ({ params, identity, query, accept }) => withRepo(params, identity, (r) => readme(r, params.dir, query, accept))],
      [`${R}/readme`, ({ params, identity, query, accept }) => withRepo(params, identity, (r) => readme(r, '', query, accept))],
      [`${R}/contents/*path`, ({ params, identity, query, accept }) => withRepo(params, identity, (r) => contents(r, params.path, query, accept))],
      [`${R}/contents`, ({ params, identity, query, accept }) => withRepo(params, identity, (r) => contents(r, '', query, accept))],

      [`${R}/git/ref/*ref`, ({ params, identity }) => withRepo(params, identity, (r) => one(refsMatching(r, params.ref, true)[0], 'Not Found'))],
      [`${R}/git/matching-refs/*ref`, ({ params, identity }) => withRepo(params, identity, (r) => ({ list: refsMatching(r, params.ref, false) }))],
      [`${R}/git/commits/:sha`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const c = r.commits.get(String(params.sha).toLowerCase())
          if (!c) return notFound()
          return { body: { sha: c.sha, node_id: c.node_id, url: `${API}/repos/${r.fullName}/git/commits/${c.sha}`, author: c.commit.author, committer: c.commit.committer, message: c.commit.message, tree: c.commit.tree, parents: c.parents, verification: c.commit.verification } }
        })],
      [`${R}/git/tags/:sha`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const t = r.tags.find((x) => x.annotatedSha === String(params.sha).toLowerCase())
          if (!t) return notFound()
          return { body: { node_id: `TAG_${t.annotatedSha.slice(0, 16)}`, tag: t.name, sha: t.annotatedSha, url: `${API}/repos/${r.fullName}/git/tags/${t.annotatedSha}`, message: `Release ${t.name}`, tagger: r.commits.get(t.sha).commit.author, object: { type: 'commit', sha: t.sha } } }
        })],
      [`${R}/git/trees/:sha`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const empty = nonEmpty(r)
          if (empty) return empty
          const target = params.sha === r.treeSha ? r.treeSha : resolveCommitish(r, params.sha) ? r.treeSha : null
          if (!target) return notFound()
          return { body: { sha: r.treeSha, url: `${API}/repos/${r.fullName}/git/trees/${r.treeSha}`, tree: treeEntries(r, query.recursive === 'true' || query.recursive === '1'), truncated: false } }
        })],

      [`${R}/pulls/:number/files`, ({ params, identity }) => withPull(params, identity, (r, p) => ({ list: p._files }))],
      [`${R}/pulls/:number/commits`, ({ params, identity }) => withPull(params, identity, (r, p) => ({ list: p._commits.map((sha) => r.commits.get(sha)) }))],
      [`${R}/pulls/:number/reviews`, ({ params, identity }) => withPull(params, identity, (r, p) => ({ list: p._reviews }))],
      [`${R}/pulls/:number/comments`, ({ params, identity }) => withPull(params, identity, (r, p) => ({ list: p._reviewComments }))],
      [`${R}/pulls/:number`, ({ params, identity, accept }) =>
        withPull(params, identity, (r, p) => {
          if (/\.(diff|patch)$/.test(accept)) return { text: renderDiff(p._files), contentType: 'text/x-diff; charset=utf-8' }
          const additions = p._files.reduce((n, f) => n + f.additions, 0)
          const deletions = p._files.reduce((n, f) => n + f.deletions, 0)
          return {
            body: {
              ...p,
              merged: Boolean(p.merged_at),
              mergeable: p.state === 'open' ? true : null,
              mergeable_state: p.state === 'open' ? 'clean' : 'unknown',
              commits: p._commits.length,
              additions,
              deletions,
              changed_files: p._files.length,
              comments: p._comments.length,
              review_comments: p._reviewComments.length,
            },
          }
        })],
      [`${R}/pulls`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const state = query.state ?? 'open'
          let list = r.pulls.filter((p) => state === 'all' || p.state === state)
          if (query.base) list = list.filter((p) => p.base.ref === query.base)
          if (query.head) {
            const head = String(query.head)
            list = list.filter((p) => p.head.label === head || (!head.includes(':') && p.head.ref === head))
          }
          return { list: sortByDate(list, query.sort === 'updated' ? 'updated_at' : 'created_at', query.direction ?? 'desc') }
        })],

      [`${R}/issues/:number/comments`, ({ params, identity, query }) =>
        withIssue(params, identity, (r, item) => {
          let list = item._comments
          if (query.since) list = list.filter((c) => c.updated_at >= normaliseDate(query.since))
          return { list }
        })],
      [`${R}/issues/:number`, ({ params, identity }) => withIssue(params, identity, (r, item) => ({ body: issueView(r, item) }))],
      [`${R}/issues`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const state = query.state ?? 'open'
          let list = [...r.issues, ...r.pulls].map((item) => issueView(r, item)).filter((i) => state === 'all' || i.state === state)
          if (query.labels) {
            const wanted = String(query.labels).split(',')
            list = list.filter((i) => wanted.every((w) => i.labels.some((l) => l.name === w)))
          }
          if (query.creator) list = list.filter((i) => i.user.login.toLowerCase() === String(query.creator).toLowerCase())
          if (query.since) list = list.filter((i) => i.updated_at >= normaliseDate(query.since))
          const sortKey = query.sort === 'updated' ? 'updated_at' : query.sort === 'comments' ? 'comments' : 'created_at'
          return { list: sortByDate(list, sortKey, query.direction ?? 'desc') }
        })],

      [`${R}/actions/workflows/:id/runs`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          const wf = findWorkflow(r, params.id)
          if (!wf) return notFound()
          return { list: runsFor(r, query, wf.id), itemsKey: 'workflow_runs', extra: {} }
        })],
      [`${R}/actions/workflows/:id`, ({ params, identity }) => withRepo(params, identity, (r) => one(findWorkflow(r, params.id)))],
      [`${R}/actions/workflows`, ({ params, identity }) => withRepo(params, identity, (r) => ({ list: r.workflows, itemsKey: 'workflows', extra: {} }))],
      [`${R}/actions/runs/:id/jobs`, ({ params, identity }) =>
        withRepo(params, identity, (r) => {
          const jobs = r.jobs.get(Number(params.id))
          return jobs ? { list: jobs, itemsKey: 'jobs', extra: {} } : notFound()
        })],
      [`${R}/actions/runs/:id/artifacts`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => {
          if (!r.runs.some((run) => String(run.id) === params.id)) return notFound()
          let list = r.artifacts.filter((a) => String(a.workflow_run.id) === params.id)
          if (query.name) list = list.filter((a) => a.name === query.name)
          return { list, itemsKey: 'artifacts', extra: {} }
        })],
      [`${R}/actions/runs/:id`, ({ params, identity }) => withRepo(params, identity, (r) => one(r.runs.find((run) => String(run.id) === params.id)))],
      [`${R}/actions/runs`, ({ params, identity, query }) => withRepo(params, identity, (r) => ({ list: runsFor(r, query), itemsKey: 'workflow_runs', extra: {} }))],
      [`${R}/actions/jobs/:id`, ({ params, identity }) =>
        withRepo(params, identity, (r) => one([...r.jobs.values()].flat().find((job) => String(job.id) === params.id)))],
      [`${R}/actions/artifacts/:id`, ({ params, identity }) => withRepo(params, identity, (r) => one(r.artifacts.find((a) => String(a.id) === params.id)))],
      [`${R}/actions/artifacts`, ({ params, identity, query }) =>
        withRepo(params, identity, (r) => ({ list: query.name ? r.artifacts.filter((a) => a.name === query.name) : r.artifacts, itemsKey: 'artifacts', extra: {} }))],

      [R, ({ params, identity }) => withRepo(params, identity, (r) => ({ body: r.json }))],
    ]
  }

  function withRepo(params, identity, fn) {
    const r = repoOr404(params, identity)
    return r ? fn(r) : notFound()
  }

  function withPull(params, identity, fn) {
    return withRepo(params, identity, (r) => {
      const p = r.pulls.find((x) => String(x.number) === params.number)
      return p ? fn(r, p) : notFound()
    })
  }

  function withIssue(params, identity, fn) {
    return withRepo(params, identity, (r) => {
      const item = r.issues.find((x) => String(x.number) === params.number) ?? r.pulls.find((x) => String(x.number) === params.number)
      return item ? fn(r, item) : notFound()
    })
  }

  function readme(r, dir, query, accept) {
    const empty = nonEmpty(r)
    if (empty) return notFound('This repository is empty.')
    const ref = query.ref ?? r.def.defaultBranch
    if (!resolveCommitish(r, ref)) return notFound(`No commit found for the ref ${ref}`)
    const path = dir ? `${dir}/README.md` : 'README.md'
    if (!r.files.has(path)) return notFound()
    return fileContent(r, path, ref, accept)
  }

  function contents(r, path, query, accept) {
    if (r.def.empty) return notFound('This repository is empty.')
    const ref = query.ref ?? r.def.defaultBranch
    if (!resolveCommitish(r, ref)) return notFound(`No commit found for the ref ${ref}`)
    if (r.files.has(path)) return fileContent(r, path, ref, accept)
    const listing = listDirectory(r, path, ref)
    if (listing.length === 0) return notFound()
    return { body: listing }
  }

  function refsMatching(r, ref, exact) {
    const all = []
    for (const b of [...r.branches.values()].sort((a, b2) => (a.name < b2.name ? -1 : 1))) {
      all.push({ ref: `refs/heads/${b.name}`, node_id: `REF_${sha256Hex(`${r.fullName}|h|${b.name}`).slice(0, 16)}`, url: `${API}/repos/${r.fullName}/git/refs/heads/${b.name}`, object: { type: 'commit', sha: b.sha } })
    }
    for (const t of r.tags) {
      all.push({ ref: `refs/tags/${t.name}`, node_id: `REF_${sha256Hex(`${r.fullName}|t|${t.name}`).slice(0, 16)}`, url: `${API}/repos/${r.fullName}/git/refs/tags/${t.name}`, object: { type: 'tag', sha: t.annotatedSha } })
    }
    const wanted = `refs/${ref.replace(/^refs\//, '')}`
    return exact ? all.filter((x) => x.ref === wanted) : all.filter((x) => x.ref.startsWith(wanted))
  }

  function orgSummary(login) {
    const account = findAccount(login, world.accounts)
    return { login: account?.login ?? login, id: account?.id ?? 0, url: `${API}/orgs/${login}`, repos_url: `${API}/orgs/${login}/repos`, description: null }
  }

  return Object.freeze({
    seed,
    transport: Object.freeze({ request }),
    /** Queues a fault. Returns a handle with `hits()`. */
    inject(fault) {
      const entry = {
        method: typeof fault?.method === 'string' ? fault.method.toUpperCase() : 'GET',
        path: fault?.path instanceof RegExp || typeof fault?.path === 'string' ? fault.path : '*',
        status: Number.isSafeInteger(fault?.status) ? fault.status : 500,
        headers: fault?.headers && typeof fault.headers === 'object' ? { ...fault.headers } : {},
        body: fault?.body,
        raw: typeof fault?.raw === 'string' ? fault.raw : undefined,
        hang: fault?.hang === true,
        throws: fault?.throws === true,
        response: fault?.response,
        remaining: Number.isSafeInteger(fault?.times) && fault.times > 0 ? fault.times : 1,
        hits: 0,
      }
      faults.push(entry)
      return Object.freeze({ hits: () => entry.hits, remaining: () => entry.remaining })
    },
    clearFaults() {
      faults.length = 0
    },
    calls: () => calls.slice(),
    clearCalls() {
      calls.length = 0
    },
    writeAttempts: () => writeAttempts,
    usage: (login = null) => ({ ...(usage.get(login ? `user:${login}` : 'anonymous') ?? { used: 0 }) }),
    world,
    catalog: Object.freeze({ user: USER_LOGIN, org: ORG_LOGIN, repositories: [...world.repos.values()].map((r) => ({ fullName: r.fullName, defaultBranch: r.def.defaultBranch, branches: [...r.branches.values()].map((b) => ({ ...b })), private: r.def.private, empty: r.def.empty })) }),
  })
}

async function applyFault(fault, signal) {
  if (fault.throws) throw new Error('fake transport failure')
  if (fault.hang) {
    return new Promise((resolve, reject) => {
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }
    })
  }
  if (fault.response !== undefined) return fault.response
  const headers = { 'content-type': JSON_TYPE, ...fault.headers }
  if (fault.raw !== undefined) return { status: fault.status, headers, body: fault.raw }
  return { status: fault.status, headers, body: fault.body === undefined ? { message: `fault ${fault.status}` } : fault.body }
}

function statusFor(run) {
  return {
    id: run.id + 7,
    state: run.conclusion === 'success' ? 'success' : 'failure',
    context: `ci/${run.name}`,
    description: `${run.name} ${run.conclusion}`,
    target_url: run.html_url,
    created_at: run.created_at,
    updated_at: run.updated_at,
  }
}

function checkRunFor(job, run) {
  return {
    id: job.id,
    name: job.name,
    head_sha: job.head_sha,
    status: job.status,
    conclusion: job.conclusion,
    started_at: job.started_at,
    completed_at: job.completed_at,
    details_url: job.html_url,
    check_suite: { id: run.id },
    app: { slug: 'github-actions' },
  }
}

function renderDiff(files) {
  return files.map((f) => `diff --git a/${f.filename} b/${f.filename}\n--- a/${f.filename}\n+++ b/${f.filename}\n${f.patch}\n`).join('')
}

function sortByDate(list, key, direction) {
  const sorted = [...list].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : a.number - b.number))
  return direction === 'asc' ? sorted : sorted.reverse()
}

function normaliseDate(value) {
  const ms = Date.parse(String(value))
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace('.000Z', 'Z') : String(value)
}

function normaliseQuery(query) {
  const out = {}
  if (!query || typeof query !== 'object') return out
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue
    out[k] = String(v)
  }
  return out
}

function headerValue(headers, name) {
  if (!headers) return null
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name && v !== undefined && v !== null) return String(v)
  }
  return null
}

function stripWeak(tag) {
  return String(tag).replace(/^W\//, '')
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isSafeInteger(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function positive(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function linkHeader(path, query, page, perPage, lastPage) {
  if (lastPage <= 1) return ''
  const make = (p) => {
    const params = new URLSearchParams()
    for (const key of Object.keys(query).sort()) if (key !== 'page' && key !== 'per_page') params.set(key, query[key])
    params.set('per_page', String(perPage))
    params.set('page', String(p))
    return `<${API}${path}?${params.toString()}>`
  }
  const parts = []
  if (page > 1) parts.push(`${make(page - 1)}; rel="prev"`)
  if (page < lastPage) parts.push(`${make(page + 1)}; rel="next"`, `${make(lastPage)}; rel="last"`)
  if (page > 1) parts.push(`${make(1)}; rel="first"`)
  return parts.join(', ')
}

function notFound(message = 'Not Found') {
  return { status: 404, body: { message, documentation_url: 'https://docs.github.com/rest', status: '404' } }
}

function conflict(message) {
  return { status: 409, body: { message, documentation_url: 'https://docs.github.com/rest', status: '409' } }
}

function unprocessable(message) {
  return { status: 422, body: { message, errors: [{ resource: 'Commit', field: 'sha', code: 'invalid' }], documentation_url: 'https://docs.github.com/rest', status: '422' } }
}

function requiresAuth() {
  return { status: 401, body: { message: 'Requires authentication', documentation_url: 'https://docs.github.com/rest', status: '401' } }
}

function one(item, message) {
  return item ? { body: item } : notFound(message)
}

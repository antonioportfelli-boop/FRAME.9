/**
 * Deterministic fixture world for the fake GitHub server.
 *
 * `buildWorld(seed, { repositories, accounts })` expands the catalog into
 * GitHub-shaped JSON for every resource the client can read. The same seed
 * always yields the same world; surveyed SHAs are preserved verbatim.
 */

import { ACCOUNTS, FRAME9_COMMITS, REPOSITORIES, USER_LOGIN, findAccount } from './catalog.mjs'
import { createRng, gitBlobSha, hoursBefore, minutesAfter, stableInt, syntheticSha } from './prng.mjs'

const API = 'https://api.github.com'
const WEB = 'https://github.com'
const FRAME9 = `${USER_LOGIN}/FRAME.9`

const COMMIT_SUBJECTS = Object.freeze([
  'chore: update dependencies',
  'docs: clarify setup steps',
  'fix: handle empty configuration',
  'feat: add status endpoint',
  'refactor: split request helpers',
  'test: cover pagination edge cases',
  'ci: cache npm downloads',
  'style: format with prettier',
  'perf: avoid duplicate parsing',
  'build: pin node 22',
])

const LABELS = Object.freeze([
  ['bug', 'd73a4a', 'Something is not working'],
  ['enhancement', 'a2eeef', 'New feature or request'],
  ['documentation', '0075ca', 'Improvements or additions to documentation'],
  ['dependencies', '0366d6', 'Pull requests that update a dependency file'],
  ['ci', 'fbca04', 'Continuous integration'],
])

const STEP_NAMES = Object.freeze(['Set up job', 'Checkout', 'Setup Node', 'npm ci', 'Typecheck', 'Test', 'Build', 'Complete job'])

/** Public account JSON as returned by `GET /users/{username}`. */
export function accountJson(account) {
  const login = account.login
  return {
    login,
    id: account.id,
    node_id: `U_${syntheticSha('node', login).slice(0, 16)}`,
    type: account.type,
    name: account.name ?? null,
    html_url: `${WEB}/${login}`,
    url: `${API}/users/${login}`,
    repos_url: `${API}/users/${login}/repos`,
    site_admin: false,
  }
}

function userRef(login, accounts) {
  const account = findAccount(login, accounts) ?? { login, type: 'User', id: stableInt('user', login) }
  return { login: account.login, id: account.id, type: account.type, html_url: `${WEB}/${account.login}` }
}

/**
 * @param {string} seed
 * @param {{ repositories?: object[], accounts?: object[] }} [catalog]
 */
export function buildWorld(seed, catalog = {}) {
  const accounts = catalog.accounts ?? ACCOUNTS
  const repositories = catalog.repositories ?? REPOSITORIES
  const repos = new Map()
  for (const def of repositories) {
    const built = buildRepo(seed, def, accounts)
    repos.set(built.key, built)
  }
  return Object.freeze({ seed, accounts, repos })
}

export function repoKey(owner, name) {
  return `${String(owner).toLowerCase()}/${String(name).toLowerCase()}`
}

function buildRepo(seed, def, accounts) {
  const fullName = `${def.owner}/${def.name}`
  const rng = createRng(`${seed}|${fullName}`)
  const id = 700000000 + (stableInt('repo', fullName) % 99999999)
  const ownerAccount = findAccount(def.owner, accounts) ?? { login: def.owner, type: 'User', id: stableInt('owner', def.owner) }
  const commits = new Map()
  const branches = new Map()

  if (!def.empty) buildHistory({ seed, def, rng, commits, branches, accounts })

  const files = def.empty ? new Map() : buildFiles(def)
  const treeSha = files.size ? syntheticSha(seed, fullName, 'tree', [...files.keys()].join(',')) : null
  const defaultHead = branches.get(def.defaultBranch)?.sha ?? null
  const ctx = { seed, def, fullName, rng, accounts, commits, branches, files, defaultHead, treeSha }
  const { pulls, issues } = def.empty ? { pulls: [], issues: [] } : buildPullsAndIssues(ctx)
  for (const commit of commits.values()) commit.commit.tree = { sha: treeSha, url: `${API}/repos/${fullName}/git/trees/${treeSha}` }

  const pushedAt = defaultHead ? commits.get(defaultHead).commit.committer.date : (def.headDate ?? '2026-01-01T00:00:00Z')
  const createdAt = hoursBefore(pushedAt, 24 * (30 + rng.int(0, 300)))
  const tags = def.empty ? [] : buildTags(ctx)
  const releases = buildReleases(ctx, tags)
  const workflows = buildWorkflows(ctx, createdAt)
  const { runs, jobs, artifacts } = buildRuns(ctx, workflows)
  const languages = buildLanguages(ctx)
  const topics = buildTopics(def)
  const contributors = buildContributors(ctx)
  const labels = LABELS.map(([name, color, description], i) => ({
    id: stableInt('label', fullName, name),
    node_id: `LA_${syntheticSha('label', fullName, name).slice(0, 16)}`,
    url: `${API}/repos/${fullName}/labels/${encodeURIComponent(name)}`,
    name,
    color,
    description,
    default: i < 3,
  }))
  const milestones = buildMilestones(ctx)

  const json = {
    id,
    node_id: `R_${syntheticSha('node', fullName).slice(0, 16)}`,
    name: def.name,
    full_name: fullName,
    private: def.private === true,
    visibility: def.private === true ? 'private' : 'public',
    owner: userRef(ownerAccount.login, accounts),
    html_url: `${WEB}/${fullName}`,
    description: def.description ?? null,
    fork: def.fork === true,
    url: `${API}/repos/${fullName}`,
    default_branch: def.defaultBranch,
    archived: def.archived === true,
    disabled: false,
    language: def.language ?? null,
    topics,
    created_at: createdAt,
    updated_at: pushedAt,
    pushed_at: pushedAt,
    size: files.size ? 40 + files.size * 3 : 0,
    stargazers_count: rng.int(0, 5),
    watchers_count: rng.int(0, 5),
    forks_count: def.fork ? 0 : rng.int(0, 2),
    open_issues_count: [...pulls, ...issues].filter((x) => x.state === 'open').length,
    has_issues: true,
    has_wiki: false,
    is_template: false,
  }
  if (def.parent) json.parent = { full_name: def.parent, html_url: `${WEB}/${def.parent}` }

  return {
    key: repoKey(def.owner, def.name),
    def,
    fullName,
    json,
    commits,
    branches,
    files,
    treeSha,
    pulls,
    issues,
    tags,
    releases,
    workflows,
    runs,
    jobs,
    artifacts,
    languages,
    topics,
    contributors,
    labels,
    milestones,
  }
}

function commitJson({ fullName, sha, parents, author, date, message, accounts }) {
  const person = { name: author, date }
  return {
    sha,
    node_id: `C_${sha.slice(0, 16)}`,
    commit: { author: person, committer: { ...person }, message, tree: null, comment_count: 0, verification: { verified: false, reason: 'unsigned' } },
    author: userRef(author, accounts),
    committer: userRef(author, accounts),
    parents: parents.map((p) => ({ sha: p, url: `${API}/repos/${fullName}/commits/${p}` })),
    url: `${API}/repos/${fullName}/commits/${sha}`,
    html_url: `${WEB}/${fullName}/commit/${sha}`,
  }
}

function buildHistory({ seed, def, rng, commits, branches, accounts }) {
  const fullName = `${def.owner}/${def.name}`
  if (fullName === FRAME9) {
    const oldestReal = FRAME9_COMMITS[FRAME9_COMMITS.length - 1]
    const ancestors = syntheticChain({ seed, fullName, label: 'pre-934bb56', length: 24, headDate: hoursBefore(oldestReal.date, 30), rng, accounts })
    for (const c of ancestors) commits.set(c.sha, c)
    for (const real of [...FRAME9_COMMITS].reverse()) {
      const parents = real.parents.length ? real.parents : [ancestors[0].sha]
      commits.set(real.sha, commitJson({ fullName, sha: real.sha, parents, author: real.author, date: real.date, message: real.message, accounts }))
    }
    for (const b of def.branches) branches.set(b.name, { name: b.name, sha: b.head, protected: b.protected })
    return
  }
  for (const b of def.branches) {
    const head = b.head ?? syntheticSha(seed, fullName, 'head', b.name)
    const length = def.historyLength ?? 6 + rng.int(0, 14)
    const chain = syntheticChain({ seed, fullName, label: b.name, length, headDate: def.headDate ?? '2026-06-01T00:00:00Z', rng, accounts, headSha: head, headPull: def.headPull })
    for (const c of chain) commits.set(c.sha, c)
    branches.set(b.name, { name: b.name, sha: head, protected: b.protected })
  }
}

/** Builds `length` linear synthetic commits; returns them newest first. */
function syntheticChain({ seed, fullName, label, length, headDate, rng, accounts, headSha = null, headPull = null }) {
  const shas = []
  for (let i = 0; i < length; i += 1) shas.push(i === 0 && headSha ? headSha : syntheticSha(seed, fullName, label, i))
  const out = []
  let date = headDate
  for (let i = 0; i < length; i += 1) {
    const parents = i + 1 < length ? [shas[i + 1]] : []
    let message = rng.pick(COMMIT_SUBJECTS)
    if (i === 0 && headPull) message = `${message} (#${headPull})`
    if (i === length - 1) message = 'Initial commit'
    out.push(commitJson({ fullName, sha: shas[i], parents, author: USER_LOGIN, date, message, accounts }))
    date = hoursBefore(date, rng.int(6, 72))
  }
  return out
}

function buildFiles(def) {
  const files = new Map()
  const add = (path, content) => files.set(path, { path, content, sha: gitBlobSha(content), size: Buffer.byteLength(content, 'utf8') })
  add('README.md', `# ${def.name}\n\n${def.description ?? 'No description.'}\n\nThis README is fixture content served by the nx-bridge fake GitHub server.\n`)
  if (def.language === 'TypeScript') {
    add('src/index.ts', `export const name = ${JSON.stringify(def.name)}\n`)
    add('docs/README.md', `# ${def.name} docs\n\nFixture documentation directory.\n`)
    add('tsconfig.json', '{\n  "compilerOptions": { "strict": true }\n}\n')
  }
  for (const wf of def.workflows) {
    add(`.github/workflows/${wf}`, `name: ${wf.replace(/\.ya?ml$/, '')}\non: [push, pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v7\n`)
  }
  return files
}

/** First-parent history from `headSha`, newest first. */
export function branchHistory(commits, headSha, limit = 500) {
  const out = []
  const seen = new Set()
  let cursor = headSha
  while (cursor && commits.has(cursor) && !seen.has(cursor) && out.length < limit) {
    seen.add(cursor)
    out.push(cursor)
    cursor = commits.get(cursor).parents[0]?.sha ?? null
  }
  return out
}

/** Deterministic list of changed files for a commit. */
export function filesForCommit(ctx, sha) {
  const paths = [...ctx.files.keys()]
  if (!paths.length) return []
  const rng = createRng(`${ctx.seed}|${ctx.fullName}|files|${sha}`)
  const count = Math.min(paths.length, rng.int(1, 3))
  const chosen = new Set()
  while (chosen.size < count) chosen.add(rng.pick(paths))
  return [...chosen].sort().map((filename) => {
    const additions = rng.int(1, 40)
    const deletions = rng.int(0, 20)
    return {
      sha: ctx.files.get(filename).sha,
      filename,
      status: 'modified',
      additions,
      deletions,
      changes: additions + deletions,
      blob_url: `${WEB}/${ctx.fullName}/blob/${sha}/${filename}`,
      patch: `@@ -1,${deletions} +1,${additions} @@`,
    }
  })
}

function pullJson(ctx, { number, title, state, author, baseRef, headRef, headSha, createdAt, mergedAt, closedAt, mergeSha, draft = false, body }) {
  const baseSha = ctx.branches.get(baseRef)?.sha ?? ctx.defaultHead
  return {
    url: `${API}/repos/${ctx.fullName}/pulls/${number}`,
    id: 2_000_000_000 + (stableInt('pull', ctx.fullName, number) % 99_999_999),
    node_id: `PR_${syntheticSha('pr', ctx.fullName, number).slice(0, 16)}`,
    html_url: `${WEB}/${ctx.fullName}/pull/${number}`,
    number,
    state,
    locked: false,
    title,
    user: userRef(author, ctx.accounts),
    body: body ?? null,
    labels: [],
    created_at: createdAt,
    updated_at: closedAt ?? createdAt,
    closed_at: closedAt ?? null,
    merged_at: mergedAt ?? null,
    merge_commit_sha: mergeSha ?? null,
    draft,
    head: { label: `${ctx.def.owner}:${headRef}`, ref: headRef, sha: headSha, repo: { full_name: ctx.fullName } },
    base: { label: `${ctx.def.owner}:${baseRef}`, ref: baseRef, sha: baseSha, repo: { full_name: ctx.fullName } },
    author_association: 'OWNER',
  }
}

function buildPullsAndIssues(ctx) {
  const { def, rng, commits } = ctx
  const pulls = []
  const issues = []
  const isFrame9 = ctx.fullName === FRAME9
  const highest = isFrame9 ? 54 : (def.headPull ?? 0) + rng.int(2, 6)
  const realByPull = new Map(isFrame9 ? FRAME9_COMMITS.map((c) => [c.pull, c]) : [])
  const defaultHistory = ctx.defaultHead ? branchHistory(commits, ctx.defaultHead) : []
  for (let number = 1; number <= highest; number += 1) {
    const anchor = defaultHistory[Math.min(defaultHistory.length - 1, Math.max(0, highest - number))]
    const anchorDate = anchor ? commits.get(anchor).commit.committer.date : '2026-01-01T00:00:00Z'
    const real = realByPull.get(number)
    if (real) {
      const baseRef = real.branch ?? def.defaultBranch
      pulls.push(
        pullJson(ctx, {
          number,
          title: real.message.replace(/\s*\(#\d+\)$/, ''),
          state: 'closed',
          author: real.author,
          baseRef,
          headRef: real.author === 'dependabot[bot]' ? `dependabot/github_actions/${baseRef}/actions/checkout-7` : `pr-${number}`,
          headSha: syntheticSha(ctx.seed, ctx.fullName, 'pr-head', number),
          createdAt: hoursBefore(real.date, 2),
          mergedAt: real.date,
          closedAt: real.date,
          mergeSha: real.sha,
          body: 'Fixture pull request mirroring a surveyed FRAME.9 commit.',
        }),
      )
      continue
    }
    const open = isFrame9 ? def.openPulls.includes(number) : number > highest - 2
    const isPull = isFrame9 ? def.openPulls.includes(number) || rng.chance(0.5) : number === def.headPull || rng.chance(0.55)
    if (isPull) {
      const baseRef = isFrame9 && open ? def.workBranch : def.defaultBranch
      const closedAt = open ? null : minutesAfter(anchorDate, 30)
      const merged = !open && (number === def.headPull || rng.chance(0.7))
      let mergeSha = null
      if (merged) mergeSha = number === def.headPull ? ctx.defaultHead : syntheticSha(ctx.seed, ctx.fullName, 'merge', number)
      pulls.push(
        pullJson(ctx, {
          number,
          title: isFrame9 && open ? `BUILD-25K fixture pull #${number}` : `Fixture pull #${number}: ${rng.pick(COMMIT_SUBJECTS)}`,
          state: open ? 'open' : 'closed',
          author: USER_LOGIN,
          baseRef,
          headRef: isFrame9 && open ? `build-25k/fixture-${number}` : `fixture/pr-${number}`,
          headSha: syntheticSha(ctx.seed, ctx.fullName, 'pr-head', number),
          createdAt: hoursBefore(anchorDate, 3),
          mergedAt: merged ? closedAt : null,
          closedAt,
          mergeSha,
          draft: open && rng.chance(0.2),
          body: 'Synthetic fixture pull request.',
        }),
      )
    } else {
      const closed = !open && rng.chance(0.6)
      issues.push({
        url: `${API}/repos/${ctx.fullName}/issues/${number}`,
        id: 3_000_000_000 + (stableInt('issue', ctx.fullName, number) % 99_999_999),
        node_id: `I_${syntheticSha('issue', ctx.fullName, number).slice(0, 16)}`,
        html_url: `${WEB}/${ctx.fullName}/issues/${number}`,
        number,
        title: `Fixture issue #${number}`,
        state: closed ? 'closed' : 'open',
        user: userRef(USER_LOGIN, ctx.accounts),
        labels: [{ name: LABELS[number % LABELS.length][0] }],
        comments: 0,
        created_at: hoursBefore(anchorDate, 5),
        updated_at: anchorDate,
        closed_at: closed ? anchorDate : null,
        body: 'Synthetic fixture issue.',
        author_association: 'OWNER',
      })
    }
  }
  for (const pull of pulls) attachPullDetails(ctx, pull)
  for (const issue of issues) attachComments(ctx, issue)
  return { pulls, issues }
}

function hidden(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: false })
}

function attachPullDetails(ctx, pull) {
  const rng = createRng(`${ctx.seed}|${ctx.fullName}|pull|${pull.number}`)
  const count = rng.int(1, 3)
  const list = []
  let parent = pull.base.sha
  for (let i = 0; i < count; i += 1) {
    const sha = i === count - 1 ? pull.head.sha : syntheticSha(ctx.seed, ctx.fullName, 'pr-commit', pull.number, i)
    const date = minutesAfter(pull.created_at, -10 * (count - i))
    const commit = commitJson({ fullName: ctx.fullName, sha, parents: parent ? [parent] : [], author: pull.user.login, date, message: `${pull.title} (part ${i + 1}/${count})`, accounts: ctx.accounts })
    if (!ctx.commits.has(sha)) ctx.commits.set(sha, commit)
    list.push(sha)
    parent = sha
  }
  const files = filesForCommit(ctx, pull.head.sha)
  hidden(pull, '_commits', list)
  hidden(pull, '_files', files)
  const reviews = []
  if (pull.state === 'closed' || rng.chance(0.5)) {
    const reviewId = stableInt('review', ctx.fullName, pull.number, 1)
    reviews.push({
      id: reviewId,
      node_id: `PRR_${syntheticSha('review', ctx.fullName, pull.number).slice(0, 16)}`,
      user: userRef(USER_LOGIN, ctx.accounts),
      body: '',
      state: pull.merged_at ? 'APPROVED' : 'COMMENTED',
      submitted_at: pull.closed_at ?? pull.created_at,
      commit_id: pull.head.sha,
      html_url: `${pull.html_url}#pullrequestreview-${reviewId}`,
    })
  }
  hidden(pull, '_reviews', reviews)
  hidden(
    pull,
    '_reviewComments',
    files.slice(0, rng.int(0, 2)).map((file, i) => ({
      id: stableInt('rc', ctx.fullName, pull.number, i),
      path: file.filename,
      position: 1,
      body: `Fixture review note on ${file.filename}`,
      user: userRef(USER_LOGIN, ctx.accounts),
      commit_id: pull.head.sha,
      created_at: pull.created_at,
      updated_at: pull.created_at,
    })),
  )
  const conversation = []
  const commentCount = rng.int(0, 2)
  for (let i = 0; i < commentCount; i += 1) conversation.push(commentJson(ctx, pull.number, i, pull.created_at))
  hidden(pull, '_comments', conversation)
}

function commentJson(ctx, number, i, createdAt) {
  const id = stableInt('comment', ctx.fullName, number, i)
  return {
    id,
    node_id: `IC_${syntheticSha('comment', ctx.fullName, number, i).slice(0, 16)}`,
    html_url: `${WEB}/${ctx.fullName}/issues/${number}#issuecomment-${id}`,
    body: `Fixture comment ${i + 1} on #${number}`,
    user: userRef(USER_LOGIN, ctx.accounts),
    created_at: minutesAfter(createdAt, 15 * (i + 1)),
    updated_at: minutesAfter(createdAt, 15 * (i + 1)),
    author_association: 'OWNER',
  }
}

function attachComments(ctx, issue) {
  const rng = createRng(`${ctx.seed}|${ctx.fullName}|issue|${issue.number}`)
  const count = rng.int(0, 3)
  const list = []
  for (let i = 0; i < count; i += 1) list.push(commentJson(ctx, issue.number, i, issue.created_at))
  issue.comments = list.length
  hidden(issue, '_comments', list)
}

function buildTags(ctx) {
  const history = ctx.defaultHead ? branchHistory(ctx.commits, ctx.defaultHead) : []
  if (history.length < 4) return []
  const tags = []
  const count = Math.min(3, Math.floor(history.length / 4))
  for (let i = 0; i < count; i += 1) {
    const sha = history[history.length - 1 - (i + 1) * 3]
    const name = `v0.${i + 1}.0`
    tags.push({ name, sha, annotatedSha: syntheticSha(ctx.seed, ctx.fullName, 'tag', name) })
  }
  return tags.reverse()
}

function buildReleases(ctx, tags) {
  return tags.map((tag, i) => {
    const date = ctx.commits.get(tag.sha).commit.committer.date
    const id = 100_000_000 + (stableInt('release', ctx.fullName, tag.name) % 9_999_999)
    return {
      url: `${API}/repos/${ctx.fullName}/releases/${id}`,
      html_url: `${WEB}/${ctx.fullName}/releases/tag/${tag.name}`,
      id,
      node_id: `RE_${syntheticSha('release', ctx.fullName, tag.name).slice(0, 16)}`,
      tag_name: tag.name,
      target_commitish: tag.sha,
      name: `Fixture release ${tag.name}`,
      draft: false,
      prerelease: i === 0 && tags.length > 2,
      created_at: date,
      published_at: minutesAfter(date, 20),
      author: userRef(USER_LOGIN, ctx.accounts),
      assets: [],
      body: 'Synthetic fixture release.',
    }
  })
}

function buildWorkflows(ctx, createdAt) {
  return ctx.def.workflows.map((file) => {
    const id = 90_000_000 + (stableInt('workflow', ctx.fullName, file) % 9_999_999)
    return {
      id,
      node_id: `W_${syntheticSha('wf', ctx.fullName, file).slice(0, 16)}`,
      name: file.replace(/\.ya?ml$/, ''),
      path: `.github/workflows/${file}`,
      file,
      state: 'active',
      created_at: createdAt,
      updated_at: createdAt,
      url: `${API}/repos/${ctx.fullName}/actions/workflows/${id}`,
      html_url: `${WEB}/${ctx.fullName}/blob/${ctx.def.defaultBranch}/.github/workflows/${file}`,
      badge_url: `${WEB}/${ctx.fullName}/workflows/${encodeURIComponent(file)}/badge.svg`,
    }
  })
}

function jobFor(ctx, { runId, sha, branch, wf, created, failed, failAt }) {
  let reached = false
  const steps = STEP_NAMES.map((name, i) => {
    let conclusion = 'success'
    if (failAt && reached) conclusion = name === 'Complete job' ? 'success' : 'skipped'
    if (name === failAt) {
      conclusion = 'failure'
      reached = true
    }
    return { name, number: i + 1, status: 'completed', conclusion, started_at: minutesAfter(created, i * 0.25), completed_at: minutesAfter(created, i * 0.25 + 0.2) }
  })
  const jobId = runId * 10 + 1
  return {
    id: jobId,
    run_id: runId,
    run_attempt: 1,
    node_id: `CR_${syntheticSha('job', jobId).slice(0, 16)}`,
    head_sha: sha,
    head_branch: branch,
    name: 'build',
    workflow_name: wf.name,
    status: 'completed',
    conclusion: failed ? 'failure' : 'success',
    started_at: created,
    completed_at: minutesAfter(created, 3),
    steps,
    labels: ['ubuntu-latest'],
    url: `${API}/repos/${ctx.fullName}/actions/jobs/${jobId}`,
    html_url: `${WEB}/${ctx.fullName}/actions/runs/${runId}/job/${jobId}`,
  }
}

function buildRuns(ctx, workflows) {
  const runs = []
  const jobs = new Map()
  const artifacts = []
  let runNumber = 0
  for (const wf of workflows) {
    for (const branch of ctx.branches.values()) {
      const history = branchHistory(ctx.commits, branch.sha).slice(0, 3)
      for (const sha of [...history].reverse()) {
        runNumber += 1
        const commit = ctx.commits.get(sha)
        const created = minutesAfter(commit.commit.committer.date, 1)
        // FRAME.9 Forge.-9 CI is known to fail at `npm ci` (BUILD-NX-COMMAND.md §6).
        const knownRed = ctx.fullName === FRAME9 && branch.name === 'Forge.-9' && wf.file === 'ci.yml'
        const failed = knownRed || ctx.rng.chance(0.15)
        const id = 40_000_000_000 + (stableInt('run', ctx.fullName, wf.file, branch.name, sha) % 999_999_999)
        runs.push({
          id,
          name: wf.name,
          node_id: `WFR_${syntheticSha('run', id).slice(0, 16)}`,
          head_branch: branch.name,
          head_sha: sha,
          path: wf.path,
          run_number: runNumber,
          run_attempt: 1,
          event: 'push',
          status: 'completed',
          conclusion: failed ? 'failure' : 'success',
          workflow_id: wf.id,
          url: `${API}/repos/${ctx.fullName}/actions/runs/${id}`,
          html_url: `${WEB}/${ctx.fullName}/actions/runs/${id}`,
          created_at: created,
          updated_at: minutesAfter(created, 4),
          run_started_at: created,
          actor: userRef(commit.author.login, ctx.accounts),
          head_commit: { id: sha, message: commit.commit.message, timestamp: commit.commit.committer.date },
          repository: { full_name: ctx.fullName },
        })
        const failAt = failed ? (knownRed ? 'npm ci' : ctx.rng.pick(['npm ci', 'Typecheck', 'Test', 'Build'])) : null
        jobs.set(id, [jobFor(ctx, { runId: id, sha, branch: branch.name, wf, created, failed, failAt })])
        if (!failed && branch.name === ctx.def.defaultBranch) {
          const artifactId = 3_000_000_000 + (stableInt('artifact', id) % 999_999_999)
          artifacts.push({
            id: artifactId,
            node_id: `AR_${syntheticSha('artifact', artifactId).slice(0, 16)}`,
            name: 'build-output',
            size_in_bytes: 10_000 + (stableInt('size', artifactId) % 90_000),
            url: `${API}/repos/${ctx.fullName}/actions/artifacts/${artifactId}`,
            archive_download_url: `${API}/repos/${ctx.fullName}/actions/artifacts/${artifactId}/zip`,
            expired: false,
            created_at: minutesAfter(created, 3),
            expires_at: minutesAfter(created, 3 + 90 * 24 * 60),
            updated_at: minutesAfter(created, 3),
            workflow_run: { id, head_branch: branch.name, head_sha: sha },
          })
        }
      }
    }
  }
  runs.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
  artifacts.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
  return { runs, jobs, artifacts }
}

function buildLanguages(ctx) {
  if (!ctx.def.language) return {}
  const base = 20_000 + ctx.rng.int(0, 400_000)
  return { TypeScript: base, JavaScript: Math.floor(base / (3 + ctx.rng.int(0, 5))), CSS: ctx.rng.int(500, 9000) }
}

function buildTopics(def) {
  const tokens = def.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && t !== 'official' && t !== 'corporation' && t !== 'software')
  return [...new Set([...tokens, 'nx-fixture'])].slice(0, 6)
}

function buildContributors(ctx) {
  const counts = new Map()
  for (const commit of ctx.commits.values()) {
    const login = commit.author?.login
    if (login) counts.set(login, (counts.get(login) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([login, contributions]) => ({ ...userRef(login, ctx.accounts), contributions }))
}

function buildMilestones(ctx) {
  const count = ctx.def.empty ? 0 : ctx.rng.int(0, 2)
  const out = []
  for (let i = 1; i <= count; i += 1) {
    out.push({
      id: stableInt('milestone', ctx.fullName, i),
      number: i,
      title: `Fixture milestone ${i}`,
      state: i === count ? 'open' : 'closed',
      open_issues: i === count ? 1 : 0,
      closed_issues: i,
      due_on: null,
      html_url: `${WEB}/${ctx.fullName}/milestone/${i}`,
    })
  }
  return out
}

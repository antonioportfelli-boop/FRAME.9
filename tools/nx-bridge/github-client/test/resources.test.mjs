import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { decodeFileContent, summariseDirectory } from '../src/content.mjs'
import { FORGE9_SHA, FRAME9, FRAME9_MAIN_SHA, ORG, USER, assertEnvelopeShape, setup } from './helpers.mjs'

const STEEL = Object.freeze({ owner: ORG, repo: 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-' })

describe('repos', () => {
  test('repos.get returns FRAME.9 metadata with default branch main', async () => {
    const { gh } = setup()
    const res = await gh.repos.get(FRAME9)
    assertEnvelopeShape(assert, res)
    assert.equal(res.status, 'ok')
    assert.equal(res.reason, 'ok')
    assert.equal(res.output.endpoint, 'repos.get')
    assert.equal(res.output.httpStatus, 200)
    assert.equal(res.output.data.full_name, `${USER}/FRAME.9`)
    assert.equal(res.output.data.default_branch, 'main')
    assert.equal(res.receipt.repo, `${USER}/FRAME.9`)
    assert.equal(res.receipt.source, 'github')
  })

  test('repos.listForUser and listForOrg cover both catalog owners', async () => {
    const { gh } = setup()
    const user = await gh.repos.listForUser({ username: USER, per_page: 100 })
    const org = await gh.repos.listForOrg({ org: ORG, per_page: 100 })
    assert.equal(user.status, 'ok')
    assert.equal(org.status, 'ok')
    const userNames = user.output.data.map((r) => r.name)
    const orgNames = org.output.data.map((r) => r.name)
    for (const name of ['FRAME.9', 'KRATT-PRIME', 'Frame-3.9-Main-Hub', 'forbidden-ai-setup', 'jubilant-space-meme']) assert.ok(userNames.includes(name), name)
    for (const name of ['STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-', 'STEEL-AURA-ULTIMA', 'APEX-OFFER-DESK', 'KRATT-PRIME']) assert.ok(orgNames.includes(name), name)
    assert.deepEqual([...userNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())), userNames, 'full_name ascending by default')
  })

  test('repos.listForOrg on a user login is a 404 reject', async () => {
    const { gh } = setup()
    const res = await gh.repos.listForOrg({ org: USER })
    assert.equal(res.status, 'reject')
    assert.equal(res.reason, 'http_404')
    assert.equal(res.receipt.payloadRedacted.error.httpStatus, 404)
  })

  test('languages, topics and contributors', async () => {
    const { gh } = setup()
    const langs = await gh.repos.listLanguages(STEEL)
    assert.equal(langs.status, 'ok')
    assert.ok(langs.output.data.TypeScript > 0)
    const topics = await gh.repos.getAllTopics(FRAME9)
    assert.equal(topics.status, 'ok')
    assert.ok(Array.isArray(topics.output.data.names))
    assert.ok(topics.output.data.names.includes('nx-fixture'))
    const contributors = await gh.repos.listContributors(FRAME9)
    assert.equal(contributors.status, 'ok')
    const logins = contributors.output.data.map((c) => c.login)
    assert.ok(logins.includes(USER))
    assert.ok(logins.includes('dependabot[bot]'))
  })

  test('releases list, latest and by id', async () => {
    const { gh } = setup()
    const list = await gh.repos.listReleases(FRAME9)
    assert.equal(list.status, 'ok')
    assert.ok(list.output.data.length >= 1)
    const byId = await gh.repos.getRelease({ ...FRAME9, release_id: list.output.data[0].id })
    assert.equal(byId.output.data.tag_name, list.output.data[0].tag_name)
    const latest = await gh.repos.getLatestRelease(FRAME9)
    assert.equal(latest.status, 'ok')
    assert.equal(latest.output.data.prerelease, false)
  })
})

describe('orgs and users', () => {
  test('orgs.get, listForUser and public members', async () => {
    const { gh } = setup()
    const org = await gh.orgs.get({ org: ORG })
    assert.equal(org.status, 'ok')
    assert.equal(org.output.data.login, ORG)
    const memberships = await gh.orgs.listForUser({ username: USER })
    assert.deepEqual(memberships.output.data.map((o) => o.login), [ORG])
    const members = await gh.orgs.listPublicMembers({ org: ORG })
    assert.deepEqual(members.output.data.map((m) => m.login), [USER])
  })

  test('users.getByUsername works anonymously; getAuthenticated needs a token', async () => {
    const anon = setup()
    const profile = await anon.gh.users.getByUsername({ username: USER })
    assert.equal(profile.output.data.login, USER)
    const me = await anon.gh.users.getAuthenticated()
    assert.equal(me.status, 'fail_closed')
    assert.equal(me.reason, 'missing_token')
    assert.equal(anon.server.calls().filter((c) => c.path === '/user').length, 0, 'transport not called')

    const authed = setup({ token: true })
    const me2 = await authed.gh.users.getAuthenticated()
    assert.equal(me2.status, 'ok')
    assert.equal(me2.output.data.login, USER)
    const orgs = await authed.gh.orgs.listForAuthenticatedUser()
    assert.deepEqual(orgs.output.data.map((o) => o.login), [ORG])
    const mine = await authed.gh.repos.listForAuthenticatedUser({ per_page: 100 })
    assert.equal(mine.status, 'ok')
    assert.ok(mine.output.data.length >= 13)
  })
})

describe('branches, commits, compare', () => {
  test('branches.list and branches.get for Forge.-9', async () => {
    const { gh } = setup()
    const list = await gh.branches.list(FRAME9)
    assert.deepEqual(list.output.data.map((b) => b.name), ['Forge.-9', 'main'])
    const forge = await gh.branches.get({ ...FRAME9, branch: 'Forge.-9' })
    assert.equal(forge.output.data.commit.sha, FORGE9_SHA)
    assert.equal(forge.receipt.ref, 'refs/heads/Forge.-9')
    const main = await gh.repos.getBranch({ ...FRAME9, branch: 'main' })
    assert.equal(main.output.data.commit.sha, FRAME9_MAIN_SHA)
    assert.equal(main.output.data.protected, true)
  })

  test('commits.list follows the requested branch and filters by author', async () => {
    const { gh } = setup()
    const forge = await gh.commits.list({ ...FRAME9, sha: 'Forge.-9', per_page: 3 })
    assert.deepEqual(
      forge.output.data.map((c) => c.sha),
      [FORGE9_SHA, 'cbbd07386629fed7f3f47b4ecc51051800082488', '934bb5645f8d45ab35359c94c4a251b8cacc8647'],
    )
    const bot = await gh.commits.list({ ...FRAME9, sha: 'Forge.-9', author: 'dependabot[bot]' })
    assert.deepEqual(bot.output.data.map((c) => c.sha), [FORGE9_SHA])
  })

  test('commits.get returns stats and files; accept sha returns text', async () => {
    const { gh } = setup()
    const full = await gh.commits.get({ ...FRAME9, ref: FORGE9_SHA })
    assert.equal(full.output.data.commit.message, 'ci: bump actions/checkout from 4 to 7 (#43)')
    assert.ok(full.output.data.files.length >= 1)
    assert.equal(full.output.data.stats.total, full.output.data.stats.additions + full.output.data.stats.deletions)
    const sha = await gh.repos.getCommit({ ...FRAME9, ref: 'Forge.-9', accept: 'sha' })
    assert.equal(sha.status, 'ok')
    assert.equal(sha.output.data, FORGE9_SHA)
  })

  test('commit status, statuses and check runs reflect the red Forge.-9 CI fixture', async () => {
    const { gh } = setup()
    const combined = await gh.commits.getCombinedStatus({ ...FRAME9, ref: 'Forge.-9' })
    assert.equal(combined.output.data.state, 'failure')
    const statuses = await gh.commits.listStatuses({ ...FRAME9, ref: FORGE9_SHA })
    assert.ok(statuses.output.data.some((s) => s.context === 'ci/ci' && s.state === 'failure'))
    const checks = await gh.checks.listForRef({ ...FRAME9, ref: FORGE9_SHA })
    assert.ok(checks.output.data.total_count >= 1)
    assert.ok(checks.output.data.check_runs.every((c) => c.head_sha === FORGE9_SHA))
  })

  test('compare.commits main...Forge.-9 is diverged 2 ahead / 1 behind', async () => {
    const { gh } = setup()
    const res = await gh.compare.commits({ ...FRAME9, base: 'main', head: 'Forge.-9' })
    assert.equal(res.status, 'ok')
    assert.equal(res.output.data.status, 'diverged')
    assert.equal(res.output.data.ahead_by, 2)
    assert.equal(res.output.data.behind_by, 1)
    assert.equal(res.output.data.merge_base_commit.sha, '934bb5645f8d45ab35359c94c4a251b8cacc8647')
    assert.deepEqual(res.output.data.commits.map((c) => c.sha), ['cbbd07386629fed7f3f47b4ecc51051800082488', FORGE9_SHA])
    assert.equal(res.receipt.ref, 'refs/heads/Forge.-9')
    const same = await gh.repos.compareCommits({ ...FRAME9, base: 'Forge.-9', head: 'Forge.-9' })
    assert.equal(same.output.data.status, 'identical')
  })
})

describe('contents, git, tags', () => {
  test('contents.get lists the root and decodes a file', async () => {
    const { gh } = setup()
    const root = await gh.contents.get({ ...FRAME9 })
    assert.equal(root.status, 'ok')
    const summary = summariseDirectory(root.output.data)
    assert.ok(summary.names.includes('README.md'))
    assert.ok(summary.dir >= 1)
    const wf = await gh.contents.get({ ...FRAME9, path: '.github/workflows/ci.yml', ref: 'Forge.-9' })
    const decoded = decodeFileContent(wf.output.data)
    assert.equal(decoded.ok, true)
    assert.match(decoded.text, /actions\/checkout@v7/)
  })

  test('contents.getReadme (json and raw) and getReadmeInDirectory', async () => {
    const { gh } = setup()
    const readme = await gh.repos.getReadme(STEEL)
    assert.equal(decodeFileContent(readme.output.data).ok, true)
    const raw = await gh.contents.getReadme({ ...STEEL, accept: 'raw' })
    assert.match(raw.output.data, /^# STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-/)
    const docs = await gh.contents.getReadmeInDirectory({ ...STEEL, dir: 'docs' })
    assert.equal(docs.output.data.path, 'docs/README.md')
  })

  test('contents with an unknown ref is a 404 reject', async () => {
    const { gh } = setup()
    const res = await gh.contents.get({ ...FRAME9, path: 'README.md', ref: 'no-such-branch' })
    assert.equal(res.reason, 'http_404')
    assert.match(res.receipt.payloadRedacted.error.github.message, /No commit found/)
  })

  test('git refs, matching refs, commit, tag and tree objects', async () => {
    const { gh } = setup()
    const ref = await gh.git.getRef({ ...FRAME9, ref: 'heads/Forge.-9' })
    assert.equal(ref.output.data.object.sha, FORGE9_SHA)
    const heads = await gh.git.listMatchingRefs({ ...FRAME9, ref: 'heads' })
    assert.deepEqual(heads.output.data.map((r) => r.ref), ['refs/heads/Forge.-9', 'refs/heads/main'])
    const commit = await gh.git.getCommit({ ...FRAME9, commit_sha: FORGE9_SHA })
    assert.equal(commit.output.data.parents[0].sha, 'cbbd07386629fed7f3f47b4ecc51051800082488')
    const tags = await gh.tags.list(FRAME9)
    assert.ok(tags.output.data.length >= 1)
    const tagRef = await gh.git.getRef({ ...FRAME9, ref: `tags/${tags.output.data[0].name}` })
    const tag = await gh.git.getTag({ ...FRAME9, tag_sha: tagRef.output.data.object.sha })
    assert.equal(tag.output.data.object.sha, tags.output.data[0].commit.sha)
    const tree = await gh.git.getTree({ ...FRAME9, tree_sha: 'Forge.-9', recursive: true })
    assert.ok(tree.output.data.tree.some((e) => e.path === '.github/workflows/ci.yml' && e.type === 'blob'))
    const shallow = await gh.git.getTree({ ...FRAME9, tree_sha: 'main' })
    assert.ok(shallow.output.data.tree.every((e) => !e.path.includes('/')))
  })
})

describe('pulls and issues', () => {
  test('pulls.list defaults to open and filters by base Forge.-9', async () => {
    const { gh } = setup()
    const open = await gh.pulls.list({ ...FRAME9, base: 'Forge.-9' })
    assert.deepEqual(open.output.data.map((p) => p.number), [54, 53, 52, 51, 50, 49])
    assert.ok(open.output.data.every((p) => p.base.ref === 'Forge.-9' && p.state === 'open'))
    const closed = await gh.pulls.list({ ...FRAME9, state: 'closed', per_page: 100 })
    assert.ok(closed.output.data.some((p) => p.number === 43 && p.merge_commit_sha === FORGE9_SHA))
  })

  test('pulls.get, listFiles, listCommits, listReviews, listReviewComments', async () => {
    const { gh } = setup()
    const pr = await gh.pulls.get({ ...FRAME9, pull_number: 43 })
    assert.equal(pr.output.data.merged, true)
    assert.equal(pr.output.data.user.login, 'dependabot[bot]')
    assert.equal(pr.output.data.base.ref, 'Forge.-9')
    assert.equal(pr.receipt.type, 'github.pull_request')
    const files = await gh.pulls.listFiles({ ...FRAME9, pull_number: 52 })
    assert.equal(files.output.data.length, (await gh.pulls.get({ ...FRAME9, pull_number: 52 })).output.data.changed_files)
    const commits = await gh.pulls.listCommits({ ...FRAME9, pull_number: 52 })
    assert.ok(commits.output.data.length >= 1)
    assert.equal(commits.output.data.at(-1).sha, (await gh.pulls.get({ ...FRAME9, pull_number: 52 })).output.data.head.sha)
    const reviews = await gh.pulls.listReviews({ ...FRAME9, pull_number: 43 })
    assert.equal(reviews.output.data[0].state, 'APPROVED')
    const rc = await gh.pulls.listReviewComments({ ...FRAME9, pull_number: 43 })
    assert.equal(rc.status, 'ok')
    const diff = await gh.pulls.get({ ...FRAME9, pull_number: 43, accept: 'diff' })
    assert.match(diff.output.data, /^diff --git /)
  })

  test('issues list includes pull requests and supports label filters', async () => {
    const { gh } = setup()
    const all = await gh.issues.listForRepo({ ...FRAME9, state: 'all', per_page: 100 })
    assert.equal(all.output.data.length, 54)
    assert.ok(all.output.data.some((i) => i.pull_request))
    assert.ok(all.output.data.some((i) => !i.pull_request))
    const labelled = await gh.issues.listForRepo({ ...FRAME9, state: 'all', labels: ['ci'], per_page: 100 })
    assert.ok(labelled.output.data.length > 0)
    assert.ok(labelled.output.data.every((i) => i.labels.some((l) => l.name === 'ci')))
  })

  test('issues.get, listComments, labels and milestones', async () => {
    const { gh } = setup()
    const all = await gh.issues.listForRepo({ ...FRAME9, state: 'all', per_page: 100 })
    const plain = all.output.data.find((i) => !i.pull_request && i.comments > 0)
    const one = await gh.issues.get({ ...FRAME9, issue_number: plain.number })
    assert.equal(one.output.data.number, plain.number)
    const comments = await gh.issues.listComments({ ...FRAME9, issue_number: plain.number })
    assert.equal(comments.output.data.length, plain.comments)
    const labels = await gh.issues.listLabelsForRepo(FRAME9)
    assert.deepEqual(labels.output.data.map((l) => l.name), ['bug', 'enhancement', 'documentation', 'dependencies', 'ci'])
    const milestones = await gh.issues.listMilestones({ ...FRAME9, state: 'all' })
    assert.equal(milestones.status, 'ok')
  })
})

describe('actions and rate limit', () => {
  test('workflows list and get by file name match the FRAME.9 workflow files', async () => {
    const { gh } = setup()
    const list = await gh.actions.listRepoWorkflows(FRAME9)
    assert.equal(list.output.data.total_count, 4)
    assert.deepEqual(
      list.output.data.workflows.map((w) => w.path).sort(),
      ['.github/workflows/ci.yml', '.github/workflows/frame9-host-probe.yml', '.github/workflows/kratt-memory.yml', '.github/workflows/kratt-topology.yml'],
    )
    const ci = await gh.actions.getWorkflow({ ...FRAME9, workflow_id: 'ci.yml' })
    assert.equal(ci.output.data.name, 'ci')
    const byId = await gh.actions.getWorkflow({ ...FRAME9, workflow_id: ci.output.data.id })
    assert.equal(byId.output.data.path, '.github/workflows/ci.yml')
  })

  test('runs, jobs and artifacts metadata', async () => {
    const { gh } = setup()
    const runs = await gh.actions.listWorkflowRuns({ ...FRAME9, workflow_id: 'ci.yml', branch: 'Forge.-9' })
    assert.equal(runs.receipt.type, 'github.workflow_run')
    assert.ok(runs.output.data.workflow_runs.length >= 1)
    assert.ok(runs.output.data.workflow_runs.every((r) => r.conclusion === 'failure'))
    const run = await gh.actions.getWorkflowRun({ ...FRAME9, run_id: runs.output.data.workflow_runs[0].id })
    assert.equal(run.output.data.head_branch, 'Forge.-9')
    const jobs = await gh.actions.listJobsForWorkflowRun({ ...FRAME9, run_id: run.output.data.id })
    const failedStep = jobs.output.data.jobs[0].steps.find((s) => s.conclusion === 'failure')
    assert.equal(failedStep.name, 'npm ci')
    const job = await gh.actions.getJobForWorkflowRun({ ...FRAME9, job_id: jobs.output.data.jobs[0].id })
    assert.equal(job.output.data.run_id, run.output.data.id)
    const artifacts = await gh.actions.listArtifactsForRepo(STEEL)
    assert.ok(artifacts.output.data.total_count >= 1)
    const artifact = await gh.actions.getArtifact({ ...STEEL, artifact_id: artifacts.output.data.artifacts[0].id })
    assert.equal(artifact.output.data.name, 'build-output')
    const runArtifacts = await gh.actions.listWorkflowRunArtifacts({ ...STEEL, run_id: artifact.output.data.workflow_run.id })
    assert.ok(runArtifacts.output.data.artifacts.some((a) => a.id === artifact.output.data.id))
    const repoRuns = await gh.actions.listWorkflowRunsForRepo({ ...STEEL, status: 'success' })
    assert.ok(repoRuns.output.data.workflow_runs.every((r) => r.conclusion === 'success'))
  })

  test('rateLimit.get reports anonymous and authenticated limits and is not charged', async () => {
    const anon = setup()
    await anon.gh.repos.get(FRAME9)
    const a = await anon.gh.rateLimit.get()
    assert.equal(a.output.data.resources.core.limit, 60)
    assert.equal(a.output.data.resources.core.used, 1)
    assert.equal(a.output.rateLimit.limit, 60)
    const again = await anon.gh.rateLimit.get()
    assert.equal(again.output.data.resources.core.used, 1, '/rate_limit itself is free')
    const authed = setup({ token: true })
    const b = await authed.gh.rateLimit.get()
    assert.equal(b.output.data.resources.core.limit, 5000)
  })
})

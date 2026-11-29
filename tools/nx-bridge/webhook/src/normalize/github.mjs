/**
 * GitHub event normalisers: push, pull_request, workflow_run.
 *
 * Output fields are an allow-list: e-mail addresses, avatars, API URLs and
 * free-text bodies are dropped; titles and commit messages are reduced to a
 * truncated first line. Nothing here acts on the event: a merged PR or a
 * completed workflow is recorded, never followed up.
 */
import {
  bool,
  branchName,
  fail,
  firstLine,
  gitRef,
  int,
  isObject,
  iso,
  login,
  oneOf,
  repoName,
  sha40,
  str,
  stringList,
  urlOn,
} from './util.mjs'

export const GITHUB_EVENTS = Object.freeze(['push', 'pull_request', 'workflow_run'])
export const PR_ACTIONS = Object.freeze([
  'assigned',
  'auto_merge_disabled',
  'auto_merge_enabled',
  'closed',
  'converted_to_draft',
  'demilestoned',
  'dequeued',
  'edited',
  'enqueued',
  'labeled',
  'locked',
  'milestoned',
  'opened',
  'ready_for_review',
  'reopened',
  'review_request_removed',
  'review_requested',
  'synchronize',
  'unassigned',
  'unlabeled',
  'unlocked',
])
export const WORKFLOW_RUN_ACTIONS = Object.freeze(['requested', 'in_progress', 'completed'])
export const WORKFLOW_STATUSES = Object.freeze(['requested', 'in_progress', 'completed', 'queued', 'pending', 'waiting'])
export const WORKFLOW_CONCLUSIONS = Object.freeze([
  'action_required',
  'cancelled',
  'failure',
  'neutral',
  'skipped',
  'stale',
  'success',
  'timed_out',
  'startup_failure',
])
const GH_HOSTS = ['github.com']
const ZERO_SHA = '0000000000000000000000000000000000000000'
const MAX_COMMIT_IDS = 20

function repoOf(payload) {
  return isObject(payload.repository) ? repoName(payload.repository.full_name) : null
}

function refKind(ref) {
  if (ref.startsWith('refs/heads/')) return { kind: 'branch', name: ref.slice('refs/heads/'.length) }
  if (ref.startsWith('refs/tags/')) return { kind: 'tag', name: ref.slice('refs/tags/'.length) }
  return { kind: 'other', name: ref }
}

export function normalizePush(payload) {
  const repo = repoOf(payload)
  if (!repo) return fail('schema_invalid', 'push: repository.full_name')
  const ref = gitRef(payload.ref)
  if (!ref) return fail('schema_invalid', 'push: ref')
  const after = sha40(payload.after)
  const before = sha40(payload.before)
  if (!after || !before) return fail('schema_invalid', 'push: before/after')
  const commits = Array.isArray(payload.commits) ? payload.commits : []
  const head = isObject(payload.head_commit) ? payload.head_commit : null
  const { kind, name } = refKind(ref)
  const deleted = bool(payload.deleted) ?? after === ZERO_SHA
  const fields = {
    repo,
    ref,
    refKind: kind,
    refName: name,
    before,
    after,
    created: bool(payload.created) ?? before === ZERO_SHA,
    deleted,
    forced: bool(payload.forced) ?? false,
    baseRef: payload.base_ref === null || payload.base_ref === undefined ? null : gitRef(payload.base_ref),
    commitCount: commits.length,
    distinctCount: commits.filter((c) => isObject(c) && c.distinct === true).length,
    commitIds: commits
      .map((c) => (isObject(c) ? sha40(c.id) : null))
      .filter(Boolean)
      .slice(0, MAX_COMMIT_IDS),
    headCommit: head
      ? {
          id: sha40(head.id),
          message: firstLine(head.message, 200),
          timestamp: iso(head.timestamp),
          author: isObject(head.author) ? login(head.author.username) ?? str(head.author.name, 100) : null,
          added: Array.isArray(head.added) ? head.added.length : 0,
          removed: Array.isArray(head.removed) ? head.removed.length : 0,
          modified: Array.isArray(head.modified) ? head.modified.length : 0,
        }
      : null,
    pusher: isObject(payload.pusher) ? str(payload.pusher.name, 100) : null,
    sender: isObject(payload.sender) ? login(payload.sender.login) : null,
    compare: urlOn(payload.compare, GH_HOSTS),
    defaultBranch: isObject(payload.repository) ? branchName(payload.repository.default_branch) : null,
    private: isObject(payload.repository) ? bool(payload.repository.private) : null,
  }
  return {
    ok: true,
    type: 'github.push',
    action: 'read',
    fields,
    refs: { repo, ref, siteId: null, deployId: null, previewUrl: null },
  }
}

function prSide(side) {
  if (!isObject(side)) return null
  return {
    ref: branchName(side.ref),
    sha: sha40(side.sha),
    repo: isObject(side.repo) ? repoName(side.repo.full_name) : null,
    label: str(side.label, 200),
  }
}

export function normalizePullRequest(payload) {
  const repo = repoOf(payload)
  if (!repo) return fail('schema_invalid', 'pull_request: repository.full_name')
  const action = oneOf(payload.action, PR_ACTIONS)
  if (!action) return fail('schema_invalid', 'pull_request: action')
  const pr = isObject(payload.pull_request) ? payload.pull_request : null
  if (!pr) return fail('schema_invalid', 'pull_request: pull_request')
  const number = int(payload.number, { min: 1 }) ?? int(pr.number, { min: 1 })
  if (!number) return fail('schema_invalid', 'pull_request: number')
  const base = prSide(pr.base)
  const head = prSide(pr.head)
  if (!base || !base.ref || !base.sha) return fail('schema_invalid', 'pull_request: base')
  if (!head || !head.sha) return fail('schema_invalid', 'pull_request: head')
  const fields = {
    repo,
    number,
    action,
    state: oneOf(pr.state, ['open', 'closed']),
    draft: bool(pr.draft) ?? false,
    merged: bool(pr.merged) ?? false,
    mergedAt: iso(pr.merged_at),
    mergeCommitSha: sha40(pr.merge_commit_sha),
    title: firstLine(pr.title, 200),
    author: isObject(pr.user) ? login(pr.user.login) : null,
    base,
    head,
    crossRepository: Boolean(head.repo && base.repo && head.repo !== base.repo),
    targetsMain: base.ref === 'main',
    htmlUrl: urlOn(pr.html_url, GH_HOSTS),
    additions: int(pr.additions, { min: 0 }),
    deletions: int(pr.deletions, { min: 0 }),
    changedFiles: int(pr.changed_files, { min: 0 }),
    commits: int(pr.commits, { min: 0 }),
    labels: stringList(pr.labels, { pick: (l) => (isObject(l) ? l.name : null) }),
    requestedReviewers: stringList(pr.requested_reviewers, { pick: (u) => (isObject(u) ? login(u.login) : null) }),
    createdAt: iso(pr.created_at),
    updatedAt: iso(pr.updated_at),
    sender: isObject(payload.sender) ? login(payload.sender.login) : null,
  }
  return {
    ok: true,
    type: 'github.pull_request',
    action: 'read',
    fields,
    refs: { repo, ref: `refs/heads/${base.ref}`, siteId: null, deployId: null, previewUrl: null },
  }
}

export function normalizeWorkflowRun(payload) {
  const repo = repoOf(payload)
  if (!repo) return fail('schema_invalid', 'workflow_run: repository.full_name')
  const action = oneOf(payload.action, WORKFLOW_RUN_ACTIONS)
  if (!action) return fail('schema_invalid', 'workflow_run: action')
  const run = isObject(payload.workflow_run) ? payload.workflow_run : null
  if (!run) return fail('schema_invalid', 'workflow_run: workflow_run')
  const id = int(run.id, { min: 1 })
  const headSha = sha40(run.head_sha)
  if (!id || !headSha) return fail('schema_invalid', 'workflow_run: id/head_sha')
  const conclusion = run.conclusion === null || run.conclusion === undefined ? null : oneOf(run.conclusion, WORKFLOW_CONCLUSIONS)
  if (run.conclusion !== null && run.conclusion !== undefined && conclusion === null) {
    return fail('schema_invalid', 'workflow_run: conclusion')
  }
  const headBranch = branchName(run.head_branch)
  const fields = {
    repo,
    action,
    runId: id,
    name: str(run.name, 120),
    workflowId: int(run.workflow_id, { min: 1 }),
    path: str(run.path, 200),
    runNumber: int(run.run_number, { min: 1 }),
    runAttempt: int(run.run_attempt, { min: 1 }),
    event: str(run.event, 64),
    status: oneOf(run.status, WORKFLOW_STATUSES),
    conclusion,
    headBranch,
    headSha,
    htmlUrl: urlOn(run.html_url, GH_HOSTS),
    actor: isObject(run.actor) ? login(run.actor.login) : null,
    triggeringActor: isObject(run.triggering_actor) ? login(run.triggering_actor.login) : null,
    pullRequests: Array.isArray(run.pull_requests)
      ? run.pull_requests
          .map((p) => (isObject(p) ? int(p.number, { min: 1 }) : null))
          .filter(Boolean)
          .slice(0, 20)
      : [],
    createdAt: iso(run.created_at),
    updatedAt: iso(run.updated_at),
    workflowName: isObject(payload.workflow) ? str(payload.workflow.name, 120) : null,
  }
  return {
    ok: true,
    type: 'github.workflow_run',
    action: 'read',
    fields,
    refs: { repo, ref: headBranch ? `refs/heads/${headBranch}` : null, siteId: null, deployId: null, previewUrl: null },
  }
}

export function normalizeGithub(event, payload) {
  if (!isObject(payload)) return fail('schema_invalid', 'github payload not an object')
  switch (event) {
    case 'push':
      return normalizePush(payload)
    case 'pull_request':
      return normalizePullRequest(payload)
    case 'workflow_run':
      return normalizeWorkflowRun(payload)
    default:
      return fail('unsupported_event', `github event ${event}`)
  }
}

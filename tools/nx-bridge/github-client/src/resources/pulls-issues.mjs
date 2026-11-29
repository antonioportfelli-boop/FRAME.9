/**
 * `pulls` and `issues` namespaces (read only).
 */

import { defineEndpoint, opt } from '../endpoints.mjs'
import { vEnum, vHeadFilter, vIsoDate, vList, vRef } from '../validate.mjs'
import { REPO_PATH, vDirection, vId, vLogin, vState } from './params.mjs'

const PULL_PATH = Object.freeze({ ...REPO_PATH, pull_number: vId })
const ISSUE_PATH = Object.freeze({ ...REPO_PATH, issue_number: vId })

export const PULLS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'pulls.list',
    route: '/repos/{owner}/{repo}/pulls',
    path: REPO_PATH,
    query: {
      state: opt(vState),
      head: opt(vHeadFilter),
      base: opt(vRef),
      sort: opt(vEnum(['created', 'updated', 'popularity', 'long-running'])),
      direction: opt(vDirection),
    },
    paginated: true,
    refParam: 'base',
    summary: 'Pull requests filtered by state, head and base (`GET /repos/{owner}/{repo}/pulls`).',
  }),
  defineEndpoint({
    name: 'pulls.get',
    route: '/repos/{owner}/{repo}/pulls/{pull_number}',
    path: PULL_PATH,
    accept: ['diff', 'patch'],
    summary: 'One pull request with head/base refs and merge state (`GET /repos/{owner}/{repo}/pulls/{pull_number}`).',
  }),
  defineEndpoint({
    name: 'pulls.listFiles',
    route: '/repos/{owner}/{repo}/pulls/{pull_number}/files',
    path: PULL_PATH,
    paginated: true,
    summary: 'Files changed by a pull request (`GET /repos/{owner}/{repo}/pulls/{pull_number}/files`).',
  }),
  defineEndpoint({
    name: 'pulls.listCommits',
    route: '/repos/{owner}/{repo}/pulls/{pull_number}/commits',
    path: PULL_PATH,
    paginated: true,
    summary: 'Commits of a pull request, oldest first (`GET /repos/{owner}/{repo}/pulls/{pull_number}/commits`).',
  }),
  defineEndpoint({
    name: 'pulls.listReviews',
    route: '/repos/{owner}/{repo}/pulls/{pull_number}/reviews',
    path: PULL_PATH,
    paginated: true,
    summary: 'Submitted reviews of a pull request (`GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews`).',
  }),
  defineEndpoint({
    name: 'pulls.listReviewComments',
    route: '/repos/{owner}/{repo}/pulls/{pull_number}/comments',
    path: PULL_PATH,
    query: { sort: opt(vEnum(['created', 'updated'])), direction: opt(vDirection), since: opt(vIsoDate) },
    paginated: true,
    summary: 'Line comments on a pull request diff (`GET /repos/{owner}/{repo}/pulls/{pull_number}/comments`).',
  }),
])

export const ISSUES_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'issues.listForRepo',
    route: '/repos/{owner}/{repo}/issues',
    path: REPO_PATH,
    query: {
      state: opt(vState),
      labels: opt(vList()),
      sort: opt(vEnum(['created', 'updated', 'comments'])),
      direction: opt(vDirection),
      since: opt(vIsoDate),
      creator: opt(vLogin),
      assignee: opt(vLogin),
      mentioned: opt(vLogin),
    },
    paginated: true,
    summary: 'Issues and pull requests (items with `pull_request`) of a repository (`GET /repos/{owner}/{repo}/issues`).',
  }),
  defineEndpoint({
    name: 'issues.get',
    route: '/repos/{owner}/{repo}/issues/{issue_number}',
    path: ISSUE_PATH,
    summary: 'One issue (`GET /repos/{owner}/{repo}/issues/{issue_number}`).',
  }),
  defineEndpoint({
    name: 'issues.listComments',
    route: '/repos/{owner}/{repo}/issues/{issue_number}/comments',
    path: ISSUE_PATH,
    query: { since: opt(vIsoDate) },
    paginated: true,
    summary: 'Comments on an issue or pull request conversation (`GET /repos/{owner}/{repo}/issues/{issue_number}/comments`).',
  }),
  defineEndpoint({
    name: 'issues.listLabelsForRepo',
    route: '/repos/{owner}/{repo}/labels',
    path: REPO_PATH,
    paginated: true,
    summary: 'Labels defined in a repository (`GET /repos/{owner}/{repo}/labels`).',
  }),
  defineEndpoint({
    name: 'issues.listMilestones',
    route: '/repos/{owner}/{repo}/milestones',
    path: REPO_PATH,
    query: { state: opt(vState), sort: opt(vEnum(['due_on', 'completeness'])), direction: opt(vDirection) },
    paginated: true,
    summary: 'Milestones of a repository (`GET /repos/{owner}/{repo}/milestones`).',
  }),
])

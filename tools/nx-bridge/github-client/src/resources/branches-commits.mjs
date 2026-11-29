/**
 * `branches`, `commits` and `compare` namespaces.
 */

import { defineEndpoint, opt } from '../endpoints.mjs'
import { vBoolean, vContentPath, vEnum, vIsoDate, vRef } from '../validate.mjs'
import { REPO_PATH, vCommitRef, vId, vText } from './params.mjs'

export const BRANCHES_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'branches.list',
    route: '/repos/{owner}/{repo}/branches',
    path: REPO_PATH,
    query: { protected: opt(vBoolean) },
    paginated: true,
    summary: 'Branches with head commit SHA (`GET /repos/{owner}/{repo}/branches`).',
  }),
  defineEndpoint({
    name: 'branches.get',
    route: '/repos/{owner}/{repo}/branches/{+branch}',
    path: { ...REPO_PATH, branch: vRef },
    refParam: 'branch',
    summary: 'One branch with its head commit and protection flag (`GET /repos/{owner}/{repo}/branches/{branch}`).',
  }),
])

export const COMMITS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'commits.list',
    route: '/repos/{owner}/{repo}/commits',
    path: REPO_PATH,
    query: {
      sha: opt(vCommitRef),
      path: opt(vContentPath),
      author: opt(vText),
      committer: opt(vText),
      since: opt(vIsoDate),
      until: opt(vIsoDate),
    },
    paginated: true,
    refParam: 'sha',
    summary: 'Commits reachable from `sha` (default branch when omitted), newest first (`GET /repos/{owner}/{repo}/commits`).',
  }),
  defineEndpoint({
    name: 'commits.get',
    route: '/repos/{owner}/{repo}/commits/{+ref}',
    path: { ...REPO_PATH, ref: vCommitRef },
    accept: ['diff', 'patch', 'sha'],
    refParam: 'ref',
    summary: 'One commit with stats and files; `accept: "sha"` returns only the SHA (`GET /repos/{owner}/{repo}/commits/{ref}`).',
  }),
  defineEndpoint({
    name: 'commits.getCombinedStatus',
    route: '/repos/{owner}/{repo}/commits/{+ref}/status',
    path: { ...REPO_PATH, ref: vCommitRef },
    refParam: 'ref',
    summary: 'Combined commit status for a ref (`GET /repos/{owner}/{repo}/commits/{ref}/status`).',
  }),
  defineEndpoint({
    name: 'commits.listStatuses',
    route: '/repos/{owner}/{repo}/commits/{+ref}/statuses',
    path: { ...REPO_PATH, ref: vCommitRef },
    paginated: true,
    refParam: 'ref',
    summary: 'Individual commit statuses, newest first (`GET /repos/{owner}/{repo}/commits/{ref}/statuses`).',
  }),
  defineEndpoint({
    name: 'commits.listCheckRuns',
    route: '/repos/{owner}/{repo}/commits/{+ref}/check-runs',
    path: { ...REPO_PATH, ref: vCommitRef },
    query: { check_name: opt(vText), status: opt(vEnum(['queued', 'in_progress', 'completed'])), filter: opt(vEnum(['latest', 'all'])), app_id: opt(vId) },
    paginated: true,
    itemsKey: 'check_runs',
    refParam: 'ref',
    summary: 'Check runs for a ref (`GET /repos/{owner}/{repo}/commits/{ref}/check-runs`); items under `check_runs`.',
  }),
])

export const COMPARE_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'compare.commits',
    route: '/repos/{owner}/{repo}/compare/{+base}...{+head}',
    path: { ...REPO_PATH, base: vCommitRef, head: vCommitRef },
    accept: ['diff', 'patch'],
    paginated: true,
    itemsKey: 'commits',
    refParam: 'head',
    summary: 'Compare two commit-ishes: `status`, `ahead_by`, `behind_by`, `commits`, `files` (`GET /repos/{owner}/{repo}/compare/{base}...{head}`).',
  }),
])

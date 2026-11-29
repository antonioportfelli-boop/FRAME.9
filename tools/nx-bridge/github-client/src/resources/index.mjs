/**
 * Aggregates every read endpoint table and exposes Octokit-compatible aliases.
 */

import { ACTIONS_ENDPOINTS, RATE_LIMIT_ENDPOINTS } from './actions-ratelimit.mjs'
import { BRANCHES_ENDPOINTS, COMMITS_ENDPOINTS, COMPARE_ENDPOINTS } from './branches-commits.mjs'
import { CONTENTS_ENDPOINTS, GIT_ENDPOINTS, TAGS_ENDPOINTS } from './contents-git.mjs'
import { ORGS_ENDPOINTS, USERS_ENDPOINTS } from './orgs-users.mjs'
import { ISSUES_ENDPOINTS, PULLS_ENDPOINTS } from './pulls-issues.mjs'
import { REPOS_ENDPOINTS } from './repos.mjs'

export const READ_ENDPOINTS = Object.freeze([
  ...REPOS_ENDPOINTS,
  ...ORGS_ENDPOINTS,
  ...USERS_ENDPOINTS,
  ...BRANCHES_ENDPOINTS,
  ...COMMITS_ENDPOINTS,
  ...COMPARE_ENDPOINTS,
  ...CONTENTS_ENDPOINTS,
  ...GIT_ENDPOINTS,
  ...TAGS_ENDPOINTS,
  ...PULLS_ENDPOINTS,
  ...ISSUES_ENDPOINTS,
  ...ACTIONS_ENDPOINTS,
  ...RATE_LIMIT_ENDPOINTS,
])

/**
 * Octokit `rest.*` names mapped onto this client's canonical names, so code
 * written against Octokit reads naturally: `client.repos.listBranches(...)`.
 */
export const OCTOKIT_ALIASES = Object.freeze({
  'repos.listBranches': 'branches.list',
  'repos.getBranch': 'branches.get',
  'repos.listCommits': 'commits.list',
  'repos.getCommit': 'commits.get',
  'repos.compareCommits': 'compare.commits',
  'repos.compareCommitsWithBasehead': 'compare.commits',
  'repos.getContent': 'contents.get',
  'repos.getReadme': 'contents.getReadme',
  'repos.getReadmeInDirectory': 'contents.getReadmeInDirectory',
  'repos.listTags': 'tags.list',
  'repos.getCombinedStatusForRef': 'commits.getCombinedStatus',
  'repos.listCommitStatusesForRef': 'commits.listStatuses',
  'checks.listForRef': 'commits.listCheckRuns',
})

export function endpointByName(name) {
  if (typeof name !== 'string') return null
  const canonical = OCTOKIT_ALIASES[name] ?? name
  return READ_ENDPOINTS.find((e) => e.name === canonical) ?? null
}

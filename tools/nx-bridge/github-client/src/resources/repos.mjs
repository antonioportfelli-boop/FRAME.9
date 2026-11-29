/**
 * `repos` namespace: repository listings, metadata, languages, topics,
 * contributors and releases.
 */

import { defineEndpoint, opt } from '../endpoints.mjs'
import { vBoolean, vEnum, vIsoDate, vOwner } from '../validate.mjs'
import { REPO_PATH, vDirection, vId } from './params.mjs'

const vSortRepos = vEnum(['created', 'updated', 'pushed', 'full_name'])

export const REPOS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'repos.listForAuthenticatedUser',
    route: '/user/repos',
    path: {},
    query: {
      visibility: opt(vEnum(['all', 'public', 'private'])),
      affiliation: opt(vEnum(['owner', 'collaborator', 'organization_member', 'owner,collaborator', 'owner,collaborator,organization_member'])),
      type: opt(vEnum(['all', 'owner', 'public', 'private', 'member'])),
      sort: opt(vSortRepos),
      direction: opt(vDirection),
      since: opt(vIsoDate),
      before: opt(vIsoDate),
    },
    paginated: true,
    requiresAuth: true,
    summary: 'Repositories the authenticated identity can access (`GET /user/repos`). Requires a token.',
  }),
  defineEndpoint({
    name: 'repos.listForUser',
    route: '/users/{username}/repos',
    path: { username: vOwner },
    query: { type: opt(vEnum(['all', 'owner', 'member'])), sort: opt(vSortRepos), direction: opt(vDirection) },
    paginated: true,
    summary: 'Public repositories owned by a user (`GET /users/{username}/repos`).',
  }),
  defineEndpoint({
    name: 'repos.listForOrg',
    route: '/orgs/{org}/repos',
    path: { org: vOwner },
    query: { type: opt(vEnum(['all', 'public', 'private', 'forks', 'sources', 'member'])), sort: opt(vSortRepos), direction: opt(vDirection) },
    paginated: true,
    summary: 'Repositories of an organisation (`GET /orgs/{org}/repos`).',
  }),
  defineEndpoint({
    name: 'repos.get',
    route: '/repos/{owner}/{repo}',
    path: REPO_PATH,
    summary: 'Repository metadata including `default_branch` (`GET /repos/{owner}/{repo}`).',
  }),
  defineEndpoint({
    name: 'repos.listLanguages',
    route: '/repos/{owner}/{repo}/languages',
    path: REPO_PATH,
    summary: 'Language byte counts (`GET /repos/{owner}/{repo}/languages`).',
  }),
  defineEndpoint({
    name: 'repos.getAllTopics',
    route: '/repos/{owner}/{repo}/topics',
    path: REPO_PATH,
    paginated: true,
    itemsKey: 'names',
    summary: 'Repository topics (`GET /repos/{owner}/{repo}/topics`); items under `names`.',
  }),
  defineEndpoint({
    name: 'repos.listContributors',
    route: '/repos/{owner}/{repo}/contributors',
    path: REPO_PATH,
    query: { anon: opt(vBoolean) },
    paginated: true,
    summary: 'Contributors ordered by commit count (`GET /repos/{owner}/{repo}/contributors`).',
  }),
  defineEndpoint({
    name: 'repos.listReleases',
    route: '/repos/{owner}/{repo}/releases',
    path: REPO_PATH,
    paginated: true,
    summary: 'Releases, newest first (`GET /repos/{owner}/{repo}/releases`).',
  }),
  defineEndpoint({
    name: 'repos.getLatestRelease',
    route: '/repos/{owner}/{repo}/releases/latest',
    path: REPO_PATH,
    summary: 'Latest published, non-prerelease release (`GET /repos/{owner}/{repo}/releases/latest`).',
  }),
  defineEndpoint({
    name: 'repos.getRelease',
    route: '/repos/{owner}/{repo}/releases/{release_id}',
    path: { ...REPO_PATH, release_id: vId },
    summary: 'One release by id (`GET /repos/{owner}/{repo}/releases/{release_id}`).',
  }),
])

/**
 * `contents`, `git` (refs, tags, trees) and `tags` namespaces.
 */

import { defineEndpoint, opt } from '../endpoints.mjs'
import { vBoolean, vContentPath, vRef, vSha } from '../validate.mjs'
import { REPO_PATH, vCommitRef } from './params.mjs'

export const CONTENTS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'contents.get',
    route: '/repos/{owner}/{repo}/contents/{+path}',
    path: { ...REPO_PATH, path: vContentPath },
    optionalPath: ['path'],
    query: { ref: opt(vCommitRef) },
    accept: ['raw', 'object', 'html'],
    refParam: 'ref',
    summary: 'File metadata (with base64 `content`) or a directory listing (`GET /repos/{owner}/{repo}/contents/{path}`).',
  }),
  defineEndpoint({
    name: 'contents.getReadme',
    route: '/repos/{owner}/{repo}/readme',
    path: REPO_PATH,
    query: { ref: opt(vCommitRef) },
    accept: ['raw', 'html'],
    refParam: 'ref',
    summary: 'The preferred README of the repository root (`GET /repos/{owner}/{repo}/readme`).',
  }),
  defineEndpoint({
    name: 'contents.getReadmeInDirectory',
    route: '/repos/{owner}/{repo}/readme/{+dir}',
    path: { ...REPO_PATH, dir: vContentPath },
    query: { ref: opt(vCommitRef) },
    accept: ['raw', 'html'],
    refParam: 'ref',
    summary: 'The README of a sub-directory (`GET /repos/{owner}/{repo}/readme/{dir}`).',
  }),
])

export const GIT_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'git.getRef',
    route: '/repos/{owner}/{repo}/git/ref/{+ref}',
    path: { ...REPO_PATH, ref: vRef },
    refParam: 'ref',
    summary: 'One reference; `ref` is `heads/<branch>` or `tags/<tag>` (`GET /repos/{owner}/{repo}/git/ref/{ref}`).',
  }),
  defineEndpoint({
    name: 'git.listMatchingRefs',
    route: '/repos/{owner}/{repo}/git/matching-refs/{+ref}',
    path: { ...REPO_PATH, ref: vRef },
    paginated: true,
    refParam: 'ref',
    summary: 'All references whose name starts with `ref` (`GET /repos/{owner}/{repo}/git/matching-refs/{ref}`).',
  }),
  defineEndpoint({
    name: 'git.getCommit',
    route: '/repos/{owner}/{repo}/git/commits/{commit_sha}',
    path: { ...REPO_PATH, commit_sha: vSha },
    summary: 'Low-level commit object (`GET /repos/{owner}/{repo}/git/commits/{commit_sha}`).',
  }),
  defineEndpoint({
    name: 'git.getTag',
    route: '/repos/{owner}/{repo}/git/tags/{tag_sha}',
    path: { ...REPO_PATH, tag_sha: vSha },
    summary: 'Annotated tag object (`GET /repos/{owner}/{repo}/git/tags/{tag_sha}`).',
  }),
  defineEndpoint({
    name: 'git.getTree',
    route: '/repos/{owner}/{repo}/git/trees/{tree_sha}',
    path: { ...REPO_PATH, tree_sha: vCommitRef },
    query: { recursive: opt(vBoolean) },
    summary: 'Tree listing, optionally recursive (`GET /repos/{owner}/{repo}/git/trees/{tree_sha}`).',
  }),
])

export const TAGS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'tags.list',
    route: '/repos/{owner}/{repo}/tags',
    path: REPO_PATH,
    paginated: true,
    summary: 'Lightweight tag list with commit SHAs (`GET /repos/{owner}/{repo}/tags`).',
  }),
])

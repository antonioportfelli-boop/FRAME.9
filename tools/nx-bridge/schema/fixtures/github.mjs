/** Golden fixtures for github-request.json and github-response.json (incl. anchors). */
import { FORGE_BASE_SHA } from './constants.mjs'

const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
const req = { method: 'GET', path: '/repos/antonioportfelli-boop/FRAME.9', query: {}, headers, body: null, timeoutMs: 10000 }
const r = (patch) => ({ ...req, ...patch })

export const githubRequest = Object.freeze({
  schema: 'github-request',
  valid: [
    { name: 'get repo', value: req },
    { name: 'list branches page 2', value: r({ path: '/repos/antonioportfelli-boop/FRAME.9/branches', query: { page: 2, per_page: 100 } }) },
    { name: 'get branch with dot-dash name', value: r({ path: '/repos/antonioportfelli-boop/FRAME.9/branches/Forge.-9' }) },
    { name: 'list pulls open', value: r({ path: '/repos/antonioportfelli-boop/FRAME.9/pulls', query: { state: 'open', direction: 'desc' } }) },
    { name: 'HEAD rate limit with etag', value: r({ method: 'HEAD', path: '/rate_limit', headers: { ...headers, 'If-None-Match': '"abc"' } }) },
    { name: 'org repos', value: r({ path: '/orgs/3XTRINITY-CORPORATION-AND-SOFTWARE/repos', query: { per_page: 50, sort: 'pushed' } }) },
  ],
  invalid: [
    { name: 'POST is a write', value: r({ method: 'POST' }), codes: ['enum_mismatch'] },
    { name: 'PUT merge', value: r({ method: 'PUT', path: '/repos/antonioportfelli-boop/FRAME.9/pulls/49/merge' }), codes: ['enum_mismatch'] },
    { name: 'body on GET', value: r({ body: { a: 1 } }), codes: ['type_mismatch'] },
    { name: 'relative path', value: r({ path: 'repos/x/y' }), codes: ['pattern_mismatch'] },
    { name: 'path traversal', value: r({ path: '/repos/x/../../user' }), codes: ['not_failed'] },
    { name: 'absolute URL instead of path', value: r({ path: 'https://api.github.com/user' }), codes: ['pattern_mismatch'] },
    { name: 'per_page above 100', value: r({ query: { per_page: 1000 } }), codes: ['number_too_large'] },
    { name: 'page zero', value: r({ query: { page: 0 } }), codes: ['number_too_small'] },
    { name: 'query key injection', value: r({ query: { 'a&b': 'x' } }), codes: ['property_name_invalid'] },
    { name: 'timeout too large', value: r({ timeoutMs: 600000 }), codes: ['number_too_large'] },
    { name: 'timeout fractional', value: r({ timeoutMs: 1.5 }), codes: ['type_mismatch'] },
    { name: 'wrong api version header', value: r({ headers: { ...headers, 'X-GitHub-Api-Version': '2020-01-01' } }), codes: ['const_mismatch'] },
    { name: 'extra header', value: r({ headers: { ...headers, Cookie: 'x' } }), codes: ['additional_property'] },
    { name: 'malformed authorization', value: r({ headers: { ...headers, Authorization: 'token abc' } }), codes: ['pattern_mismatch'] },
    { name: 'missing timeout', value: (({ timeoutMs: _timeoutMs, ...rest }) => rest)(req), codes: ['required_missing'] },
  ],
})

export const githubResponse = Object.freeze({
  schema: 'github-response',
  valid: [
    { name: '200 with repo body', value: { status: 200, headers: { etag: '"abc"' }, body: { name: 'FRAME.9' } } },
    { name: '304 not modified, no body', value: { status: 304, headers: {} } },
    {
      name: 'paginated link header',
      value: {
        status: 200,
        headers: { link: '<https://api.github.com/repositories/1/pulls?page=2>; rel="next", <https://api.github.com/repositories/1/pulls?page=5>; rel="last"' },
        body: [],
      },
    },
    { name: '403 with error body', value: { status: 403, headers: {}, body: { message: 'Resource not accessible by integration', documentation_url: 'https://docs.github.com/rest' } } },
    { name: '429 with Retry-After', value: { status: 429, headers: { 'retry-after': '60' }, body: null } },
    { name: '404 with null body', value: { status: 404, body: null } },
  ],
  invalid: [
    { name: 'status out of range', value: { status: 999 }, codes: ['number_too_large'] },
    { name: 'status as string', value: { status: '200' }, codes: ['type_mismatch'] },
    { name: '429 without retry hint', value: { status: 429, headers: {} }, codes: ['any_of_none'] },
    { name: '429 without headers', value: { status: 429 }, codes: ['required_missing'] },
    { name: 'error status with non-error body', value: { status: 422, body: 'nope' }, codes: ['any_of_none'] },
    { name: 'malformed link header', value: { status: 200, headers: { link: 'next page please' } }, codes: ['pattern_mismatch'] },
    { name: 'header value object', value: { status: 200, headers: { 'x-a': { b: 1 } } }, codes: ['type_mismatch'] },
    { name: 'unexpected top-level key', value: { status: 200, raw: 'x' }, codes: ['additional_property'] },
  ],
})

export const githubAnchors = Object.freeze([
  { schema: 'github-response#clientOutput', value: { path: '/repos/antonioportfelli-boop/FRAME.9', status: 200, body: {}, headers: { etag: '"x"' } }, valid: true },
  { schema: 'github-response#clientOutput', value: { path: '/repos/a/b', status: 201, body: {}, headers: {} }, valid: false, codes: ['enum_mismatch'] },
  { schema: 'github-response#clientOutput', value: { path: '/repos/a/b', status: 200, body: {}, headers: { 'set-cookie': 'x' } }, valid: false, codes: ['property_name_invalid'] },
  { schema: 'github-response#repo', value: { name: 'FRAME.9', full_name: 'antonioportfelli-boop/FRAME.9', default_branch: 'main', owner: { login: 'antonioportfelli-boop' } }, valid: true },
  { schema: 'github-response#branch', value: { name: 'Forge.-9', protected: false, commit: { sha: FORGE_BASE_SHA } }, valid: true },
  { schema: 'github-response#branch', value: { name: 'Forge.-9', commit: { sha: FORGE_BASE_SHA.slice(0, 7) } }, valid: false, codes: ['format_invalid'] },
  { schema: 'github-response#rateLimit', value: { resources: { core: { limit: 5000, remaining: 4999, reset: 1790388538, used: 1 } } }, valid: true },
  { schema: 'github-response#rateLimit', value: { resources: { core: { limit: -1, remaining: 0, reset: 0 } } }, valid: false, codes: ['number_too_small'] },
  { schema: 'github-request#writeMethod', value: 'mergePull', valid: true },
  { schema: 'github-request#readMethod', value: 'mergePull', valid: false, codes: ['enum_mismatch'] },
])

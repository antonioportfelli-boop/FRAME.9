# nx-bridge GitHub client (BUILD-NX lane L00)

An Octokit-style, **read-mostly** GitHub REST client for the nx-bridge
integration layer. It speaks the frozen `nx-integration/v1` contract
(`/workspace/command/build-nx/INTEGRATION-API.md`): every public function
returns a frozen result envelope, never throws, and never performs a side
effect. `operational` is always `false` in this wave.

This document is normative. Behaviour described here is asserted by the tests
in `test/`; if the two disagree, the tests and this README must be fixed
together.

## Contents

1. [Safety model](#safety-model)
2. [Layout](#layout)
3. [Quick start](#quick-start)
4. [Client options](#client-options)
5. [Result envelope](#result-envelope)
6. [Receipts](#receipts)
7. [Audit hook](#audit-hook)
8. [Request pipeline](#request-pipeline)
9. [Reason codes](#reason-codes)
10. [Read endpoints](#read-endpoints)
11. [Octokit aliases](#octokit-aliases)
12. [Generic request and paginate](#generic-request-and-paginate)
13. [Write surface (always denied)](#write-surface-always-denied)
14. [Helpers](#helpers)
15. [Fake GitHub server](#fake-github-server)
16. [Testing and verification](#testing-and-verification)

## Safety model

| Rule | How it is enforced |
|------|--------------------|
| No network by default | The client has no HTTP stack. All I/O goes through `options.transport.request(...)`. Without a transport every read returns `fail_closed` / `transport_forbidden`. |
| Env names only | `src/token.mjs` is the only module that reads the environment, and only `GITHUB_TOKEN` then `GH_TOKEN`. Other names (including caller-supplied ones) are ignored. |
| Token never exposed | Callers see `client.token = { present, name, fingerprint, invalid }`. The fingerprint is `sha256(token).slice(0, 12)`. Receipts and audit entries carry the fingerprint, never the token; `Authorization` is replaced with `[REDACTED]`. Any verbatim echo of the token in a response, error message or receipt is scrubbed. |
| No side effects | Every write method (merge, file create/update/delete, release, collaborator, default-branch change, ref update / push / force-push, deploy key, workflow rerun/dispatch, artifact download, secrets) returns `fail_closed` / `denied_side_effect` without calling the transport, even when a token is present and `humanApproved: true` is passed. `request()` accepts only `GET` and `HEAD`. |
| 403 is final | A 403 response is attempted exactly once and returned as `fail_closed` / `http_403`. There is no retry and no credential rotation. |
| Bounded retries | Only 429 and 502/503/504 are retried, at most `retry.maxRetries` times (default 2, hard cap 5), and never when the server asks for a wait above `retry.maxRetryAfterMs` (default 60 s). |
| Deterministic | Receipt ids, nonces, request ids and digests derive from the seed, a per-client sequence number and the injected clock. The same seed, clock and inputs give byte-identical results. |
| Never throws | Inputs are validated; transports, sleepers, clocks and audit sinks that throw are contained. Every public method resolves to an envelope. |

## Layout

```
tools/nx-bridge/github-client/
  index.mjs                public entry point
  README.md                this document
  _common/                 shared BUILD-NX kernels, copied verbatim from
                           /workspace/command/build-nx/shared/*.mjs
  src/
    client.mjs             createGitHubClient: wiring, namespaces, guards
    pipeline.mjs           request pipeline (headers → transport → retry → parse → receipt)
    endpoints.mjs          endpoint definitions, validation, paginate()
    resources/             endpoint tables per namespace
    writes.mjs             denied write surface
    token.mjs              env token resolver (GITHUB_TOKEN, GH_TOKEN)
    headers.mjs            request/response header helpers
    link.mjs               RFC 8288 Link parsing and pagination summary
    etag.mjs               LRU ETag cache
    retry.mjs              Retry-After / rate-limit reset / backoff policy
    timeout.mjs            AbortSignal-based timeout wrapper
    errors.mjs             typed status → reason map
    receipts.mjs           deterministic NxReceipt factory
    audit.mjs              audit hook over the shared hash-chained log
    validate.mjs           parameter validators
    route.mjs              route template expansion and query canonicalisation
    content.mjs            base64 content decoding, directory summaries
  fake/
    catalog.mjs            fixture catalog (both owners; provenance documented)
    world.mjs              deterministic expansion of the catalog
    server.mjs             in-memory fake GitHub REST server (transport)
    router.mjs             path router used by the fake
    prng.mjs               seeded PRNG and content-addressed ids
  test/                    node:test suites (no network)
```

The `_common/` directory holds unmodified copies of the shared kernels. This
package uses `integration-api.mjs`, `audit-log.mjs` and
`webhook-receipt.mjs`; `github-client.mjs` is the kernel this client extends
(its `GITHUB_WRITE_METHODS` names are kept as top-level aliases).
`netlify-client.mjs` and `openai-adapter.mjs` are copied for completeness and
are not imported here.

## Quick start

```js
import { createGitHubClient, createFakeGitHub } from './tools/nx-bridge/github-client/index.mjs'

const fake = createFakeGitHub()
const gh = createGitHubClient({ transport: fake.transport, env: {}, seed: 'demo' })

const res = await gh.branches.get({ owner: 'antonioportfelli-boop', repo: 'FRAME.9', branch: 'Forge.-9' })
if (res.status === 'ok') console.log(res.output.data.commit.sha)
else console.log(res.reason) // e.g. 'http_404', 'transport_forbidden'

const all = await gh.paginate(gh.pulls.list, { owner: 'antonioportfelli-boop', repo: 'FRAME.9', base: 'Forge.-9' })
console.log(all.output.count, all.output.truncated)

const denied = await gh.pulls.merge({ owner: 'antonioportfelli-boop', repo: 'FRAME.9', pull_number: 52 })
console.log(denied.status, denied.reason) // 'fail_closed' 'denied_side_effect'
```

A live transport is out of scope for this wave. When one is introduced it must
implement the same `request({ method, path, query, headers, body, timeoutMs, signal })`
contract and must be injected explicitly; the client will never construct one.

## Client options

`createGitHubClient(options)` never throws. Invalid options are collected in
`client.config.errors`; while that list is non-empty every read returns
`reject` / `malformed_input` carrying the configuration errors. Write methods
keep denying regardless.

| Option | Type | Default | Meaning |
|--------|------|---------|---------|
| `transport` | `{ request(req) }` \| `null` | `null` | Injected transport. Required for any read. |
| `env` | object \| `null` \| `undefined` | `undefined` | Env map for the token resolver. `undefined` reads `process.env`; `null` disables env access; tests pass an explicit object. |
| `tokenEnvNames` | `string[]` | `['GITHUB_TOKEN', 'GH_TOKEN']` | Order or subset of the allowed names. Names outside the allow-list are dropped. |
| `requireToken` | boolean | `false` | When true, reads without a token fail closed with `missing_token` before reaching the transport. Endpoints marked "token required" always behave this way. |
| `seed` | string \| number | `''` | Seed for request ids, receipt ids and digests (max 256 chars). |
| `clock` | `() => number` | `Date.now` | Milliseconds since epoch; used for receipts, audit timestamps and `Retry-After` dates. |
| `sleep` | `(ms) => Promise` | timer-based | Sleeper used between retries. Tests inject a recorder. |
| `timeoutMs` | integer | `10000` | Per-attempt timeout (max 120000). |
| `retry.maxRetries` | integer | `2` | Additional attempts for 429 / 502 / 503 / 504 (max 5). |
| `retry.maxRetryAfterMs` | integer | `60000` | Longest wait the client will honour (max 15 min). Longer waits give up immediately. |
| `retry.backoffBaseMs` / `retry.backoffMaxMs` | integer | `250` / `8000` | Exponential backoff when the server gives no wait hint: `base * 2^(attempt-1)`, capped. |
| `etag` | boolean \| `{ maxEntries }` | `true` | Conditional GET cache. `false` disables it; `maxEntries` bounds the LRU (default 256, max 10000). |
| `audit` | audit log \| sink \| `false` | in-memory log | See [Audit hook](#audit-hook). |
| `receiptSecret` | string | none | If set, receipts are HMAC-SHA256 signed via the shared kernel. Never read from env by this client. |
| `perPage` | integer | `30` | Default `per_page` for paginated endpoints (max 100). |
| `userAgent` | string | `nx-bridge-github-client/1.0.0` | Printable ASCII, max 200 chars. |
| `apiVersion` | string | `2022-11-28` | `X-GitHub-Api-Version`. Only supported versions are accepted. |

Client properties: `apiVersion` (`'nx-integration/v1'`), `operational`
(`false`), `token`, `config`, one object per namespace, `request`, `paginate`,
`endpoints()`, `writeOperations()`, `audit.{entries, verify, failures}`,
`etagStats()`, `clearEtagCache()`, and the kernel write aliases
(`createFile`, `mergePull`, `createRelease`, `addCollaborator`,
`changeDefaultBranch`, `rerunWorkflow`). The client and every namespace object
are frozen.

### Per-call options

Every read method takes one plain object. Besides its path and query
parameters it accepts:

| Field | Meaning |
|-------|---------|
| `requestId` | Caller correlation id (1–128 chars of `A-Z a-z 0-9 . _ : -`). Generated deterministically when omitted. |
| `accept` | Media-type alias (`json`, `raw`, `html`, `object`, `diff`, `patch`, `sha`) limited to the values listed for the endpoint. |
| `apiVersion` | Per-call override of `X-GitHub-Api-Version` (supported versions only). |
| `useEtag` | `false` skips the conditional request and cache for this call. |
| `page`, `per_page` | Paginated endpoints only. `per_page` is 1–100. |

Unknown fields are rejected with `malformed_input` so that a typo can never
silently widen a query.

## Result envelope

Built by the shared `envelope()` kernel and frozen:

| Field | Value |
|-------|-------|
| `operational` | always `false` |
| `status` | `ok` \| `reject` \| `fail_closed` |
| `action` | `read` for reads (including failed reads), `deny` for the write surface |
| `output` | payload for `ok`; always `null` otherwise |
| `receipt` | an `NxReceipt` for every call (see below) |
| `reason` | a [reason code](#reason-codes) |
| `repro` | `{ seed, apiVersion: 'nx-integration/v1' }` |
| `digest` | `sha256(canonicalize({ requestId, action, seed, output, reason }))` |

`output` for a single read:

| Field | Meaning |
|-------|---------|
| `endpoint` | dotted endpoint name, e.g. `repos.get` |
| `httpStatus` | 200, 204 or 304 |
| `data` | parsed body (redacted, token-scrubbed). Text media types yield a string. |
| `etag` | response ETag or `null` |
| `notModified` | `true` when served from the ETag cache after a 304 |
| `attempts` | number of transport attempts, including retries |
| `pagination` | `{ page, perPage, next, prev, first, last, hasNext }` from `Link` |
| `rateLimit` | `{ limit, remaining, reset, used, resource }` from `x-ratelimit-*` |
| `headers` | allow-listed response headers (lower-case) |

`output` for `paginate()`: `{ endpoint, data, pages, count, totalCount, truncated, stopReason }`.

Failure details never go in `output`. They are recorded in
`receipt.payloadRedacted.error`:

```
{ kind, reason, httpStatus, attempts,
  github?: { message, documentationUrl, status, errors[] },   // GitHub error document, clipped to 500 chars
  detail?: { ... } }                                          // validation errors, waits, giveUp, location, policy, ...
```

## Receipts

Each call produces one receipt using the shared `buildReceipt` kernel:

| Field | Value |
|-------|-------|
| `id` | `nxr_` + 32 hex, from `sha256(canonicalize({ seed, requestId, sequence }))` |
| `nonce` | `nxn_` + 32 hex from the same hash (unique per call within a client) |
| `ts` | ISO-8601 from the injected clock |
| `source` | `github` for reads, `nx` for denials |
| `type` | `github.pull_request` for `pulls.*`, `github.workflow_run` for `actions.*`, `nx.deny` for denials, `nx.heartbeat` for every other read |
| `action`, `status` | mirror the envelope |
| `repo` | `owner/name` when the call names a repository |
| `ref` | branch / ref / SHA parameter of the call; bare branch names are expanded to `refs/heads/<name>` |
| `requestId`, `seed` | as used for the call |
| `payloadRedacted` | `{ endpoint, reason, sequence, method, path, query, request: { headers }, auth: { present, envName, fingerprint }, response?, error?, humanApproved? }` passed through the shared redactor and the token scrubber |
| `signature` | `{ alg: 'hmac-sha256', hex }`; `hex` is empty unless `receiptSecret` is configured |

`paginate()` emits one summary receipt (`endpoint` suffixed `#paginate`) whose
payload lists `pages`, `count`, `truncated`, `stopReason`, the limits used and
the ids of the per-page receipts.

## Audit hook

`options.audit` accepts:

- omitted: an in-memory hash-chained log from `_common/audit-log.mjs`;
- an object from `createAuditLog()`: entries are appended to it;
- a sink `{ append(entry), list() }`: wrapped with `createAuditLog({ sink })`;
- `false`: auditing disabled.

One entry is appended per call with `actor: 'nx-bridge/github-client'` and
`kind` `client_call` (successful read), `error` (any failed read, including
validation and transport failures) or `deny` (write surface). The payload is
`{ endpoint, method, path, query, headers, status, reason, attempts, httpStatus, identity }`.
`headers.Authorization` is replaced with `[REDACTED]` before the entry reaches
the log, and the log's own key/value redaction runs again. `identity` is the
token fingerprint or `anonymous`. A sink that throws or rejects an entry is
counted in `client.audit.failures()` and never affects the call.
`client.audit.verify()` returns `{ ok, breakAt, length }` from the shared
`verifyChain`.

## Request pipeline

For every read, in order:

1. **Validate** parameters against the endpoint schema (`malformed_input` on failure; nothing is sent).
2. **Method gate**: anything other than `GET`/`HEAD` is denied (`denied_side_effect`).
3. **Transport gate**: no injected transport → `fail_closed` / `transport_forbidden`.
4. **Token policy**: `requireToken` or a token-only endpoint without a token → `fail_closed` / `missing_token`.
5. **Headers**: `Accept` (default `application/vnd.github+json`), `X-GitHub-Api-Version: 2022-11-28`, `User-Agent`, `Authorization: Bearer <token>` when present, `If-None-Match` when the ETag cache holds an entry for the same method, path, canonical query, `Accept` and identity.
6. **Transport call** with `{ method, path, query, headers, body: null, timeoutMs, signal }`. The call races a timer; on expiry the `AbortSignal` fires and the result is `fail_closed` / `timeout`. A throwing transport yields `fail_closed` / `transport_error`. A response without a numeric `status` yields `reject` / `malformed_response`.
7. **Classify** the status with the [typed error map](#reason-codes).
8. **Retry** (429, 502, 503, 504 only). Wait source, in priority order: `Retry-After` (seconds or HTTP-date, relative to the clock), then `x-ratelimit-reset` when `x-ratelimit-remaining` is `0` (429 only), then exponential backoff. The client gives up with `giveUp: 'retries_exhausted'` after `maxRetries` retries, or `giveUp: 'retry_after_cap'` without sleeping when the wait exceeds `maxRetryAfterMs`. All waits are listed in the receipt.
9. **Parse** the body: objects/arrays are cloned through JSON; strings and byte arrays are UTF-8 decoded and parsed as JSON unless a text media type (`raw`, `html`, `diff`, `patch`, `sha`) was requested and the response is not JSON. Parse failures are `reject` / `malformed_response`.
10. **304 replay**: a 304 with a cached entry returns the cached body with `reason: 'not_modified'`; a 304 without one is `malformed_response`.
11. **Scrub**: the shared redactor removes secret-shaped keys and values; the resolver removes any verbatim copy of the configured token.
12. **Store** the ETag (GET only) and **emit** receipt, audit entry and envelope.

## Reason codes

| Reason | Status | When |
|--------|--------|------|
| `ok` | `ok` | 2xx response, or `paginate()` reached the last page. |
| `not_modified` | `ok` | 304 answered from the ETag cache. `output.notModified` is `true`. |
| `pagination_truncated` | `ok` | `paginate()` stopped early; see `output.stopReason` (`max_pages`, `max_items`, `link_rejected`, `link_not_advancing`). |
| `malformed_input` | `reject` | Parameter or option validation failed; unknown parameter; unsupported `accept` or `apiVersion`; invalid client configuration; non-paginated or unknown endpoint passed to `paginate()`. Nothing is sent. |
| `missing_token` | `fail_closed` | No usable `GITHUB_TOKEN`/`GH_TOKEN` and the call needs one (`requireToken` or a token-only endpoint). Nothing is sent. |
| `transport_forbidden` | `fail_closed` | No transport was injected. The client never falls back to `fetch`. |
| `transport_error` | `fail_closed` | The transport threw or rejected. The message is redacted and recorded in the receipt. |
| `timeout` | `fail_closed` | An attempt exceeded `timeoutMs`. |
| `malformed_response` | `reject` | Response object without numeric status, invalid status code, body that is not JSON/UTF-8, or 304 without a cached representation. |
| `denied_side_effect` | `fail_closed` | Any write-surface method, or `request()` with a verb other than GET/HEAD. Nothing is sent. |
| `http_401` | `reject` | 401 (bad or missing credentials at the server). Not retried. |
| `http_403` | `fail_closed` | 403, including primary rate-limit exhaustion. Exactly one attempt; no retry. |
| `http_404` | `reject` | 404 (also how GitHub hides private repositories from anonymous callers). |
| `http_409` | `reject` | 409 (e.g. commits of an empty repository). |
| `http_422` | `reject` | 422 validation failure; GitHub's `errors[]` is kept in the receipt. |
| `http_429` | `reject` | 429 after bounded retries, or when the requested wait exceeds the cap. |
| `http_5xx` | `reject` | 5xx. 502/503/504 are retried first; 500 is not. |
| `http_redirect` | `reject` | 3xx other than 304. `Location` is recorded; redirects are never followed. |
| `http_unexpected` | `reject` | Any other 4xx (400, 405, 410, 418, ...). |
| `internal_error` | `fail_closed` | Defensive catch-all if an internal invariant fails; the client still does not throw. |

## Read endpoints

All read methods are `async (params) => envelope`. Every endpoint below sends
`GET` to the route shown in its behaviour column. Paginated endpoints accept
`page` and `per_page` and work with `paginate()`.

### `repos`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `repos.listForAuthenticatedUser` | — | `visibility` (all \| public \| private), `affiliation` (owner \| collaborator \| organization_member \| owner,collaborator \| owner,collaborator,organization_member), `type` (all \| owner \| public \| private \| member), `sort` (created \| updated \| pushed \| full_name), `direction` (asc \| desc), `since`, `before` | yes | token required | Repositories the authenticated identity can access (`GET /user/repos`). Requires a token. |
| `repos.listForUser` | `username` | `type` (all \| owner \| member), `sort` (created \| updated \| pushed \| full_name), `direction` (asc \| desc) | yes | — | Public repositories owned by a user (`GET /users/{username}/repos`). |
| `repos.listForOrg` | `org` | `type` (all \| public \| private \| forks \| sources \| member), `sort` (created \| updated \| pushed \| full_name), `direction` (asc \| desc) | yes | — | Repositories of an organisation (`GET /orgs/{org}/repos`). |
| `repos.get` | `owner`, `repo` | — | no | — | Repository metadata including `default_branch` (`GET /repos/{owner}/{repo}`). |
| `repos.listLanguages` | `owner`, `repo` | — | no | — | Language byte counts (`GET /repos/{owner}/{repo}/languages`). |
| `repos.getAllTopics` | `owner`, `repo` | — | yes, items in `names` | — | Repository topics (`GET /repos/{owner}/{repo}/topics`); items under `names`. |
| `repos.listContributors` | `owner`, `repo` | `anon` | yes | — | Contributors ordered by commit count (`GET /repos/{owner}/{repo}/contributors`). |
| `repos.listReleases` | `owner`, `repo` | — | yes | — | Releases, newest first (`GET /repos/{owner}/{repo}/releases`). |
| `repos.getLatestRelease` | `owner`, `repo` | — | no | — | Latest published, non-prerelease release (`GET /repos/{owner}/{repo}/releases/latest`). |
| `repos.getRelease` | `owner`, `repo`, `release_id` | — | no | — | One release by id (`GET /repos/{owner}/{repo}/releases/{release_id}`). |

### `orgs`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `orgs.get` | `org` | — | no | — | Organisation profile (`GET /orgs/{org}`). |
| `orgs.listForUser` | `username` | — | yes | — | Public organisation memberships of a user (`GET /users/{username}/orgs`). |
| `orgs.listForAuthenticatedUser` | — | — | yes | token required | Organisations of the authenticated identity (`GET /user/orgs`). Requires a token. |
| `orgs.listPublicMembers` | `org` | — | yes | — | Publicly visible members of an organisation (`GET /orgs/{org}/public_members`). |

### `users`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `users.getAuthenticated` | — | — | no | token required | Profile of the authenticated identity (`GET /user`). Requires a token. |
| `users.getByUsername` | `username` | — | no | — | Public profile of a user or organisation account (`GET /users/{username}`). |

### `branches`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `branches.list` | `owner`, `repo` | `protected` | yes | — | Branches with head commit SHA (`GET /repos/{owner}/{repo}/branches`). |
| `branches.get` | `owner`, `repo`, `branch` | — | no | receipt ref: `branch` | One branch with its head commit and protection flag (`GET /repos/{owner}/{repo}/branches/{branch}`). |

### `commits`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `commits.list` | `owner`, `repo` | `sha`, `path`, `author`, `committer`, `since`, `until` | yes | receipt ref: `sha` | Commits reachable from `sha` (default branch when omitted), newest first (`GET /repos/{owner}/{repo}/commits`). |
| `commits.get` | `owner`, `repo`, `ref` | — | no | accept: json, diff, patch, sha; receipt ref: `ref` | One commit with stats and files; `accept: "sha"` returns only the SHA (`GET /repos/{owner}/{repo}/commits/{ref}`). |
| `commits.getCombinedStatus` | `owner`, `repo`, `ref` | — | no | receipt ref: `ref` | Combined commit status for a ref (`GET /repos/{owner}/{repo}/commits/{ref}/status`). |
| `commits.listStatuses` | `owner`, `repo`, `ref` | — | yes | receipt ref: `ref` | Individual commit statuses, newest first (`GET /repos/{owner}/{repo}/commits/{ref}/statuses`). |
| `commits.listCheckRuns` | `owner`, `repo`, `ref` | `check_name`, `status` (queued \| in_progress \| completed), `filter` (latest \| all), `app_id` | yes, items in `check_runs` | receipt ref: `ref` | Check runs for a ref (`GET /repos/{owner}/{repo}/commits/{ref}/check-runs`); items under `check_runs`. |

### `compare`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `compare.commits` | `owner`, `repo`, `base`, `head` | — | yes, items in `commits` | accept: json, diff, patch; receipt ref: `head` | Compare two commit-ishes: `status`, `ahead_by`, `behind_by`, `commits`, `files` (`GET /repos/{owner}/{repo}/compare/{base}...{head}`). |

### `contents`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `contents.get` | `owner`, `repo`, `path` (optional) | `ref` | no | accept: json, raw, object, html; receipt ref: `ref` | File metadata (with base64 `content`) or a directory listing (`GET /repos/{owner}/{repo}/contents/{path}`). |
| `contents.getReadme` | `owner`, `repo` | `ref` | no | accept: json, raw, html; receipt ref: `ref` | The preferred README of the repository root (`GET /repos/{owner}/{repo}/readme`). |
| `contents.getReadmeInDirectory` | `owner`, `repo`, `dir` | `ref` | no | accept: json, raw, html; receipt ref: `ref` | The README of a sub-directory (`GET /repos/{owner}/{repo}/readme/{dir}`). |

### `git`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `git.getRef` | `owner`, `repo`, `ref` | — | no | receipt ref: `ref` | One reference; `ref` is `heads/<branch>` or `tags/<tag>` (`GET /repos/{owner}/{repo}/git/ref/{ref}`). |
| `git.listMatchingRefs` | `owner`, `repo`, `ref` | — | yes | receipt ref: `ref` | All references whose name starts with `ref` (`GET /repos/{owner}/{repo}/git/matching-refs/{ref}`). |
| `git.getCommit` | `owner`, `repo`, `commit_sha` | — | no | — | Low-level commit object (`GET /repos/{owner}/{repo}/git/commits/{commit_sha}`). |
| `git.getTag` | `owner`, `repo`, `tag_sha` | — | no | — | Annotated tag object (`GET /repos/{owner}/{repo}/git/tags/{tag_sha}`). |
| `git.getTree` | `owner`, `repo`, `tree_sha` | `recursive` | no | — | Tree listing, optionally recursive (`GET /repos/{owner}/{repo}/git/trees/{tree_sha}`). |

### `tags`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `tags.list` | `owner`, `repo` | — | yes | — | Lightweight tag list with commit SHAs (`GET /repos/{owner}/{repo}/tags`). |

### `pulls`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `pulls.list` | `owner`, `repo` | `state` (open \| closed \| all), `head`, `base`, `sort` (created \| updated \| popularity \| long-running), `direction` (asc \| desc) | yes | receipt ref: `base` | Pull requests filtered by state, head and base (`GET /repos/{owner}/{repo}/pulls`). |
| `pulls.get` | `owner`, `repo`, `pull_number` | — | no | accept: json, diff, patch | One pull request with head/base refs and merge state (`GET /repos/{owner}/{repo}/pulls/{pull_number}`). |
| `pulls.listFiles` | `owner`, `repo`, `pull_number` | — | yes | — | Files changed by a pull request (`GET /repos/{owner}/{repo}/pulls/{pull_number}/files`). |
| `pulls.listCommits` | `owner`, `repo`, `pull_number` | — | yes | — | Commits of a pull request, oldest first (`GET /repos/{owner}/{repo}/pulls/{pull_number}/commits`). |
| `pulls.listReviews` | `owner`, `repo`, `pull_number` | — | yes | — | Submitted reviews of a pull request (`GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews`). |
| `pulls.listReviewComments` | `owner`, `repo`, `pull_number` | `sort` (created \| updated), `direction` (asc \| desc), `since` | yes | — | Line comments on a pull request diff (`GET /repos/{owner}/{repo}/pulls/{pull_number}/comments`). |

### `issues`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `issues.listForRepo` | `owner`, `repo` | `state` (open \| closed \| all), `labels`, `sort` (created \| updated \| comments), `direction` (asc \| desc), `since`, `creator`, `assignee`, `mentioned` | yes | — | Issues and pull requests (items with `pull_request`) of a repository (`GET /repos/{owner}/{repo}/issues`). |
| `issues.get` | `owner`, `repo`, `issue_number` | — | no | — | One issue (`GET /repos/{owner}/{repo}/issues/{issue_number}`). |
| `issues.listComments` | `owner`, `repo`, `issue_number` | `since` | yes | — | Comments on an issue or pull request conversation (`GET /repos/{owner}/{repo}/issues/{issue_number}/comments`). |
| `issues.listLabelsForRepo` | `owner`, `repo` | — | yes | — | Labels defined in a repository (`GET /repos/{owner}/{repo}/labels`). |
| `issues.listMilestones` | `owner`, `repo` | `state` (open \| closed \| all), `sort` (due_on \| completeness), `direction` (asc \| desc) | yes | — | Milestones of a repository (`GET /repos/{owner}/{repo}/milestones`). |

### `actions`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `actions.listRepoWorkflows` | `owner`, `repo` | — | yes, items in `workflows` | — | Workflows defined in `.github/workflows` (`GET /repos/{owner}/{repo}/actions/workflows`); items under `workflows`. |
| `actions.getWorkflow` | `owner`, `repo`, `workflow_id` | — | no | — | One workflow by id or file name (`GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}`). |
| `actions.listWorkflowRunsForRepo` | `owner`, `repo` | `actor`, `branch`, `event` (push \| pull_request \| pull_request_target \| workflow_dispatch \| schedule \| merge_group \| release \| workflow_run \| dynamic), `status` (completed \| action_required \| cancelled \| failure \| neutral \| skipped \| stale \| success \| timed_out \| in_progress \| queued \| requested \| waiting \| pending), `head_sha`, `exclude_pull_requests` | yes, items in `workflow_runs` | receipt ref: `branch` | Workflow runs of a repository, newest first (`GET /repos/{owner}/{repo}/actions/runs`); items under `workflow_runs`. |
| `actions.listWorkflowRuns` | `owner`, `repo`, `workflow_id` | `actor`, `branch`, `event` (push \| pull_request \| pull_request_target \| workflow_dispatch \| schedule \| merge_group \| release \| workflow_run \| dynamic), `status` (completed \| action_required \| cancelled \| failure \| neutral \| skipped \| stale \| success \| timed_out \| in_progress \| queued \| requested \| waiting \| pending), `head_sha`, `exclude_pull_requests` | yes, items in `workflow_runs` | receipt ref: `branch` | Runs of one workflow (`GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs`). |
| `actions.getWorkflowRun` | `owner`, `repo`, `run_id` | — | no | — | One workflow run (`GET /repos/{owner}/{repo}/actions/runs/{run_id}`). |
| `actions.listJobsForWorkflowRun` | `owner`, `repo`, `run_id` | `filter` (latest \| all) | yes, items in `jobs` | — | Jobs of a workflow run with step conclusions (`GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`); items under `jobs`. |
| `actions.getJobForWorkflowRun` | `owner`, `repo`, `job_id` | — | no | — | One job (`GET /repos/{owner}/{repo}/actions/jobs/{job_id}`). |
| `actions.listArtifactsForRepo` | `owner`, `repo` | `name` | yes, items in `artifacts` | — | Artifact metadata of a repository (`GET /repos/{owner}/{repo}/actions/artifacts`); items under `artifacts`. |
| `actions.listWorkflowRunArtifacts` | `owner`, `repo`, `run_id` | `name` | yes, items in `artifacts` | — | Artifact metadata of one run (`GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts`). |
| `actions.getArtifact` | `owner`, `repo`, `artifact_id` | — | no | — | Metadata of one artifact; never downloads the archive (`GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}`). |

### `rateLimit`

| Method | Path params | Query params | Paginated | Notes | Behaviour |
|---|---|---|---|---|---|
| `rateLimit.get` | — | — | no | — | Current rate-limit status per resource (`GET /rate_limit`). Does not count against the core limit. |


## Octokit aliases

Octokit `rest.*` names that map onto the canonical names above. They are the
same function objects, so `paginate()` accepts either.

| Alias | Canonical |
|-------|-----------|
| `repos.listBranches` | `branches.list` |
| `repos.getBranch` | `branches.get` |
| `repos.listCommits` | `commits.list` |
| `repos.getCommit` | `commits.get` |
| `repos.compareCommits` | `compare.commits` |
| `repos.compareCommitsWithBasehead` | `compare.commits` |
| `repos.getContent` | `contents.get` |
| `repos.getReadme` | `contents.getReadme` |
| `repos.getReadmeInDirectory` | `contents.getReadmeInDirectory` |
| `repos.listTags` | `tags.list` |
| `repos.getCombinedStatusForRef` | `commits.getCombinedStatus` |
| `repos.listCommitStatusesForRef` | `commits.listStatuses` |
| `checks.listForRef` | `commits.listCheckRuns` |

## Generic request and paginate

`client.request(method, path, { query, requestId })` sends a raw read. Rules:

- `method` must be `GET` or `HEAD` (case-insensitive); anything else is `denied_side_effect`.
- `path` must start with a single `/`, contain no `?`, `#`, whitespace, control characters or `..` segment, and be at most 2048 characters. Absolute URLs are rejected, so the transport can never be pointed at another host.
- `query` values must be strings (≤ 1024 chars), finite numbers or booleans; keys match `^[a-z_][a-z0-9_]{0,63}$`.

`client.paginate(target, params, { maxPages, maxItems })` accepts a bound
method (`gh.pulls.list`) or a dotted name (`'pulls.list'`, or an Octokit
alias). It starts at `params.page` (default 1), follows `Link: rel="next"`
and stops when:

| `stopReason` | Condition | `reason` |
|--------------|-----------|----------|
| `last_page` | no `rel="next"` | `ok` |
| `max_pages` | `maxPages` pages read (default 10, max 100) | `pagination_truncated` |
| `max_items` | `maxItems` items collected (default 1000, max 10000) | `pagination_truncated` |
| `link_rejected` | `next` points at another host or path, or has no page number | `pagination_truncated` |
| `link_not_advancing` | `next` does not move past the current page | `pagination_truncated` |

Items come from the response array, or from `itemsKey` for wrapped responses
(`workflow_runs`, `jobs`, `artifacts`, `workflows`, `check_runs`, `names`,
`commits`). `totalCount` is the server's `total_count` when present. If any
page fails, that page's envelope is returned unchanged.

## Write surface (always denied)

Present so callers get a typed answer. Each method returns
`fail_closed` / `denied_side_effect` with action `deny`, receipt type
`nx.deny` and the contract category below, without calling the transport.
`humanApproved`, `force` and any other field are recorded (approval flag only)
and ignored.

| Method | Category | Upstream call it stands for |
|--------|----------|-----------------------------|
| `pulls.merge` | `merge` | `PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge` |
| `pulls.create` | `github_write` | `POST /repos/{owner}/{repo}/pulls` |
| `pulls.update` | `github_write` | `PATCH /repos/{owner}/{repo}/pulls/{pull_number}` |
| `pulls.createReview` | `github_write` | `POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews` |
| `pulls.submitReview` | `github_write` | `POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/events` |
| `pulls.updateBranch` | `github_write` | `PUT /repos/{owner}/{repo}/pulls/{pull_number}/update-branch` |
| `repos.createOrUpdateFileContents` | `github_write` | `PUT /repos/{owner}/{repo}/contents/{path}` |
| `repos.deleteFile` | `github_write` | `DELETE /repos/{owner}/{repo}/contents/{path}` |
| `repos.createRelease` | `create_release` | `POST /repos/{owner}/{repo}/releases` |
| `repos.updateRelease` | `create_release` | `PATCH /repos/{owner}/{repo}/releases/{release_id}` |
| `repos.deleteRelease` | `github_write` | `DELETE /repos/{owner}/{repo}/releases/{release_id}` |
| `repos.addCollaborator` | `github_write` | `PUT /repos/{owner}/{repo}/collaborators/{username}` |
| `repos.removeCollaborator` | `github_write` | `DELETE /repos/{owner}/{repo}/collaborators/{username}` |
| `repos.update` | `github_write` | `PATCH /repos/{owner}/{repo}` |
| `repos.changeDefaultBranch` | `github_write` | `PATCH /repos/{owner}/{repo} {default_branch}` |
| `repos.renameBranch` | `github_write` | `POST /repos/{owner}/{repo}/branches/{branch}/rename` |
| `repos.merge` | `merge` | `POST /repos/{owner}/{repo}/merges` |
| `repos.createDeployKey` | `github_write` | `POST /repos/{owner}/{repo}/keys` |
| `repos.createDispatchEvent` | `github_write` | `POST /repos/{owner}/{repo}/dispatches` |
| `repos.delete` | `github_write` | `DELETE /repos/{owner}/{repo}` |
| `repos.createFork` | `github_write` | `POST /repos/{owner}/{repo}/forks` |
| `git.createRef` | `github_write` | `POST /repos/{owner}/{repo}/git/refs` |
| `git.updateRef` | `push_main` | `PATCH /repos/{owner}/{repo}/git/refs/{ref}` |
| `git.forceUpdateRef` | `force_push` | `PATCH /repos/{owner}/{repo}/git/refs/{ref} {force:true}` |
| `git.deleteRef` | `github_write` | `DELETE /repos/{owner}/{repo}/git/refs/{ref}` |
| `git.createCommit` | `github_write` | `POST /repos/{owner}/{repo}/git/commits` |
| `git.createTree` | `github_write` | `POST /repos/{owner}/{repo}/git/trees` |
| `git.createTag` | `github_write` | `POST /repos/{owner}/{repo}/git/tags` |
| `git.push` | `push_main` | `git push (via refs API)` |
| `issues.create` | `github_write` | `POST /repos/{owner}/{repo}/issues` |
| `issues.update` | `github_write` | `PATCH /repos/{owner}/{repo}/issues/{issue_number}` |
| `issues.createComment` | `github_write` | `POST /repos/{owner}/{repo}/issues/{issue_number}/comments` |
| `issues.addLabels` | `github_write` | `POST /repos/{owner}/{repo}/issues/{issue_number}/labels` |
| `issues.lock` | `github_write` | `PUT /repos/{owner}/{repo}/issues/{issue_number}/lock` |
| `actions.reRunWorkflow` | `github_write` | `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun` |
| `actions.reRunWorkflowFailedJobs` | `github_write` | `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs` |
| `actions.reRunJobForWorkflowRun` | `github_write` | `POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun` |
| `actions.cancelWorkflowRun` | `github_write` | `POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel` |
| `actions.createWorkflowDispatch` | `github_write` | `POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches` |
| `actions.enableWorkflow` | `enable_integration` | `PUT /repos/{owner}/{repo}/actions/workflows/{workflow_id}/enable` |
| `actions.disableWorkflow` | `github_write` | `PUT /repos/{owner}/{repo}/actions/workflows/{workflow_id}/disable` |
| `actions.downloadArtifact` | `github_write` | `GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format} (writes an archive)` |
| `actions.deleteArtifact` | `github_write` | `DELETE /repos/{owner}/{repo}/actions/artifacts/{artifact_id}` |
| `actions.createOrUpdateRepoSecret` | `set_env` | `PUT /repos/{owner}/{repo}/actions/secrets/{secret_name}` |
| `actions.createRepoVariable` | `set_env` | `POST /repos/{owner}/{repo}/actions/variables` |

Kernel-compatible top-level aliases: `createFile` → `repos.createOrUpdateFileContents`,
`mergePull` → `pulls.merge`, `createRelease` → `repos.createRelease`,
`addCollaborator` → `repos.addCollaborator`, `changeDefaultBranch` →
`repos.changeDefaultBranch`, `rerunWorkflow` → `actions.reRunWorkflow`.

## Helpers

| Export | Behaviour |
|--------|-----------|
| `decodeFileContent(file)` | Decodes the base64 `content` of a `contents.get` / `getReadme` file object. Returns `{ ok: true, text, bytes }` or `{ ok: false, problem }` (directory, missing content, `encoding: none`, invalid base64, non-UTF-8). |
| `summariseDirectory(entries)` | Counts entries by type (`file`, `dir`, `symlink`, `submodule`, `other`) and returns sorted names. |
| `parseLinkHeader(header)` | `{ links: { next, prev, first, last }, other }`; each entry `{ url, path, query, page, perPage }`. Only `https://api.github.com` targets without credentials are accepted. |
| `paginationSummary(header, { page, perPage })` | Summary object used in `output.pagination`. |
| `formatLinkHeader(path, { page, perPage, lastPage, query })` | Inverse of `parseLinkHeader`, for fakes and tests. |
| `classifyStatus(status)` | `{ status, reason, kind, retryable }` from the typed error map. |
| `parseRetryAfter(value, nowMs)` / `decideRetry(...)` | Retry policy primitives. |
| `createTokenResolver({ env, names })` | `{ state, authorizationHeader(), scrub(value), leaks(value) }`. |
| `endpointByName(name)` | Endpoint definition by canonical name or alias. |
| `READ_ENDPOINTS`, `WRITE_OPERATIONS`, `OCTOKIT_ALIASES`, `KERNEL_WRITE_ALIASES`, `REASON`, `ALL_REASONS`, `STATUS`, `RECEIPT_TYPE`, `DEFAULTS`, `LIMITS` | Frozen tables. |

## Fake GitHub server

`createFakeGitHub({ seed, clock, tokens, extraRepos, rateLimit })` returns
`{ transport, inject, clearFaults, calls, clearCalls, writeAttempts, usage, world, catalog, seed }`.
It runs entirely in memory.

Catalog (`fake/catalog.mjs`):

| Owner | Repositories |
|-------|--------------|
| `antonioportfelli-boop` (User) | `FRAME.9` (default `main` @ `0582934`, work branch `Forge.-9` @ `1ca4dcb`), `KRATT-PRIME` (fork), `Frame-3.9-Main-Hub` (`main` @ `9ed05c9`), `forbidden-ai-setup`, `jubilant-space-meme` (empty) |
| `3XTRINITY-CORPORATION-AND-SOFTWARE` (Organization) | `STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` (`main` @ `1da5fd8`), `STEEL-AURA-ULTIMA` (`main` @ `4a43a64`), `APEX-OFFER-DESK` (`main` @ `3662363`), `KRATT-PRIME`, `main`, `ETHER.-NET9`, `AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm`, `RIPPLE-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-wake-canvas` |

Provenance: owner logins, repository names, default branches, the surveyed
head SHAs above, and the four FRAME.9 commits around the `Forge.-9` / `main`
divergence (merge base `934bb56`; `Forge.-9` is 2 ahead and 1 behind `main`)
are real. Everything else (older history, issue and pull titles, workflow
runs, languages, topics, file contents) is synthetic and deterministic in the
seed; each catalog entry lists its synthetic fields. Fixture pull requests
#49–#54 on FRAME.9 are open against `Forge.-9` as in the survey but their
titles are placeholders. The `ci.yml` runs on `Forge.-9` fail at the `npm ci`
step, matching the known inherited red CI on that branch.

Behaviour:

- **Auth**: `tokens` lists accepted credentials (`'value'` or `{ token, login }`). `Authorization: Bearer|token <value>` with an unknown value gets 401. Private catalog entries (added through `extraRepos`) are 404 for anonymous callers.
- **Pagination**: `page`/`per_page` (default 30, max 100) with `Link` headers carrying `next`, `last`, `first`, `prev`.
- **ETags**: strong ETag over the body; matching `If-None-Match` gets 304 and is not charged.
- **Rate limits**: per identity (60 anonymous, 5000 authenticated by default; configurable). Exhaustion returns 403 with `x-ratelimit-remaining: 0`. `/rate_limit` is free.
- **Faults**: `inject({ method, path, status, headers, body, raw, response, hang, throws, times })` where `path` is an exact string, a `RegExp` or `'*'`. `raw` sends a string body (malformed JSON), `response` returns an arbitrary object, `hang` never resolves until the request signal aborts, `throws` makes the transport throw.
- **Write trap**: non-GET/HEAD requests get 404 and increment `writeAttempts()`; the tests assert it stays at 0 for the client.
- **Errors**: empty repository → 409 for commit endpoints; unknown commit → 422 with `errors[]`; unknown ref for contents → 404 `No commit found for the ref ...`.

## Testing and verification

```
node --test tools/nx-bridge/github-client/test/*.test.mjs
git diff --check
wc -l tools/nx-bridge/github-client/**/*.{mjs,js,ts,md}
```

The suites use only the fake server or inline transports; no test opens a
socket. Credentials in tests are assembled at runtime from plain words so no
token-shaped literal exists in the tree. `test/hygiene.test.mjs` applies the
`git diff --check` whitespace rules to every file in this package and checks
that this README names every endpoint, write operation and reason code.

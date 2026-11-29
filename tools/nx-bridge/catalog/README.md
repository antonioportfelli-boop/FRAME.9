# nx-bridge catalog (BUILD-NX L09)

System of record, inside this lane, for the GitHub repositories, Netlify sites
and OpenAI mock models that the BUILD-NX wave works with, plus the bindings
between them.

- `apiVersion`: `nx-integration/v1`
- `operational`: always `false`. Nothing in this package deploys, merges,
  pushes, publishes, or calls a live API.
- Zero dependencies. Node built-ins only (`node:crypto` through the copied
  kernels). Tests use `node --test`.
- Every public function is total: it returns a value for any input and never
  throws to its caller.

## Layout

| path | contents |
|---|---|
| `index.mjs` | public entry point; re-exports everything below |
| `src/catalog.mjs` | `createCatalogService()` — the service façade |
| `src/records.mjs` | record normalizers for `repo`, `site`, `model`, `binding` |
| `src/validate.mjs` | format validators (SHA, branch, repo ref, Netlify ids, URLs, timestamps) |
| `src/catalog-state.mjs` | immutable state, digests, memoized lookup indexes |
| `src/snapshot.mjs` | snapshot parsing and `planSnapshot()` (merge / replace, policy locks) |
| `src/policy.mjs` | do-not-target helpers, PR target checks, side-effect denial |
| `src/bindings.mjs` | binding rules, production-target conflicts, deploy-preview metadata |
| `src/integrity.mjs` | catalog-wide integrity checks |
| `src/query.mjs` | search / filter / sort / facet |
| `src/diff.mjs` | field-level diff between catalog versions |
| `src/export.mjs` | JSON export/import with digests; markdown tables |
| `src/models.mjs` | model selection and the ChatGPT (OpenAI adapter, mock-only) bridge |
| `src/refresh.mjs` | refresh proposals from injected GitHub / Netlify / OpenAI clients |
| `src/webhooks.mjs` | verified webhook → catalog event / proposal |
| `src/reason-codes.mjs` | the reason code table below, as data |
| `fixtures/survey-2026-11-29.mjs` | the 2026-11-29 survey snapshot (deep-frozen) |
| `_common/*.mjs` | unmodified copies of the frozen nx-integration/v1 kernels |
| `test/*.test.mjs` | `node --test` suites; no network |

## Quick start

```js
import { createCatalogService } from './tools/nx-bridge/catalog/index.mjs'

const catalog = createCatalogService({
  seed: 'my-seed',                       // request ids and digests derive from it
  clock: () => '2026-11-29T06:30:00+02:00', // inject for determinism
})

catalog.workTarget('antonioportfelli-boop/FRAME.9').output
// { repo: 'antonioportfelli-boop/FRAME.9', branch: 'Forge.-9', sha: '1ca4dcb9…' }

catalog.checkTarget({ repo: 'antonioportfelli-boop/KRATT-PRIME' }).reason // 'do_not_target'
catalog.search('kind:site sso:true').output.items[0].name                // 'architect-3xtrinity'
catalog.deploy({ humanApproved: true }).reason                           // 'denied_side_effect'
```

## Envelope

Every service method returns the frozen nx-integration/v1 envelope built by
`_common/integration-api.mjs`:

```
{ operational: false, status: 'ok'|'reject'|'fail_closed',
  action: 'read'|'preview_meta'|'complete'|'deny',
  output, receipt, reason, repro: { seed, apiVersion }, digest }
```

`output` is a deep-frozen JSON copy; mutating it throws in strict mode and
never affects the catalog. `digest` is
`sha256(canonicalize({ requestId, action, seed, output, reason }))`.

- `status: 'ok'` — the call succeeded. `reason` may still be a warning code
  (`production_target_conflict`, `sso_required`, `refresh_partial`) or an
  info code (`no_change`, `mock`).
- `status: 'reject'` — input understood and refused (`not_found`,
  `do_not_target`, `policy_locked`, …). `output` may explain why.
- `status: 'fail_closed'` — refused for safety (`denied_side_effect`,
  `malformed_input`, `transport_forbidden`, `http_403`, …). Do not retry
  automatically.

## Records

All records are normalized, deep-frozen plain objects with a stable `id`.
Arrays in a state are sorted by `id`, so equal catalogs serialize to equal
bytes.

### `repo` — id `repo:<owner>/<name>`

| field | type | rule |
|---|---|---|
| `owner`, `name`, `fullName` | string | GitHub login / repo name rules; `fullName === owner/name` |
| `ownerType` | `user` \| `org` | |
| `defaultBranch` | string | valid git branch name |
| `defaultHeadSha` | string \| null | 40 lowercase hex if present |
| `workTarget` | `{ branch, sha }` \| null | required for `in_wave` + `allowed`; forbidden otherwise |
| `fork`, `parent` | boolean, string \| null | only forks carry a parent |
| `wave` | `in_wave` \| `catalog_only` \| `out_of_wave` | |
| `targetPolicy` | `allowed` \| `do_not_target` | |
| `policyLocked` | boolean | defaults to true for `do_not_target` |
| `notes`, `tags`, `headTime`, `surveyedAt` | | notes ≤ 500 chars; ≤ 16 tags `[a-z0-9_-]`; ISO-8601 with zone |

Repo lookups are case-insensitive (`ANTONIOPORTFELLI-BOOP/frame.9` finds
FRAME.9) and accept `https://github.com/…(.git)` and `git@github.com:…` forms.

### `site` — id `site:<siteId>`

| field | type | rule |
|---|---|---|
| `siteId` | string | lowercase UUID |
| `name` | string | Netlify slug |
| `teamId` | string | 24 lowercase hex |
| `primaryUrl` | string | public http(s), no credentials/query/fragment; a `*.netlify.app` host must equal `<name>.netlify.app` |
| `customDomain` | boolean | derived: true when `primaryUrl` is not `*.netlify.app` |
| `currentDeploy` | `{ id, state }` | 24 hex id; Netlify deploy state |
| `ssoRequired`, `claimed` | boolean | |
| `role` | `product` \| `platform` \| `internal` \| `unknown` | |

### `model` — id `model:<modelId>`

`provider: 'openai'`, `source: 'mock'` and `live: false` are fixed; a record
that claims otherwise is rejected with `operational_denied`. Fields: `modelId`,
`family`, `tier` (`flagship`/`general`/`small`/`reasoning`), `capabilities`
(must include `chat`; from `chat`, `tools`, `vision`, `json_mode`,
`reasoning`), `aliases`, `mockMaxTokens` (1…32768). Tier and capability flags
are routing metadata for the deterministic mock, not claims about the live
API.

### `binding` — id `binding:<slug>`

| field | rule |
|---|---|
| `type` | `repo_site` or `repo_model` |
| `repo` | owner/name of a catalog repo |
| `siteId` | `repo_site` only; null means "no deploy target" |
| `modelId` | `repo_model` only |
| `deployMode` | `none` (no site), `preview_only` or `manual` (with a site); `repo_model` is always `none` |
| `productionBranch` | optional, needs a site |
| `autoDeploy` | always `false`; anything else is `auto_deploy_denied` |
| `rule` | 1–200 chars stating the rule |

## The 2026-11-29 survey fixture

`fixtures/survey-2026-11-29.mjs` (surveyed 06:15–06:18 Europe/Tallinn, UTC+2)
records 13 repos, 3 Netlify sites, 4 mock models and 3 bindings:

- `antonioportfelli-boop`: FRAME.9 (default `main` @ `0582934`, **work target
  `Forge.-9` @ `1ca4dcb`**), KRATT-PRIME (fork, do-not-target, locked),
  Frame-3.9-Main-Hub (`main` @ `9ed05c9`, catalog only), forbidden-ai-setup and
  jubilant-space-meme (out of wave).
- `3XTRINITY-CORPORATION-AND-SOFTWARE`: STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-
  (`main` @ `1da5fd8`), STEEL-AURA-ULTIMA (`main` @ `4a43a64`), APEX-OFFER-DESK
  (`main` @ `3662363`) in wave; KRATT-PRIME (do-not-target, locked), `main`,
  ETHER.-NET9, the AURA visualizer and RIPPLE wake-canvas repos out of wave.
- Netlify team `6aab12175fc98a1f679e1853`: kratt-fabric, architect-3xtrinity
  (SSO required), apex-offer-desk (product).
- Models: `gpt-4.1`, `gpt-4o`, `gpt-4o-mini`, `o4-mini` (mock ids only).
- Bindings: `apex-offer-desk-site` (APEX ↔ apex-offer-desk, `preview_only`,
  production branch `main`), `frame9-no-deploy` (FRAME.9, no site),
  `frame9-mock-model` (FRAME.9 → `gpt-4o-mini`, the kernel's mock fallback).

The fixture is data, not a live scrape. Update the catalog by passing a new
snapshot to `applySnapshot()`.

## Snapshots

```
{ format: 'nx-catalog-snapshot/v1', snapshotId, surveyedAt, source?,
  mode?: 'replace' | 'merge', repos?, sites?, models?, bindings?,
  remove?: [recordId] }     // remove: merge mode only
```

`planSnapshot(current, snapshot, { allowStale })` validates everything and
returns `{ ok, reason, state, errors, warnings, changed }` without mutating
anything. Rules, in order:

1. Structure and every record must validate (`invalid_snapshot`, or the most
   specific code: `sha_format`, `auto_deploy_denied`, `operational_denied`,
   `duplicate_id`, …).
2. `surveyedAt` older than the current catalog → `stale_snapshot` unless
   `allowStale: true`.
3. Policy locks: a `policyLocked` repo cannot change `targetPolicy`, unlock, or
   disappear (`policy_locked`). Any repo named KRATT-PRIME, under any owner,
   must be `do_not_target`.
4. The resulting state must pass `checkIntegrity()` (no dangling binding
   references, no duplicates, no bindings to do-not-target repos).
5. Identical records → `no_change`; the version is not bumped.

In merge mode a repo whose name differs only in case replaces the existing
record instead of duplicating it.

## Target policy

`checkTarget(state, { repo, base?, baseSha? })` decides whether a PR may target
`repo`. Order of checks and reason codes:

| check | reason |
|---|---|
| repo reference unparsable, bad branch name | `malformed_input` |
| name is KRATT-PRIME (static list, any owner, any URL form) | `do_not_target` |
| not in the catalog | `unknown_repo` |
| record `targetPolicy: do_not_target` | `do_not_target` |
| `wave: out_of_wave` | `out_of_wave` |
| `wave: catalog_only` (no work target) | `catalog_only` |
| `base` is the default branch but the work target is elsewhere (FRAME.9 `main`) | `main_target_denied` |
| `base` ≠ work-target branch, or `baseSha` ≠ pinned SHA | `base_mismatch` |
| `baseSha` not 40 lowercase hex | `sha_format` |
| otherwise | `ok` with `{ branch, sha }` |

`isDoNotTarget(ref, state?)` is true for the static list and for any record
marked `do_not_target`. The static list lives in code so no snapshot or import
can lift it. `resolveWorkTarget(state, ref)` returns `{ repo, branch, sha }` or
null. `isProtectedDefault(state, ref, branch)` flags default branches that are
not the work target.

## Bindings

- `WAVE_BINDING_RULES` / `checkWaveRules(state)`: APEX-OFFER-DESK must bind to
  apex-offer-desk with `preview_only`; FRAME.9 must have an explicit
  no-site binding and no site binding.
- Production deploy target key: `<repo lowercase>#<productionBranch>`. When two
  bindings point the same key at **different sites**,
  `detectProductionConflicts()` returns a `production_target_conflict`
  warning. It is a warning only: snapshots still apply and integrity stays ok.
- `detectSsoWarnings()` warns when a binding points at an SSO-protected site.
- `previewPlan(state, { repo, prNumber | branch })` predicts deploy-preview
  metadata (`https://deploy-preview-<n>--<site>.netlify.app`, or
  `<branch-slug>--<site>` for branch deploys) with `willDeploy: false`. FRAME.9
  answers `no_deploy_target`; KRATT-PRIME answers `do_not_target`.

## Integrity

`checkIntegrity(state)` → `{ ok, errors, warnings, issues }`, sorted
errors-first then by code, id, field. Checks:

- every record round-trips through its normalizer (`invalid_record`,
  `sha_format`);
- duplicate ids, case-insensitive repo names, site names, deploy ids, model ids
  and aliases (`duplicate_id`);
- static do-not-target repos carry `do_not_target` (`policy_locked`); no work
  target on a do-not-target repo;
- binding references exist (`dangling_reference`), never point at a
  do-not-target repo, never auto-deploy;
- warnings: default-branch work target whose SHA differs from the default head
  (`base_mismatch`), fork parent outside the catalog, production target
  conflicts, SSO.

SHA checks are format checks only. `shaInventory(state)` lists every SHA field.

## Query language

`searchRecords(stateOrRecords, query)` accepts a string or an object.

```
word "two words"         free text, AND-ed, case-insensitive
key:value key:a,b        filter; repeated values OR together
-key:value               exclude
sort:field sort:-a,b     sort (default: relevance desc when text is present, then id)
limit:N offset:N         page (1 ≤ limit ≤ 500, default 50)
```

Filters: `kind`, `owner`, `name`, `wave`, `policy` (`allowed`,
`do-not-target`), `type` (binding type or owner type), `sso`, `tag`, `tier`,
`capability`, `state` (deploy state), `role`, `fork`, `deploy` (deploy mode),
`repo`, `site`, `model`, `has` (`worktarget`, `sha`, `site`, `model`, `notes`,
`parent`). Sort fields: `id`, `kind`, `name`, `owner`, `fullName`, `wave`,
`targetPolicy`, `defaultBranch`, `headTime`, `siteId`, `currentDeploy.state`,
`modelId`, `tier`, `mockMaxTokens`, `slug`, `type`, `repo`, `deployMode`,
`relevance`.

Object form: `{ text, filters, exclude, sort, limit, offset }`.
`parseQuery()` / `formatQuery()` round-trip. `facet(source, field)` counts
values (arrays count each element; paths through a null parent are skipped).

## Service API (`createCatalogService(options)`)

Options: `snapshot` (default: the survey fixture), `seed`, `clock`,
`auditSink` (`{ append(entry), list() }`, memory by default), `receiptSecret`
(HMAC key for signed deny receipts; omit for unsigned/no receipts).

If the initial snapshot is invalid the service still constructs; `status()`
reports `initError` and every read fails closed with `invalid_snapshot` until
a valid `applySnapshot()` or `importJson()`.

| method | returns (`output`) | notable reasons |
|---|---|---|
| `status()` | version, digest, counts, `initError`, audit length | |
| `get(id)` | record | `not_found`, `malformed_input` |
| `getRepo(ref)` / `getSite(ref)` / `getModel(ref)` / `getBinding(ref)` | record | `not_found` |
| `list(kind, query?)` | `{ items, total, query }` | `unknown_kind`, `query_invalid` |
| `search(query)` | `{ items, total, query }` | `query_invalid` |
| `facets(field)` | `{ field, values }` | `malformed_input` |
| `bindingsFor(ref)` | `{ ref, kind, bindings }` | `not_found` |
| `checkTarget({ repo, base?, baseSha? })` | `{ allowed, repo, base, baseSha }` | see target policy |
| `workTarget(ref)` | `{ repo, branch, sha }` | `do_not_target`, `out_of_wave`, `catalog_only`, `unknown_repo` |
| `doNotTarget(ref)` | `{ ref, doNotTarget }` | |
| `preview({ repo, prNumber \| branch })` | preview plan (`action: preview_meta`) | `no_deploy_target`, `sso_required` |
| `integrity()` | `{ ok, errors, warnings, shas }` | `invalid_record` |
| `conflicts()` | `{ production, sso }` | `production_target_conflict` (status ok) |
| `waveRules()` | `{ ok, results }` | `invalid_record` |
| `applySnapshot(snapshot, { allowStale? })` | `{ catalogVersion, changed, summary, policyTouched, warnings }` | `no_change`, `policy_locked`, `stale_snapshot`, `auto_deploy_denied`, … |
| `history()` | version metadata list | |
| `diff(from?, to?)` | diff + `lines` + `policyTouched` | `version_not_found` |
| `exportJson({ version?, pretty? })` | `{ document, json }` | `version_not_found` |
| `importJson(jsonOrDoc, { allowStale? })` | `{ catalogVersion, changed }` | `digest_mismatch`, `unsupported_format`, `operational_denied`, `policy_locked` |
| `table(kind)` | `{ kind, markdown }` | `unknown_kind` |
| `ask(adapter, { question, repo?, model?, maxTokens?, seed? })` | mock completion (`action: complete`) | `mock`, `over_budget`, `denied_side_effect`, `transport_forbidden` |
| `refreshGithub(client, { repos?, surveyedAt, updatePins? })` | `{ proposal, failures, drift, calls }` | `refresh_partial`, `refresh_failed`, `http_403`, `transport_forbidden` |
| `refreshNetlify(client, { surveyedAt, includeNew? })` | `{ proposal, failures, unknownSites, calls }` | same |
| `refreshOpenai(adapter, { surveyedAt })` | `{ proposal, added }` | `transport_forbidden` |
| `webhook(rawBody, headers, { secret, now, seenNonces, windowMs })` | `{ event, proposal, receiptId }` | `signature_invalid`, `replay`, `timestamp_window`, `drift`, `ignored`, `do_not_target` |
| `audit.list()` / `audit.verify()` / `audit.length()` | hash-chained audit log | |

Refresh and webhook methods return **proposals** (merge-mode snapshots). They
never apply them; pass a proposal to `applySnapshot()` to adopt it.

### Denied methods

These exist so callers get an explicit, audited refusal instead of a missing
function. Each returns `fail_closed` / `deny` / `denied_side_effect` whatever
its arguments (`humanApproved`, tokens, `force` change nothing), writes a
`deny` audit entry, and — when `receiptSecret` is set — attaches a signed
`nx.deny` receipt.

| method | operation |
|---|---|
| `deploy` | `deploy` |
| `publish` | `publish` |
| `rollback` | `rollback` |
| `merge` | `merge` |
| `pushMain` | `push_main` |
| `forcePush` | `force_push` |
| `createRelease` | `create_release` |
| `setEnv` | `set_env` |
| `deleteSite` | `delete_site` |
| `enableIntegration` | `enable_integration` |
| `enableAutoDeploy` | `enable_auto_deploy` |
| `setOperational` | `set_operational` |
| `openPr` | `open_pr` |
| `createSite` | `create_site` |
| `linkSite` | `link_site` |
| `writeUpstream` | `write_upstream` |
| `liveComplete` | `live_openai` |
| `githubWrite` | `github_write` |

## Integrations (injected only)

- **GitHub** — `refreshRepos()` / `refreshGithub()` take a client built from
  `_common/github-client.mjs` with an injected `transport.request()`. It reads
  `GET /repos/{owner}/{repo}` and `GET …/branches/{branch}` only. Do-not-target
  repos are never read. A 403 stops the refresh immediately (one attempt, no
  credential retry). Work-target pins are not moved unless `updatePins: true`;
  differences are reported as `drift`.
- **Netlify** — `refreshSites()` / `refreshNetlify()` take a client from
  `_common/netlify-client.mjs` and call `getProjects` only. Unknown sites are
  listed in `unknownSites` and proposed only with `includeNew: true`.
  Catalog-only fields (`role`, `notes`, `tags`, `ssoRequired`) survive a
  refresh unless the API body states them.
- **ChatGPT / OpenAI** — `askCatalog()` / `ask()` build a redacted prompt from
  catalog context and call the injected `_common/openai-adapter.mjs` adapter in
  mock mode. `mode: 'live'` or any adapter result whose `source` is not
  `mock` is `denied_side_effect`. Token accounting is `4 + ceil(chars / 4)` per
  message, capped by the model's `mockMaxTokens`.
- **Webhooks** — `ingestWebhook()` / `webhook()` verify with the kernel's
  `verifyWebhook` (HMAC-SHA256, 5-minute window, nonce replay), then map
  `github.push` (default branch → proposed `defaultHeadSha`; work-target
  branch → `drift`, pin unchanged), `netlify.deploy` (ready → proposed
  `currentDeploy`) and `netlify.deploy_preview` (informational).

Construct clients with an explicit `env` (tests use `env: {}`). The kernel
constructors default `env` to `process.env`; the catalog never constructs a
client itself and never reads the environment.

### Kernel notes

`_common/` holds byte-identical copies of `/workspace/command/build-nx/shared/*.mjs`
(sha256 pinned in `test/safety.test.mjs`). One behaviour of the frozen kernel
matters here: `verifyWebhook()` returns a rebuilt receipt whose
`payloadRedacted` is always `{}` (it re-derives it from a `payload` field the
wire body does not carry). The signature is checked over the wire body's own
`payloadRedacted`, so `ingestWebhook()` interprets the verified wire body
(re-redacted) instead of the rebuilt receipt.

## Export format (`nx-catalog/v1`)

```
{ format: 'nx-catalog/v1', apiVersion: 'nx-integration/v1', operational: false,
  catalogVersion, snapshotId, surveyedAt, source, counts, recordsDigest,
  records: { repos, sites, models, bindings },
  versions?: [{ version, recordsDigest, snapshotId, surveyedAt }],
  documentDigest }
```

`recordsDigest = sha256(canonicalize({ repos, sites, models, bindings }))`;
`documentDigest = sha256(canonicalize(document without documentDigest))`.
`toJson()` sorts keys at every level, so output is byte-stable. `importCatalog()`
rejects other formats, `operational !== false`, secret-shaped values, digest
mismatches, and anything `planSnapshot()` would reject — including a re-signed
document that relaxes KRATT-PRIME.

## Determinism and audit

- Request ids are `nxq_<sha256(seed:counter)[0:24]>` unless the caller passes
  `requestId`. Same seed + same call sequence ⇒ byte-identical envelopes.
- Inject `clock` for stable timestamps in audit entries, history and receipts.
- Each call appends one audit entry (`client_call`, `deny`, `mock`, `webhook`
  or `error`) holding only `{ method, status, reason, digest }` — never
  arguments, secrets or tokens. `audit.verify()` checks the hash chain.

## Reason codes

`kernel` codes come from the frozen nx-integration/v1 kernels; `catalog` codes
are added by this lane.

| code | severity | origin | meaning |
|---|---|---|---|
| `ok` | info | kernel | Call succeeded. |
| `mock` | info | kernel | Result came from a deterministic mock, not a live service. |
| `missing_token` | fail_closed | kernel | A live path needed a credential that is not configured. |
| `denied_side_effect` | fail_closed | kernel | A side-effecting operation was requested; every side effect is denied this wave. |
| `malformed_input` | fail_closed | kernel | Input was missing, of the wrong type, or structurally invalid. |
| `transport_forbidden` | fail_closed | kernel | No transport was injected, so no network call was attempted. |
| `transport_error` | fail_closed | kernel | The injected transport threw; the error was swallowed. |
| `http_403` | fail_closed | kernel | Upstream answered 403. One attempt only; no credential retry. |
| `signature_invalid` | fail_closed | kernel | Webhook signature missing or wrong. |
| `replay` | fail_closed | kernel | Webhook nonce was already seen. |
| `timeout` | fail_closed | kernel | The injected transport timed out. |
| `http_401` | reject | kernel | Upstream answered 401 (credential missing or not accepted). |
| `http_404` | reject | kernel | Upstream answered 404. |
| `http_409` | reject | kernel | Upstream answered 409. |
| `http_422` | reject | kernel | Upstream answered 422. |
| `http_429` | reject | kernel | Upstream answered 429 (rate limited). |
| `secret_in_prompt` | fail_closed | kernel | Prompt contained a secret-shaped value; it was not echoed. |
| `timestamp_window` | reject | kernel | Webhook timestamp is outside the verify window. |
| `not_found` | reject | catalog | No record with that id exists in the catalog version queried. |
| `unknown_kind` | reject | catalog | Record kind is not one of repo, site, model, binding. |
| `invalid_record` | reject | catalog | A record failed field validation; see output.errors. |
| `invalid_snapshot` | reject | catalog | A snapshot failed validation; nothing was applied. |
| `duplicate_id` | reject | catalog | Two records in the same snapshot share an id. |
| `dangling_reference` | reject | catalog | A binding references a repo, site or model that is not in the catalog. |
| `policy_locked` | reject | catalog | A snapshot tried to relax a locked target policy (e.g. KRATT-PRIME). |
| `auto_deploy_denied` | fail_closed | catalog | A binding tried to enable auto-deploy; auto-deploy is off this wave. |
| `operational_denied` | fail_closed | catalog | A caller tried to flip operational to true. |
| `do_not_target` | reject | catalog | The repository is on the do-not-target list this wave. |
| `out_of_wave` | reject | catalog | The repository is recorded but has no lane this wave. |
| `catalog_only` | reject | catalog | The repository is recorded for reference only and is not a work target. |
| `unknown_repo` | reject | catalog | The repository is not in the catalog. |
| `main_target_denied` | reject | catalog | Work must not target the default branch for this repository. |
| `base_mismatch` | reject | catalog | Requested base branch or SHA differs from the catalog work target. |
| `sha_format` | reject | catalog | A commit SHA is not 40 lowercase hex characters. |
| `version_not_found` | reject | catalog | Requested catalog version is not in history. |
| `digest_mismatch` | fail_closed | catalog | Exported document digest does not match its records. |
| `unsupported_format` | reject | catalog | Export document format or apiVersion is not supported. |
| `query_invalid` | reject | catalog | Query string or filter object could not be parsed. |
| `production_target_conflict` | warn | catalog | Two sites bind the same production deploy target. Warning only. |
| `sso_required` | warn | catalog | Site requires SSO; preview URLs are not publicly reachable. |
| `stale_snapshot` | reject | catalog | Snapshot surveyedAt is older than the current catalog. |
| `no_change` | info | catalog | Snapshot produced a catalog identical to the current one; version not bumped. |
| `refresh_partial` | warn | catalog | A refresh read some sources but not all; see output.failures. |
| `refresh_failed` | reject | catalog | A refresh read nothing usable; see output.failures. |
| `no_deploy_target` | reject | catalog | The repository has no Netlify site binding this wave. |
| `over_budget` | reject | catalog | Prompt token estimate exceeds the model mock budget. |
| `drift` | warn | catalog | Observed branch head differs from the pinned work target; the pin was not moved. |
| `ignored` | info | catalog | Verified webhook event is not catalog-relevant. |

## Verify

```
node --test tools/nx-bridge/catalog/**/*.test.mjs
git diff --check
wc -l tools/nx-bridge/catalog/**/*.{mjs,js,ts,md,json}
```

Tests never touch the network: transports are in-memory fakes, `fetch` is
replaced by a tripwire in the no-network tests, and every client is built with
`env: {}`.

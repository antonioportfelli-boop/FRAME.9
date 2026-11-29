# nx-bridge / schema — JSON Schema family and zero-dependency validator

`apiVersion`: **`nx-integration/v1`** (pinned). `operational`: **always `false`**.

This package is the BUILD-NX L03 lane. It defines a Draft 2020-12 JSON Schema for every artefact in
`INTEGRATION-API.md` (result envelope, receipts, webhook headers, GitHub transport request/response,
Netlify project/deploy metadata, OpenAI complete request/response, audit entries, catalog records,
orchestrator events, reason codes, token state) and ships an in-tree validator with no npm
dependencies, so the FRAME.9 root `package.json` stays untouched.

Nothing in this package performs network I/O, reads `process.env`, spawns processes or writes files.
Schema documents are read from `schemas/` with `node:fs` at registry construction; remote `$ref`s are
never fetched (`ref_remote_denied`). Side-effecting operations exist only to deny.

## Layout

| path | contents |
|------|----------|
| `src/index.mjs` | Public API (envelope-returning, never throws) and re-exports |
| `src/validator.mjs` | Draft 2020-12 assertion validator: keywords, `$ref`, `$anchor`, embedded `$id`, budgets |
| `src/formats.mjs` | Format assertions (`uri`, `date-time`, `sha256-hex`, `uuid`, nx-specific formats) |
| `src/meta.mjs` | Meta-checker enforcing the supported keyword subset |
| `src/registry.mjs` | Pinned registry, schema loading, name → `$id` mapping |
| `src/hostile.mjs` | Iterative hostile-input inspector (prototype keys, lone surrogates, cycles, limits) |
| `src/safe-json.mjs` | Strict JSON reader (duplicate keys, escaped lone surrogates, bounded depth) |
| `src/semantic.mjs` | Digest, audit hash-chain and receipt HMAC verification |
| `src/migrate-report.mjs` | Report-only migration planner (never mutates) |
| `src/reason-codes.mjs`, `src/error-codes.mjs` | Normative code catalogues |
| `src/pointer.mjs`, `src/equal.mjs`, `src/format-errors.mjs` | RFC 6901 pointers, JSON equality, error rendering |
| `schemas/*.json` | The schema family, `$id` base `https://nx-bridge.invalid/schema/v1/` |
| `fixtures/*.mjs` | Golden valid/invalid fixtures, hostile-input generators |
| `test/*.test.mjs` | `node --test` suites |
| `_common/*.mjs` | Verbatim copies of `/workspace/command/build-nx/shared/*.mjs` (contract kernels) |

The `.invalid` TLD (RFC 2606) is deliberate: schema ids are names, not fetchable URLs.

## Public API (`src/index.mjs`)

Every function below returns a frozen result envelope
`{ operational:false, status, action, output, receipt, reason, repro:{ seed, apiVersion }, digest }`
built by `_common/integration-api.mjs`, and never throws. `opts.seed` and `opts.requestId` (strings)
feed `repro.seed` and the digest; non-strings are coerced to `''`.

| function | ok output | non-ok reasons |
|----------|-----------|----------------|
| `validateArtefact(name, value, opts)` | `{ schema, apiVersion, valid:true, errorCount:0, counts:{}, errors:[] }` | `malformed_input` (reject, output carries `errors`), `hostile_input` (fail_closed), `schema_unknown` (reject) |
| `validateRawJson(name, text, opts)` | as above, after strict parsing | `malformed_input` (`json_syntax`), `hostile_input` (duplicate key, lone surrogate, depth, size) |
| `checkEnvelope(env, { envelopeRequestId })` | `{ schema:'envelope', valid:true, digestVerified:true }` | `malformed_input` (shape or `digest_mismatch`), `version_unpinned` |
| `checkAuditChain(entries)` | `{ schema:'audit-entry#chain', valid:true, length, chainVerified:true }` | `malformed_input` (`chain_seq_gap`, `chain_prev_mismatch`, `digest_mismatch`) |
| `checkSignedReceipt(receipt, { secret })` | `{ schema:'receipt#signedReceipt', valid:true, signatureVerified:true }` | `missing_token` (no secret injected), `signature_invalid`, `malformed_input` |
| `migrateReport(doc, { schema })` | frozen report (see below) | `hostile_input`, `schema_unknown`, `version_unpinned` |
| `describeRegistry()` | `{ apiVersion, healthy, schemas, ids, anchorCount }` | — |
| `denied.registerRemoteSchema` / `fetchSchema` / `publishRegistry` / `writeFixtures` / `enableLiveValidation` / `setOperational` | — | always `denied_side_effect`, `action:'deny'`, `status:'fail_closed'`, whatever the arguments |

`name` is a registry name, optionally with a fragment: `envelope`, `receipt#signedReceipt`,
`audit-entry#chain`, `github-response#clientOutput`, `common#/$defs/uuid`, or an absolute pinned `$id`.

Output never contains instance values: errors are projected to `{ code, instancePath, schemaPath, keyword }`
and passed through the kernel `redactValue`, so a secret-shaped key cannot leak through an error path.

Lower-level (non-envelope) exports, also never throwing:

- `createValidator({ schemas, formats, limits, stepBudget, unknownFormat })` → `{ validate(target, value, { maxErrors }), has(uri), ids(), anchors(), limits }`.
  `validate` returns `{ valid, errors, stats:{ steps, nodes } }`.
- `validateOnce(schema, value, options)` — one-shot convenience.
- `createRegistry({ extraSchemas, limits, stepBudget })`, `pinnedRegistry()`, `toSchemaUri(name)`, `SCHEMA_NAMES`, `SCHEMA_FILES`.
  Extra schemas must use an absolute `$id` outside the pinned base; an extra that fails the meta-check makes the
  registry unhealthy and every `validate` fails closed with `schema_invalid`.
- `checkSchema(doc)` — meta-check; `SUPPORTED_KEYWORDS`, `UNSUPPORTED_KEYWORDS`.
- `safeParseJson(text, { maxLength, maxDepth, maxStringBytes })` → `{ ok, value, errors }`.
- `inspectInstance(value, limits)` → `{ ok, aborted, errors, stats }`.
- `verifyEnvelopeDigest`, `verifyAuditChain`, `verifyReceiptSignature`, `verifyApiVersion`, `envelopeDigest`.
- `formatErrors`, `countByCode`, `groupByPath`, `primaryErrors`, `toLogRecord`.
- `REASON_CODES`, `describeReason`, `isReasonCode`, `reasonAllowsStatus`, `renderReasonTable`; `ERROR_CODES`, `describeError`.

### Example

```js
import { validateArtefact, checkSignedReceipt } from './tools/nx-bridge/schema/src/index.mjs'

const res = validateArtefact('envelope', someEnvelope, { seed: 's1', requestId: 'r1' })
if (res.status !== 'ok') console.log(res.reason, res.output?.errors)

// Secret is injected by the caller (tests use a fixture secret); it is never echoed.
checkSignedReceipt(receipt, { secret: injectedSecret })
```

## Validator semantics

Implemented Draft 2020-12 keywords: `$schema $id $anchor $ref $defs $comment`, annotations
(`title description default examples deprecated readOnly writeOnly`), `type const enum`,
`properties patternProperties additionalProperties required propertyNames minProperties maxProperties
dependentRequired dependentSchemas`, `minLength maxLength pattern format`,
`minimum maximum exclusiveMinimum exclusiveMaximum multipleOf`,
`prefixItems items contains minContains maxContains minItems maxItems uniqueItems`,
`allOf anyOf oneOf not if then else`, and boolean schemas.

Normative rules:

1. `format` is an **assertion**. An unregistered format is `format_unknown` (configurable to ignore).
2. `minLength`/`maxLength` count Unicode code points; `pattern` is ECMA-262 with the `u` flag, unanchored.
3. `$ref` resolves against the current base URI (embedded `$id` switches base). JSON-pointer fragments follow
   own properties only, so `#/__proto__` never reaches `Object.prototype`. Anchors resolve within the
   resource that declares them. `http(s)` documents outside the registry are `ref_remote_denied`; other
   misses are `ref_unresolved`. A `$ref` chain that revisits the same target at the same instance path is `ref_cycle`.
4. Unsupported keywords (`$dynamicRef`, `$dynamicAnchor`, `$vocabulary`, `unevaluated*`, `content*`, draft-07
   `definitions`/`dependencies`/`additionalItems`) are rejected by the meta-checker rather than ignored.
5. Before any keyword runs, the instance is inspected iteratively. Prototype keys, lone surrogates (in keys or
   values), cycles, non-JSON values (functions, `undefined`, `NaN`, `Infinity`, BigInt, symbols, class
   instances, accessors, array holes) and limit breaches (`maxDepth` 64, `maxNodes` 100 000,
   `maxStringBytes` 1 MiB) fail the whole validation with hostile codes.
6. Each call has a step budget (default 1 000 000 keyword evaluations). Exhaustion is `budget_exceeded`
   (fail closed), which bounds exponential `anyOf`/`oneOf` nesting. Schema graphs are indexed once per
   distinct node, so shared subtrees do not blow up indexing.
7. Error records: `{ code, instancePath, schemaPath, keyword, params, message }`. `instancePath` is an
   RFC 6901 pointer into the instance; `schemaPath` is `<resource-uri>#<pointer-to-keyword>`. `params`
   carry limits, property names and branch summaries but never instance values. Composite keywords add a
   wrapper (`all_of_failed`, `if_then_failed`, `if_else_failed`) after the specific errors; `anyOf`/`oneOf`
   report a single error with up to 3 branch summaries per branch.

## Registry and version pin

`pinnedRegistry()` loads the 15 documents in `schemas/`, meta-checks them, checks each `$id` equals
`https://nx-bridge.invalid/schema/v1/<file>`, deep-freezes them and refuses to serve if any check fails.
`PINNED_API_VERSION` must equal the kernel `NX_API_VERSION` (`PIN_AGREES`). `common.json#apiVersion` is
`const: "nx-integration/v1"`; any other declared version is `version_mismatch` / `version_unpinned`.

| name | `$id` file | covers |
|------|-----------|--------|
| `common` | `common.json` | shared scalars, `redactedObject`, `repro`, `tokenState` |
| `reason-code` | `reason-code.json` | envelope `reason` |
| `envelope` | `envelope.json` | result envelope + status/action/reason consistency rules |
| `receipt` | `receipt.json` | `NxReceipt`, `#signedReceipt`, source/type agreement |
| `webhook-headers` | `webhook-headers.json` | inbound header map; credential headers forbidden |
| `github-request` | `github-request.json` | injected-transport request (`GET`/`HEAD` only), `#writeMethod`, `#readMethod` |
| `github-response` | `github-response.json` | transport response, `#clientOutput`, `#repo`, `#branch`, `#rateLimit` |
| `netlify-project` | `netlify-project.json` | project metadata (no e-mail, no env), `#fixture`, `#transportRequest` |
| `netlify-deploy` | `netlify-deploy.json` | deploy metadata, `#deployState`, `#previewMeta` |
| `openai-request` | `openai-request.json` | `complete()` input; secret-shaped content rejected |
| `openai-response` | `openai-response.json` | mock vs transport output (`oneOf`), `#chatCompletion` |
| `audit-entry` | `audit-entry.json` | hash-chained entry, `#chain`, `#verifyResult` |
| `catalog-record` | `catalog-record.json` | repo/site/model records; FRAME.9 targets `Forge.-9`; KRATT-PRIME never a target |
| `orchestrator-event` | `orchestrator-event.json` | plan/step/deny/complete/error events, `#stream` |
| `token-state` | `token-state.json` | public token state (presence + 12-hex fingerprint only) |

## migrate-report

`migrateReport(doc, { schema })` validates `doc` against the pinned schema and lists steps
`{ op, path, note, manual, to?, value?, suggested? }` with `op` ∈ `rename | move | set | add | remove | review`.
It recognises the BUILD-25K KRATT engine result (`repro.apiVersion: "kratt-engine/v1"`) and plans
`provenanceDigest → digest` (recompute), moving engine payload keys under `/output`, and pinning the version.
The report carries `inputDigest` and `digestAfter` (sha256 of the canonical input before and after) and
`mutated:false`; it never returns a transformed document. Applying a migration is out of scope this wave.

## Reason codes (normative)

Every `reason` an `nx-integration/v1` envelope may carry. `statuses` lists the envelope statuses the code may
accompany; `retry` says whether a caller may retry without human input. Codes of the form `http_<3 digits>`
not listed here are generic upstream statuses with `statuses: reject`, `retry: no`. This table is generated
from `src/reason-codes.mjs` and a test fails if they drift; `schemas/reason-code.json` enumerates the same set.

| code | statuses | retry | origin | meaning |
|------|----------|-------|--------|---------|
| `ok` | `ok` | no | kernel | The read or validation completed and output is authoritative for this call. |
| `mock` | `ok` | no | contract | Output came from the deterministic seeded mock, not a live provider. |
| `reject` | `reject` | no | kernel | Generic rejection emitted when no more specific reason was supplied. |
| `missing_token` | `fail_closed`, `reject` | no | contract | A credential needed for the step is absent; the call fails closed without retry. |
| `denied_side_effect` | `fail_closed` | no | contract | A side-effecting operation (deploy, merge, push, write, live call) was requested and is always denied this wave. |
| `malformed_input` | `fail_closed`, `reject` | no | contract | Input failed shape or schema validation; output carries the validator errors when available. |
| `transport_forbidden` | `fail_closed` | no | contract | No transport was injected, so the client refused to reach the network. |
| `transport_error` | `fail_closed` | yes | kernel | The injected transport threw; nothing is known about remote state. |
| `http_401` | `reject` | no | kernel | Upstream answered 401 Unauthorized. |
| `http_403` | `fail_closed` | no | contract | Upstream answered 403 Forbidden; exactly one attempt is made and auth is not retried. |
| `http_404` | `reject` | no | kernel | Upstream answered 404 Not Found. |
| `http_409` | `reject` | no | kernel | Upstream answered 409 Conflict. |
| `http_422` | `reject` | no | kernel | Upstream answered 422 Unprocessable Entity. |
| `http_429` | `reject` | yes | kernel | Upstream rate-limited the call; honour Retry-After before any retry. |
| `http_unknown` | `reject` | no | kernel | Upstream returned no parseable status code. |
| `signature_invalid` | `fail_closed` | no | contract | Webhook signature is missing, malformed or does not match the HMAC-SHA256 of the canonical receipt. |
| `replay` | `fail_closed` | no | contract | Webhook nonce was already seen inside the verify window. |
| `timestamp_window` | `reject` | no | kernel | Webhook timestamp is outside the verify window (default 5 minutes). |
| `timeout` | `fail_closed` | yes | contract | The step exceeded its time budget. |
| `secret_in_prompt` | `fail_closed` | no | kernel | An OpenAI message contained a secret-shaped value; it was rejected and not echoed. |
| `schema_unknown` | `reject` | no | schema | The requested schema name or $id is not in the pinned registry. |
| `version_unpinned` | `reject` | no | schema | The artefact declares an apiVersion other than nx-integration/v1. |
| `hostile_input` | `fail_closed` | no | schema | Input carried prototype keys, lone surrogates, cycles, non-JSON values or exceeded resource limits. |

## Validator error codes (normative)

Machine codes carried by validator, reader, inspector, meta-checker and semantic-check errors. A test asserts
that this table lists exactly the codes in `src/error-codes.mjs`.

| code | meaning |
|------|---------|
| `type_mismatch` | Instance type is not one of the types the schema allows. |
| `const_mismatch` | Instance is not deep-equal to the `const` value. |
| `enum_mismatch` | Instance is not deep-equal to any `enum` member. |
| `false_schema` | The schema at this location is `false`; no instance is valid. |
| `required_missing` | A property listed in `required` is absent. |
| `additional_property` | Property is not allowed by `additionalProperties`. |
| `property_name_invalid` | Property name fails the `propertyNames` schema. |
| `object_too_few_properties` | Object has fewer properties than `minProperties`. |
| `object_too_many_properties` | Object has more properties than `maxProperties`. |
| `dependent_required` | A property required by `dependentRequired` is absent. |
| `string_too_short` | String has fewer code points than `minLength`. |
| `string_too_long` | String has more code points than `maxLength`. |
| `pattern_mismatch` | String does not match `pattern`. |
| `format_invalid` | String does not satisfy the declared `format`. |
| `format_unknown` | The declared `format` is not registered with the validator. |
| `number_too_small` | Number is below `minimum`. |
| `number_too_large` | Number is above `maximum`. |
| `number_exclusive_min` | Number is not strictly above `exclusiveMinimum`. |
| `number_exclusive_max` | Number is not strictly below `exclusiveMaximum`. |
| `multiple_of` | Number is not a multiple of `multipleOf`. |
| `array_too_short` | Array has fewer items than `minItems`. |
| `array_too_long` | Array has more items than `maxItems`. |
| `items_not_unique` | Array items are not unique although `uniqueItems` is true. |
| `contains_missing` | Fewer items than required match `contains`. |
| `contains_too_many` | More items than `maxContains` match `contains`. |
| `additional_item` | Item beyond `prefixItems` is rejected by `items: false`. |
| `all_of_failed` | At least one `allOf` branch failed. |
| `any_of_none` | No `anyOf` branch matched. |
| `one_of_none` | No `oneOf` branch matched. |
| `one_of_multiple` | More than one `oneOf` branch matched. |
| `not_failed` | Instance matched the `not` schema. |
| `if_then_failed` | Instance matched `if` but failed `then`. |
| `if_else_failed` | Instance failed `if` and failed `else`. |
| `ref_unresolved` | `$ref` target could not be resolved in the registry. |
| `ref_remote_denied` | `$ref` points to a remote document; network fetch is denied. |
| `ref_cycle` | `$ref` chain recursed without consuming instance depth. |
| `depth_exceeded` | Instance nesting exceeds the configured depth limit. |
| `budget_exceeded` | Validation step budget exhausted; result is fail-closed. |
| `node_limit_exceeded` | Instance has more nodes than the configured limit. |
| `string_limit_exceeded` | A string exceeds the configured byte limit. |
| `prototype_key` | Object carries a prototype-polluting key (`__proto__`, `constructor`, `prototype`). |
| `lone_surrogate` | String or key contains an unpaired UTF-16 surrogate. |
| `non_json_value` | Value is not representable in JSON (function, undefined, NaN, BigInt, symbol, class instance). |
| `cycle_detected` | Instance graph contains a reference cycle. |
| `json_syntax` | Raw text is not valid JSON. |
| `json_duplicate_key` | Object literal repeats a key; last-wins parsing would hide data. |
| `json_too_large` | Raw text exceeds the configured length limit. |
| `json_not_string` | Raw input is not a string. |
| `schema_invalid` | Schema document violates the supported Draft 2020-12 subset. |
| `schema_unknown_keyword` | Schema uses a keyword the validator does not implement. |
| `schema_bad_dialect` | Schema `$schema` is not Draft 2020-12. |
| `digest_mismatch` | Envelope or audit digest does not equal the sha256 of its canonical fields. |
| `chain_seq_gap` | Audit entry seq is not exactly one more than the previous entry. |
| `chain_prev_mismatch` | Audit entry prevDigest does not equal the previous entry digest. |
| `signature_missing` | Receipt carries no signature hex although one is required. |
| `signature_mismatch` | Receipt signature does not equal HMAC-SHA256 of its canonical unsigned fields. |
| `version_mismatch` | Artefact declares an apiVersion other than nx-integration/v1. |

## Tests

```
node --test tools/nx-bridge/schema/**/*.test.mjs
```

Suites: keywords, refs/anchors, formats, hostile input, golden fixtures (every schema, valid + invalid +
anchored sub-schemas), registry/meta-checker, `_common` compatibility (every kernel output validates),
semantic checks, migrate-report, public API (no `fetch`, no `process.env` token reads, side effects deny,
determinism, randomised never-throw), utilities, and catalogue drift. Tests use in-memory transports and
`env: {}`; the only secret is the test HMAC key in `fixtures/constants.mjs`, which is not a credential.

## Constraints honoured

No npm dependencies, no `package.json` or `.github/**` changes, no writes outside `tools/nx-bridge/schema/**`,
no network, no live tokens, no child processes, no `eval`. `operational` stays `false`.

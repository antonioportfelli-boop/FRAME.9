# nx-bridge orchestrator (BUILD-NX L02)

One fail-closed event bus for GitHub, Netlify deploy-preview and OpenAI completion receipts.

- API version: `nx-integration/v1` (frozen contract: `/workspace/command/build-nx/INTEGRATION-API.md`).
- `operational` is always `false`. Nothing here deploys, merges, pushes, publishes, enables an integration or calls a live model.
- No network. GitHub and Netlify are reached only through an **injected transport**. With no transport, reads fail closed with `transport_forbidden`. The OpenAI adapter is always the deterministic mock.
- No credentials. The orchestrator builds its clients with `env: {}` and never reads `process.env`. Tests inject fake values only to prove they are fingerprinted and never echoed.
- Deterministic. Ids, jitter, scheduling tie-breaks and timestamps come from the run `seed` and a logical clock. The same seed and the same inputs give byte-identical outcomes, audit entries and run digest.
- Never throws. Every public method returns a frozen object. Envelope-returning methods use the shared result envelope.

Runtime: Node 20+ ESM, no dependencies. Tests: `node --test`.

## Layout

```
tools/nx-bridge/orchestrator/
  index.mjs              public exports
  _common/               local copies of the BUILD-NX shared kernels (see "Kernel copies")
  src/
    orchestrator.mjs     createOrchestrator: ingest -> schedule -> route -> saga -> audit
    events.mjs           receipt -> OrchestratorEvent normalisation, priorities, idempotency keys
    priority-queue.mjs   stable binary heap + per-lane priority queue with capacity
    scheduler.mjs        deterministic strict / seeded-weighted scheduler with starvation guard
    budget.mjs           compute units, logical wall clock, max events, steps per event
    policy.mjs           capability policy table (read allowed, side effects always denied)
    saga.mjs             saga executor: per-step policy, budget, retry, compensation, finally
    workflows.mjs        built-in workflow definitions
    router.mjs           event type (+ predicate) -> workflow
    retry.mjs            backoff with seeded jitter; never retries 403 / denied_side_effect
    idempotency.mjs      claim / complete / release store with TTL on the logical clock
    dead-letter.mjs      dead-letter queue with requeue eligibility
    trace.mjs            in-memory redacted span tracer
    status-board.mjs     status board model + text / Markdown renderers
    replay.mjs           recorder, replay, run comparison
    catalog.mjs          repo / Netlify site / mock model catalog (survey fixtures)
    transports.mjs       scripted mock transports, network tripwire
    reasons.mjs          reason-code registry
    clock.mjs            logical clock
    rng.mjs              seeded PRNG and deterministic id factory
  fixtures/              deterministic receipts, scripted upstream responses, named scenarios
  test/                  node:test suites (unit, workflow scenarios, property, safety)
```

## Quick start

```js
import { createOrchestrator, createGithubTransport, createNetlifyTransport, renderText } from './index.mjs'

const orch = createOrchestrator({
  seed: 'run-2026-11-29',
  transports: {
    github: createGithubTransport({ 'GET /repos/antonioportfelli-boop/FRAME.9/pulls/50': { status: 200, body: { number: 50, base: { ref: 'Forge.-9' } } } }),
    netlify: createNetlifyTransport({}),
  },
})

orch.ingestReceipt(receipt)                 // an NxReceipt (INTEGRATION-API.md)
orch.ingestWebhook(rawBody, headers)        // HMAC-verified when webhookSecret is set
await orch.run()                            // drain the queue
console.log(renderText(orch.statusBoard()))
```

## Pipeline

1. **Ingest** (`ingestReceipt`, `ingestWebhook`)
   - Webhooks are verified with HMAC-SHA256 (`x-nx-signature`, optional `sha256=` prefix). The timestamp must fall inside a 5 minute window of the logical clock, and each nonce is accepted once.
   - The receipt is normalised (`events.mjs`): source/type consistency, ISO timestamp, a plain-object payload and an attribute extract per type. Anything secret-shaped anywhere in the receipt fails closed with `secret_in_payload`.
   - The idempotency key is claimed. Duplicates return `ok` / `duplicate` and are not enqueued.
   - The max-events and wall-clock budgets are checked.
   - The event is enqueued in its priority lane. A full lane fails closed with `queue_full`.
2. **Schedule** (`scheduler.mjs`)
   - Lanes are `critical`, `high`, `normal` and `low`.
   - `strict` mode always takes the highest ready lane.
   - `weighted` mode (the default) always takes `critical` first. The other lanes are picked by a seeded weighted draw (high 8, normal 4, low 1). A lane skipped `maxSkips` times in a row is forced next.
   - Each lane is FIFO by `notBeforeMs`, then by insertion order. When nothing is ready, the logical clock jumps to the next ready item.
3. **Route** (`router.mjs`): custom routes first, then the built-ins. No match means `unrouted`, which is audited but not dead-lettered.
4. **Saga** (`saga.mjs`), for each step:
   - `when`: if false, the step is skipped.
   - The policy decides on `capability`. A denial stops a mandatory step; an optional step is skipped.
   - The budget is charged, the logical clock advances by `durationMs`, and the handler runs. Throws are caught as `step_threw`.
   - Failures go to the retry policy, with backoff on the logical clock.
   - If a step fails, completed steps are compensated in reverse order. `finally` steps (the audit receipt) always run.
5. **Outcome**: `completed`, `denied`, `failed`, `compensated` or `unrouted`.
   - Anything other than `completed` or `unrouted` goes to the dead-letter queue.
   - The idempotency key is completed. It is released instead only when the dead letter is requeueable.

## Event types and default lanes

| type | lane | workflow |
|---|---|---|
| `nx.deny` | critical | `deny_notice` |
| `netlify.deploy` (production) | high | `production_deploy_denied` |
| `netlify.deploy` (context `deploy-preview`) | high | `deploy_preview_meta` |
| `github.pull_request` opened / reopened / synchronize / ready_for_review | high | `pr_opened_summary` |
| `github.pull_request` closed | high | `pr_closed_record` |
| `github.workflow_run` | high | `workflow_run_triage` |
| `github.push` | normal | `push_catalog_sync` |
| `netlify.deploy_preview` | normal | `deploy_preview_meta` |
| `openai.completion` | low | `completion_audit` |
| `nx.heartbeat` | low | `heartbeat` |

Any event whose payload carries `requestedSideEffect` or `requestedSideEffects` is escalated to `high`, unless it is already `critical`. Allowed effect names:

`deploy`, `publish`, `rollback`, `merge`, `push_main`, `force_push`, `create_release`, `set_env`, `delete_site`, `enable_integration`, `live_openai`, `github_write`

Unknown names are `malformed_input`. `priorityOverrides: { [type]: lane }` changes the default lane per type.

## Built-in workflows

Steps marked `?` are optional. `side_effect_gate` runs only when the event requests a side effect, and then always denies.

- `pr_opened_summary`: `side_effect_gate`, then `catalog_lookup`, `check_pr_base` (records whether the base is an allowed PR base, e.g. only `Forge.-9` for FRAME.9), `fetch_pull` (GET pulls/n), `fetch_files?` (GET pulls/n/files) and `mock_summary?` (deterministic ChatGPT mock; skipped for drafts; compensated on failure). Finally: `audit_receipt`.
- `pr_closed_record`: `side_effect_gate`, `catalog_lookup`, then `record_close`. It records `mergedUpstream` and always records `mergedByOrchestrator: false`. Finally: `audit_receipt`.
- `push_catalog_sync`: `side_effect_gate`, `catalog_lookup`, then `classify_ref` (flags `default_branch_push_observed` and `force_push_observed`) and `fetch_branch` (GET branches/x; checks that the head matches `after`). Finally: `audit_receipt`.
- `workflow_run_triage`: `side_effect_gate`, `catalog_lookup`, `fetch_run`, then `classify_run` (green / red / pending / neutral / cancelled / unknown) and `mock_summary?` (red runs only). Finally: `audit_receipt`.
- `deploy_preview_meta`: `side_effect_gate`, `site_lookup`, then `fetch_deploy` (Netlify `get-deploy-for-site`, metadata only) and `link_repo` (catalog repos linked to the site; SSO flag). Finally: `audit_receipt`.
- `production_deploy_denied`: `side_effect_gate`, `site_lookup`, then `request_deploy`. Its capability is `netlify.deploy`, so the policy always denies it. Finally: `audit_receipt` (kind `deny`).
- `completion_audit`: `side_effect_gate`, `model_check` (mock model ids only), then `verify_mock_source` for mock sources or `live_source_guard` (`openai.complete_live`, always denied) for live ones. Finally: `audit_receipt` (kind `mock`).
- `deny_notice`: `record_deny`. Each requested effect is evaluated and a `deny` audit entry is appended.
- `heartbeat`: `health_probe` (queue sizes, processed count, DLQ size, budget use, audit length).

Custom workflows (`opts.workflows`) and routes (`opts.routes`) run under the same policy table. A custom step that declares `github.merge` is still denied.

## Policy table

| capability | verdict | action | side effect |
|---|---|---|---|
| `audit.append` | allow | read | - |
| `catalog.read` | allow | read | - |
| `github.change_default_branch` | deny | deny | github_write |
| `github.create_release` | deny | deny | create_release |
| `github.force_push` | deny | deny | force_push |
| `github.merge` | deny | deny | merge |
| `github.push_main` | deny | deny | push_main |
| `github.read` | allow | read | - |
| `github.rerun_workflow` | deny | deny | github_write |
| `github.write` | deny | deny | github_write |
| `integration.enable` | deny | deny | enable_integration |
| `netlify.delete_site` | deny | deny | delete_site |
| `netlify.deploy` | deny | deny | deploy |
| `netlify.preview_meta` | allow | preview_meta | - |
| `netlify.publish` | deny | deny | publish |
| `netlify.read` | allow | read | - |
| `netlify.rollback` | deny | deny | rollback |
| `netlify.set_env` | deny | deny | set_env |
| `openai.complete_live` | deny | deny | live_openai |
| `openai.complete_mock` | allow | complete | - |
| `trace.record` | allow | read | - |

Rules:

- `humanApproved: true` never changes a verdict. A denied capability requested with approval is still denied, with `reason: denied_side_effect` and `detail: human_approval_insufficient`.
- `policyOverrides` can only tighten the table (`{ 'github.read': 'deny' }`). Any attempt to loosen it (`{ 'netlify.deploy': 'allow' }`) is ignored and reported in `snapshot().policy.escalationAttempts`.
- Unknown capabilities are denied with `policy_denied`.

## Retry policy

- Defaults: `maxAttempts` 3, `baseDelayMs` 200, `maxDelayMs` 5000, `factor` 2 and full jitter from the seeded RNG. `retryAfterMs` raises the delay, capped at `maxDelayMs`.
- Retryable reasons: `http_429`, `http_5xx`, `transport_error` and `timeout`, plus any extra code listed in `retryOn`.
- The following are never retried, even if listed in `retryOn`: `http_403`, `denied_side_effect`, `policy_denied`, `human_approval_insufficient`, `signature_invalid`, `replay`, `secret_in_payload` and `secret_in_prompt`.
- An HTTP 403 is attempted exactly once.
- When attempts run out, the outcome is `retries_exhausted`.

## Dead-letter queue

- Each entry carries `dlqSeq`, `eventId`, `type`, `idempotencyKey`, `workflow`, `step`, `reason`, `reasonClass`, `attempts[]` and `requeueable`.
- `requeueable` is true only for transient transport and budget reasons, never for `transport_forbidden`.
- `requeueDeadLetter(dlqSeq)` re-enqueues a requeueable entry. Otherwise it fails closed with the original reason, e.g. `http_403` or `denied_side_effect`.

## Idempotency

- The key is `idem_` followed by the first 40 hex characters of sha256 over the type, the scope (repo, site or source), the ref, the deployId and the payload digest.
- The receipt id, nonce, seed and requestId are deliberately excluded, so a redelivery with a new id is still a duplicate.
- States are `in_flight` and `done`. Done entries expire after `ttlMs` on the logical clock.

## Budgets

`budget: { computeUnits = 10000, wallClockMs = 60000, maxEvents = 1000, maxStepsPerEvent = 32 }`.

- Each step charges its `cost` (default 1) per attempt.
- The wall clock is the logical clock, measured from the start of the orchestrator.
- An exhausted dimension stays exhausted for the run and shows on the status board as `red`.

## Public API

`createOrchestrator(opts)` options:

| option | meaning |
|---|---|
| `seed` | determinism seed (default `nx-default-seed`) |
| `transports.{github,netlify}` | injected transports (`request(req) -> { status, headers, body }`) |
| `clients.{github,netlify,openai}` | pre-built clients (override transports) |
| `budget`, `retry`, `capacity`, `policyOverrides`, `priorityOverrides` | see above |
| `schedulerMode` (`weighted` or `strict`), `weights` | scheduler |
| `clock`, `startMs` | logical clock injection / epoch (default `2026-11-29T04:00:00.000Z`) |
| `auditSink` | `{ append(entry), list() }`; memory by default |
| `webhookSecret` | HMAC key for `ingestWebhook`; absent means fail closed with `missing_token` |
| `catalog` | `createCatalog({ repos, sites, models })` |
| `workflows`, `routes` | extra workflow definitions / routes |

Returned object methods:

| method | returns |
|---|---|
| `ingestReceipt(receipt, { notBeforeMs?, lane? })` | envelope; `output: { eventId, lane, depth, idempotencyKey, duplicate }` |
| `ingestWebhook(rawBody, headers, opts?)` | envelope (verification failure or the ingest result) |
| `run({ maxEvents? })` | envelope; `output: { processed, remaining, outcomes[], runDigest }`; refuses concurrent runs with `busy` |
| `step()` | envelope; processes one event |
| `requeueDeadLetter(dlqSeq, { notBeforeMs? })` | envelope |
| `requestSideEffect(name, { humanApproved?, requestId? })` | always `fail_closed`, `deny` (and audited) |
| `snapshot()` | frozen stats: queue, budget, scheduler, dlq, idempotency, policy, audit chain, trace, router, digest |
| `statusBoard({ recentLimit?, title? })` | status board model (see below) |
| `outcomes()`, `deadLetters()`, `auditEntries()`, `verifyAudit()` | records |
| `traces()`, `traceTree(eventId)`, `schedulerHistory()`, `ingestLog()`, `policyTable()` | diagnostics |
| `digest()` | sha256 over outcomes, the audit head and the trace digest |
| `clients`, `clock` | the injected or constructed clients and clock |

The envelope has the fields `operational: false`, `status` (`ok`, `reject` or `fail_closed`), `action` (`read`, `preview_meta`, `complete` or `deny`), `output`, `receipt`, `reason`, `repro: { seed, apiVersion }` and `digest`.

Outcome record fields: `eventId`, `type`, `lane`, `workflow`, `status`, `reason`, `failedStep`, `sagaDigest`, `steps[] { name, status, reason, attempts }`, `results { step: output }`, `startedMs`, `endedMs` and `forced`.

Other exports, for composing your own bus: `runSaga`, `validateWorkflow`, `createPolicy`, `createRetryPolicy`, `createScheduler`, `createPriorityQueue`, `createHeap`, `createBudget`, `createIdempotencyStore`, `createDeadLetterQueue`, `createTracer`, `renderTraceTree`, `createRouter`, `createCatalog`, `normalizeReceipt`, `buildStatusBoard`, `renderText`, `renderMarkdown`, `createRecorder`, `replay`, `compareRuns`, the scripted transports, `installNetworkTripwire`, `createRng` and `createIdFactory`.

## Status board

`statusBoard()` returns this model:

```
{ title, operational: false, apiVersion, seed, nowMs,
  health: { level: green|amber|red, reasons[] },
  totals, lanes, budget, workflows[{ workflow, completed, denied, failed, compensated, unrouted, total }],
  deadLetters: { size, byReason }, policy: { allow, deny, escalationAttempts }, audit: { length, chainOk },
  recent[{ eventId, type, lane, workflow, status, reason, durationMs }], digest }
```

Health levels:

- `red`: the audit chain is broken, a budget is exhausted, spans are left open, or an internal error occurred.
- `amber`: there are dead letters other than policy denials, e.g. a 403 or exhausted retries.
- `green`: anything else. Policy denials are expected and keep the board green.

The board carries ids, counts and reasons only, never payload bodies or summaries. `renderText(board)` gives a fixed-width table; `renderMarkdown(board)` gives Markdown tables.

## Replay

- `createRecorder(orch)` records each ingest input in order.
- `replay(log, opts)` feeds the log into a fresh orchestrator and runs it.
- `compareRuns(a, b)` returns `{ equal, firstDivergence }`.
- Feeding the same log into the same orchestrator again is refused: receipts dedupe as `duplicate` and webhooks fail closed as `replay`.

## Reason codes

| code | class | retryable | meaning |
|---|---|---|---|
| `ok` | ok | no | Step or event completed. |
| `mock` | ok | no | Completed by the deterministic mock (no live call). |
| `duplicate` | replay | no | Idempotency key already processed; result served from the store. |
| `denied_side_effect` | policy | no | A live side effect (deploy, merge, publish, write, enable) was requested and denied. |
| `policy_denied` | policy | no | The policy table has no allow rule for this capability. |
| `human_approval_insufficient` | policy | no | humanApproved=true was supplied for a capability that is denied regardless of approval. |
| `malformed_input` | input | no | Event or step input failed validation. |
| `unknown_event_type` | input | no | Event type is not in the frozen NX receipt type list. |
| `unknown_workflow` | input | no | A route referenced a workflow that is not registered. |
| `unrouted` | input | no | No route matched the event; it was recorded and dropped. |
| `catalog_miss` | input | no | Repo, site or model is not in the local catalog. |
| `mock_source_mismatch` | policy | no | A completion claimed to be mock but did not carry the mock markers. |
| `secret_in_payload` | input | no | Secret-shaped material was found in an inbound payload; the event was refused. |
| `secret_in_prompt` | input | no | Secret-shaped material was found in a prompt for the OpenAI adapter. |
| `signature_invalid` | auth | no | Webhook HMAC signature missing or wrong. |
| `missing_token` | auth | no | A credential was required but none was resolved; live path fails closed. |
| `timestamp_window` | auth | no | Webhook timestamp outside the verification window. |
| `http_401` | auth | no | Upstream returned 401. |
| `http_403` | auth | no | Upstream returned 403. One attempt only, never retried. |
| `http_404` | transport | no | Upstream returned 404. |
| `http_409` | transport | no | Upstream returned 409. |
| `http_422` | input | no | Upstream returned 422. |
| `http_429` | transport | yes | Upstream rate limited the call; eligible for bounded retry. |
| `http_500` | transport | yes | Upstream server error; eligible for bounded retry. |
| `http_502` | transport | yes | Upstream bad gateway; eligible for bounded retry. |
| `http_503` | transport | yes | Upstream unavailable; eligible for bounded retry. |
| `transport_error` | transport | yes | The injected transport threw; eligible for bounded retry. |
| `transport_forbidden` | transport | no | No transport was injected; the client refused to reach the network. |
| `timeout` | transport | yes | Step exceeded its logical time allowance. |
| `replay` | replay | no | Webhook nonce already seen. |
| `budget_compute` | budget | no | Compute-unit budget exhausted. |
| `budget_wall_clock` | budget | no | Logical wall-clock budget exhausted. |
| `budget_max_events` | budget | no | Max-events budget exhausted; further events are refused. |
| `queue_full` | budget | no | Priority lane is at capacity. |
| `retries_exhausted` | transport | no | Retryable failure persisted after the max attempts. |
| `compensated` | internal | no | Saga failed and compensations ran. |
| `step_threw` | internal | no | A step handler threw; caught and converted to a fail-closed result. |
| `busy` | internal | no | run() was called while a run was already in progress. |
| `internal_error` | internal | no | Unexpected orchestrator error; caught and converted. |

Unregistered `http_NNN` codes are derived at runtime: 5xx codes are retryable transport errors, and every other code is not retryable.

## Kernel copies (`_common/`)

These are copied from `/workspace/command/build-nx/shared/*.mjs` (frozen contract). The local changes, each marked by a comment at the top of the file, are:

- `github-client.mjs`, `netlify-client.mjs` and `openai-adapter.mjs`: `env` defaults to `{}` instead of `process.env`, so a client never reads ambient credentials unless a caller injects an env explicitly.
- `webhook-receipt.mjs`: `verifyWebhook` rebuilt the receipt with `payload` undefined, which dropped `payloadRedacted`. It now passes `payload: parsed.payloadRedacted`. The signature is unchanged.

`integration-api.mjs` and `audit-log.mjs` are verbatim.

## Tests

```
node --test tools/nx-bridge/orchestrator/test/*.test.mjs
```

The suites cover:

- every module as a unit;
- every fixture scenario in `fixtures/scenarios.mjs` end to end;
- property tests over seeded random event streams: conservation, determinism, strict and weighted ordering, denial, read-only transports, 403 no-retry, duplicate suppression, replay equality, audit tamper detection and budget bounds;
- safety checks: no `fetch`, `process.env`, `child_process`, `eval` or fs use in shipped modules; no imports outside this tree; no secret-shaped literals; a fetch tripwire during full runs; ambient env tokens ignored.

## Limits (honest scope)

- In-memory only. The audit sink is injectable, but no persistent sink ships here.
- No live integration is enabled or reachable. A live-credential path would be `EXTERNAL_CONNECTOR_BLOCKED` this wave.
- The ChatGPT summary is mock text (`mock:<model>:<digest>`), not a real summary.
- The catalog is the 2026-11-29 survey as fixtures. It is not synced from GitHub or Netlify.

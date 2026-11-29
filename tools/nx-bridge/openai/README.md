# nx-bridge / openai — ChatGPT / OpenAI-compatible adapter (BUILD-NX L05)

`apiVersion: nx-integration/v1` · `operational: false` · default route: **deterministic seeded mock**

This package gives FRAME.9 a complete OpenAI Chat Completions–compatible client
surface that can be developed and tested without an API key and without any
network access. A live path exists only as a *request descriptor*; dispatching
it is denied this wave.

> **Eesti keeles lühidalt:** see moodul jäljendab ChatGPT/OpenAI API-t
> deterministlikult. Võtit pole vaja, võrku ei kasutata. Päris API-kõne
> (`mode: 'live'`) on selles etapis alati keelatud (`denied_side_effect`).
> Saladusena näiv sisu (nt `sk-…`, `ghp_…`, `Bearer …`) lükatakse tagasi ja
> seda ei kuvata kunagi uuesti.

## Layout

| Path | Purpose |
|------|---------|
| `index.mjs` | Public entry point (re-exports below). |
| `src/adapter.mjs` | `createOpenaiAdapter()` facade: chat, stream, embeddings, models, tokens, conversations, ledger, audit, deny surface. |
| `src/mock-engine.mjs` | Deterministic `chat.completion` generator (English / Estonian prose, tool calls, `n`, `stop`, JSON mode). |
| `src/streaming.mjs` | `chat.completion.chunk` builder, sync/async iterators, SSE encode/parse, chunk assembler. |
| `src/embeddings.mjs` | Feature-hashed unit vectors, cosine similarity, ranking. |
| `src/tools.mjs` | Tool ranking/selection, schema-valid argument fabrication, tool-call validation. |
| `src/json-schema.mjs` | Zero-dependency JSON Schema subset for tool parameters. |
| `src/hygiene.mjs` | Role validation, size limits, tool / tool_choice / sampling checks, secret rejection. |
| `src/secrets.mjs` | Secret-shape scanner and redactor (kernel patterns plus extended shapes). |
| `src/tokenizer.mjs`, `src/budget.mjs` | Deterministic token estimator, budget enforcement, history fitting. |
| `src/models.mjs` | Model catalog (names, context windows, capabilities, mock cost units). |
| `src/request-builder.mjs` | HTTP descriptors for `https://api.openai.com/v1/*` and the dispatch policy. |
| `src/transport.mjs` | Injected-transport caller: timeout, bounded retry, 403 no-retry. |
| `src/response-parser.mjs` | Validation of transport responses (chat, embeddings, models, errors). |
| `src/conversation-store.mjs` | Conversation store over an injected sink (memory by default). |
| `src/transcript.mjs` | Redacted transcripts: text, Markdown, JSON Lines. |
| `src/usage-ledger.mjs` | Hash-chained usage ledger with totals by model / source / reason / kind. |
| `src/session-guard.mjs` | Optional per-adapter session token cap and requests-per-minute window. |
| `src/token-resolver.mjs` | **Only** module that reads the environment (`OPENAI_API_KEY`, by name). |
| `src/reason-codes.mjs` | Reason code registry and HTTP status mapping. |
| `src/language.mjs`, `src/prng.mjs` | Estonian/English detection; seeded xoshiro128** PRNG. |
| `_common/` | Verbatim copies of the frozen BUILD-NX kernels (`/workspace/command/build-nx/shared/*.mjs`). Not edited. |
| `fixtures/` | English and Estonian prompts, tool definitions, scripted transports, runtime-assembled secret *shapes*. |
| `test/` | `node --test` suites (unit, adapter, property, static no-network checks). |

## Quick start

```js
import { createOpenaiAdapter } from './tools/nx-bridge/openai/index.mjs'

const ai = createOpenaiAdapter({ seed: 'demo' })   // no key needed
const r = await ai.complete({
  model: 'gpt-4o-mini',
  messages: [{ role: 'user', content: 'Palun tee koosoleku kokkuvõte.' }],
  budget: { maxTokens: 120 },
})
// r.status === 'ok', r.reason === 'mock', r.output.source === 'mock'
// r.output.text is Estonian mock prose; identical for the same seed + messages.
```

## Result envelope

Every public method returns a **frozen** envelope and never throws:

| Field | Meaning |
|-------|---------|
| `operational` | Always `false` this wave. |
| `status` | `ok` \| `reject` \| `fail_closed`. Input problems, denials and transport failures are `fail_closed`; "not found" lookups are `reject`. |
| `action` | `complete` (chat/embeddings), `read` (catalog, estimate, store reads), `preview_meta` (request preview), `deny`. |
| `output` | Payload or `null` on failure. |
| `receipt` | `NxReceipt` (`openai.completion` for completions, `nx.deny` for denials) or `null`. Signed with HMAC-SHA256 only when `receiptSecret` is injected. |
| `reason` | Reason code (table below). |
| `repro` | `{ seed, apiVersion: 'nx-integration/v1' }`. |
| `digest` | `sha256(canonicalize({ requestId, action, seed, output, reason }))`. Same seed + same canonical input ⇒ same digest. |

## `createOpenaiAdapter(options)`

| Option | Default | Notes |
|--------|---------|-------|
| `env` | process environment | Only `OPENAI_API_KEY` is looked up, by the resolver. Tests always pass `{}` or a fixture. |
| `seed` | `''` | Base seed; a request-level `seed` overrides it. |
| `transport` | `null` | `{ request(descriptor) → Promise<{ status, headers, body }> }`. Used only when a request sets `mode: 'transport'`. Never defaulted to `fetch`. |
| `clock` | none | `() => epoch ms`. Without it mock `created` is `0` and receipt `ts` is the epoch, keeping output deterministic. |
| `limits` | `DEFAULT_LIMITS` | `maxMessages` 256, `maxMessageChars` 64000, `maxSystemPromptChars` 16000, `maxTools` 64, `maxToolNameLength` 64, `maxToolDescriptionChars` 2048. |
| `strictModels` | `false` | `true` rejects unknown model ids (`unknown_model`) instead of falling back to `gpt-4o-mini` / `text-embedding-3-small`. |
| `receiptSecret` | none | Test-injected HMAC key for receipts. Never logged. |
| `retry`, `sleep` | `{ maxRetries: 2, baseDelayMs: 250, maxDelayMs: 4000 }`, real timer | Transport retry policy; tests inject `sleep`. |
| `sessionLimits` | none | `{ maxSessionTokens?, maxRequestsPerMinute? }`. Over the token cap: `over_budget`; over the rate: `http_429` (local, no request made). State via `session.state()`. |
| `auditSink`, `ledgerSink`, `conversationSink`, `storeLimits` | memory | Injected persistence. Nothing is written to disk by this package. |

### Request modes

| `mode` | Behaviour |
|--------|-----------|
| `'mock'` (default) | Deterministic mock. `reason: 'mock'`, `output.source: 'mock'`. Works with or without a key. |
| `'transport'` | Builds the OpenAI request descriptor (Authorization header redacted to `Bearer [REDACTED]` / `[ABSENT]`) and passes it to the injected transport. Without a transport: `fail_closed` / `transport_forbidden`. |
| `'live'` | Always `fail_closed` / `denied_side_effect`, even with a key, a transport, or `humanApproved: true`. |

### Methods

- `complete(request)` / `chat.complete(request)` — Chat Completions. Request fields follow the public API
  (`model`, `messages`, `tools`, `tool_choice`, `temperature`, `top_p`, `n` ≤ 8, `stop` ≤ 4, `presence_penalty`,
  `frequency_penalty`, `response_format: { type: 'text' | 'json_object' }`) plus `seed`, `requestId`, `mode`, and
  `budget: { maxPromptTokens?, maxTokens? (default 256), maxTotalTokens? }`.
  Output: `{ source, model, modelFallback, id, created, text, toolCalls, finishReason, choices, usage, language, completionDigest }`.
- `chat.stream(request)` — same validation; output adds `chunks` (`chat.completion.chunk` objects, usage chunk last),
  `chunkCount`, and `sse` (Server-Sent Events text ending in `data: [DONE]`). `request.chunkRuns` sets chunk granularity.
  `chat.iterate(envelope, { signal })` returns a sync + async iterator; an injected `signal.aborted` ends it with
  `{ aborted: true, reason: 'stream_aborted' }`. Streamed text always equals the non-streamed text.
- `embeddings.create({ model, input, dimensions, seed, mode })` — unit vectors of `dimensions` (8 … model max).
- `models.list({ kind, mode })`, `models.get(id)`, `models.hasCapability(id, cap)`, `models.ids`.
- `tokens.estimate(request)` — prompt estimate and budget verdict without generating anything.
- `previewRequest('chat' | 'embeddings' | 'models', request)` — the descriptor a live call would send, with
  `liveDispatch: { allowed: false, reason: 'denied_side_effect' }`.
- `conversations.create({ system, meta, id })`, `.get(id)`, `.append(id, message|messages)`, `.list()`,
  `.fork(id, { upTo })`, `.remove(id)`, `conversations.complete(id, { user | messages, maxPromptTokens, ...chatFields })`,
  `conversations.transcript(id, { format: 'text' | 'markdown' | 'jsonl', maxChars })`.
- `session.state()` — `{ usedTokens, tokenCap, remainingTokens, requestsInWindow, rateCap, refused }`.
- `ledger.totals()`, `ledger.entries()`, `ledger.verify()`, `ledger.remaining(capTokens)`.
- `audit.list()`, `audit.verifyChain()`, `audit.length()` — kernel hash-chained audit log; payloads hold
  method, model, reason, usage and digests, never message text.
- Denied side effects (always `denied_side_effect`): `liveComplete`, `send`, `enable`, `deploy`, `publish`,
  `fineTune`, `uploadFile`, `createAssistant`, `createBatch`.

## Validation order (fail closed)

1. Request is an object → `malformed_input`
2. Model resolves (strict mode) → `unknown_model`
3. Messages: non-empty (`empty_messages`), count (`too_many_messages`), role (`unknown_role`), content shape and
   names (`malformed_input`), per-message size (`message_too_large`), combined system + developer size
   (`system_prompt_too_large`), tool messages carry `tool_call_id`
4. Tool pairing: each `tool` message answers an open call of the preceding assistant turn → `tool_call_mismatch`
5. Tools: function shape, unique names, description size (`invalid_tools`); parameters schema (`invalid_tool_schema`)
6. `tool_choice` → `invalid_tool_choice`; sampling parameters → `invalid_parameter`
7. Secret shapes in messages and tool definitions → `secret_in_prompt` (only kinds and JSON paths are reported)
8. Model capability (tools / streaming) → `model_capability`
9. Budget: `over_budget`, output above model maximum (`invalid_parameter`), model window (`context_overflow`)
10. Dispatch policy: `denied_side_effect` (live), `transport_forbidden` (no transport)
11. Session guard (when `sessionLimits` is set): `over_budget` (token cap), `http_429` (rate window)

## Secret handling

Detected shapes: OpenAI keys (`sk-…`, `sk-proj-…`), GitHub tokens (`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`,
`github_pat_`), Netlify (`nfp_`), `Bearer …`, AWS access key ids, Slack tokens, PEM private-key headers,
JWTs, Google API keys, Stripe keys, credentials in URLs, and `api_key=` / `password:` style assignments.
The frozen kernel pattern is applied as a final catch-all (it is deliberately conservative: any
`Bearer <word>` is treated as secret-shaped).

- Requests with a secret shape are rejected, never forwarded, never stored, never echoed.
- Transport responses are redacted before they leave the parser; tool arguments with secrets are rejected.
- Transcripts, audit entries, ledger entries and receipts carry redacted data only.
- The raw key is never placed in a request descriptor; the injected transport sees `Bearer [REDACTED]`.
- Test fixtures assemble secret *shapes* at runtime from filler characters, so no credential-looking literal
  is committed.

## Determinism

- Output depends only on: seed, resolved model, redacted canonical messages, tools, `tool_choice`,
  `budget.maxTokens`, `n`, `stop`, `response_format`, `temperature`. No `Math.random`, no wall clock
  (unless `clock` is injected), no network.
- Token counts are estimates from a fixed segmentation rule (≈4 ASCII characters per token, finer for
  diacritics/Cyrillic, 1 per CJK character, +4 per message, +3 reply primer, +8 per tool). They are stable,
  not BPE-exact.
- Mock cost units in the ledger are internal units, not OpenAI prices.

## Reason codes

| Code | Meaning |
|------|---------|
| `ok` | Call succeeded. |
| `mock` | Call succeeded using the deterministic seeded mock; no network was used. |
| `missing_token` | A live path was requested but no OPENAI_API_KEY is present. |
| `denied_side_effect` | The requested action is a side effect (live call, send, enable) and is always denied this wave. |
| `malformed_input` | The request is not a valid object or has the wrong shape. |
| `transport_forbidden` | A transport call was requested but no transport was injected; the adapter never falls back to fetch. |
| `http_403` | The injected transport answered 403. One attempt only; no retry. |
| `signature_invalid` | A receipt or webhook signature did not verify. |
| `replay` | A nonce was seen before. |
| `timeout` | The injected transport did not answer within timeoutMs. |
| `secret_in_prompt` | A message, tool definition or tool argument contains secret-shaped content. It is rejected and never echoed. |
| `unknown_role` | A message role is not one of system, developer, user, assistant, tool. |
| `empty_messages` | The messages array is missing or empty. |
| `system_prompt_too_large` | The combined system/developer prompt exceeds the configured limit. |
| `message_too_large` | A single message exceeds the configured per-message character limit. |
| `too_many_messages` | The request has more messages than the configured limit. |
| `over_budget` | Estimated prompt plus requested completion tokens exceed the request budget. |
| `context_overflow` | Estimated tokens exceed the model context window. |
| `unknown_model` | The model id is not in the catalog and strictModels is enabled. |
| `model_capability` | The model does not support the requested feature (tools, embeddings, streaming). |
| `invalid_tools` | The tools array is not an array of function tool objects. |
| `invalid_tool_schema` | A tool parameters schema is not a supported JSON Schema object. |
| `invalid_tool_choice` | tool_choice refers to an unknown tool or has an invalid shape. |
| `tool_call_mismatch` | A tool message does not answer a preceding assistant tool call. |
| `invalid_parameter` | A numeric or enumerated request parameter is out of range. |
| `transport_error` | The injected transport threw or returned a non-object. |
| `http_401` | The injected transport answered 401. |
| `http_404` | The injected transport answered 404. |
| `http_429` | The injected transport answered 429; Retry-After is reported when present. |
| `http_5xx` | The injected transport answered a 5xx status. |
| `http_unexpected` | The injected transport answered an unexpected status code. |
| `bad_response` | The transport answered 2xx but the body is not a valid OpenAI-shaped response. |
| `conversation_not_found` | The conversation id does not exist in the store. |
| `conversation_limit` | The conversation store reached its configured capacity. |
| `stream_aborted` | The stream consumer aborted via the injected AbortSignal. |

HTTP status mapping for injected transports: 2xx `ok`, 401 `http_401`, 403 `http_403` (one attempt, never
retried), 404 `http_404`, 408 `timeout`, 429 `http_429` (retried honouring `Retry-After` up to `maxDelayMs`),
5xx except 501 `http_5xx` (retried with 250/500/1000 ms backoff), anything else `http_unexpected`.

## Fixtures

- `fixtures/prompts.en.mjs` — English prompts (summary, plan, follow-up, developer role, text parts).
- `fixtures/prompts.et.mjs` — Estonian prompts (kokkuvõte, plaan, jätkuküsimus, tervitus).
- `fixtures/tools.fixtures.mjs` — `get_weather`, `list_meetings`, `create_task_preview` function tools.
- `fixtures/transport.fixtures.mjs` — scripted and hanging transports, canned chat/embedding bodies.
- `fixtures/secret-shapes.mjs` — runtime-assembled fake secret shapes and their expected kinds.

## Verify

```
node --test tools/nx-bridge/openai/**/*.test.mjs
node --test scripts/kratt-prime.test.mjs
git diff --check
```

## Out of scope this wave

Live OpenAI calls, key provisioning, file uploads, fine-tuning, assistants, batches, image/audio
endpoints, and any persistence other than injected sinks. Enabling a live path requires a separate,
explicit decision by the repository owner.

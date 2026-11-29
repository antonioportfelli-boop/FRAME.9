# tools/nx-bridge/webhook — webhook verifier and receipt factory

BUILD-NX lane L07. Verifies inbound webhooks from **GitHub**, **Netlify**,
the **OpenAI mock** and **nx** agents, rejects replays and tampering, and turns
each accepted delivery into a signed, frozen `NxReceipt` per
`INTEGRATION-API.md` (`nx-integration/v1`).

- `operational: false` — always. Nothing here deploys, merges, pushes,
  publishes or enables anything. Side-effect requests are denied.
- No network. No server is created or bound. The optional HTTP adapter is a
  request listener only.
- No implicit `process.env` reads. Secrets are passed in, or an `env` object is
  passed explicitly and resolved through the shared token resolver.
- Never throws to callers. Every call returns a frozen envelope.

## Layout

```
_common/            byte-identical copies of the shared BUILD-NX kernels
                    (integration-api, webhook-receipt, audit-log); hashes pinned in tests
src/
  index.mjs         public exports
  handler.mjs       createWebhookHandler() and the verification pipeline
  headers.mjs       header normalisation, provider header maps, source detection
  content-type.mjs  media-type parsing and per-source allow-lists
  body.mjs          byte cap, strict UTF-8, Content-Length check
  strict-json.mjs   RFC 8259 parser rejecting duplicate/prototype keys
  timestamp.mjs     timestamp parsing and window checks
  clock.mjs         injectable clocks
  nonce-store.mjs   in-memory nonce store (TTL, capacity, refuse-when-full)
  rate-limit.mjs    per-source token buckets
  secrets.mjs       secret table and safe description
  side-effects.mjs  side-effect classification; requestSideEffect() always denies
  receipt.mjs       receipt factory and verifyReceipt()
  audit.mjs         audit integration (hex digests only)
  http-adapter.mjs  optional Node request listener (never listens)
  mock-emitter.mjs  deterministic signer for valid and tampered deliveries
  verify/           github, netlify (JWS HS256), openai (Standard Webhooks), nx
  normalize/        github.push/pull_request/workflow_run, netlify.deploy(_preview),
                    openai.completion, nx.heartbeat/deny
fixtures/           payload builders (no secrets) and a test harness
test/               node:test suites
docs/               REASON-CODES.md, THREAT-MODEL.md
```

## Public API

```js
import { createWebhookHandler } from './src/index.mjs'

const handler = createWebhookHandler({
  secrets: { github, netlify, openai, nx }, // per-source verification secrets (>= 16 chars)
  receiptSecret,                            // signs receipts
  clock,                                    // { now(): epochMs } — defaults to Date.now
  seed: 'deploy-1',                         // receipt id derivation / envelope repro
  // optional
  env,                    // object holding NX_WEBHOOK_SECRET; never read implicitly
  nonceStore,             // createNonceStore({ capacity }) — share across instances
  rateLimiter,            // or rateLimits: { github: { capacity, refillPerSecond }, ... }
  maxBodyBytes,           // number, or { github: n, netlify: n, ... }; default 262144
  windowMs,               // past window, default 300000
  futureSkewMs,           // future skew, default 300000
  githubNonceTtlMs,       // GitHub delivery-id retention, default 86400000
  requireTimestamp,       // { github: true } to require a relay timestamp
  allowedMediaTypes,      // override per-source Content-Type allow-lists
  audit, auditSink,       // injected audit log or sink { append(entry), list() }
})

const result = handler.handle(rawBody, headers, { expectedSource: 'github' })
```

`rawBody`: string, `Buffer`, `Uint8Array` or `ArrayBuffer` — the exact bytes
received. `headers`: plain object, Node `rawHeaders` array, `[name, value]`
pairs, or a `Headers` instance. `expectedSource` (optional) pins the route.

Convenience: `handle(raw, headers, config)` keeps one handler per `config`
object; without a config it returns `fail_closed` / `missing_token`.

### Result envelope

```js
{
  operational: false,
  status: 'ok' | 'reject' | 'fail_closed',
  action: 'read' | 'preview_meta' | 'complete' | 'deny',
  output: { source, type, event, receiptId, fields } | { retryAfterMs } | null,
  receipt: NxReceipt | null,
  reason: '<code>',            // see docs/REASON-CODES.md
  repro: { seed, apiVersion: 'nx-integration/v1' },
  digest: '<sha256 hex>',      // canonicalize({ requestId, action, seed, output, reason })
}
```

### Receipt

```js
{
  id: 'nxr_<32 hex>', ts, source, type, action, status,
  repo, ref, siteId, deployId, previewUrl, requestId, seed,
  payloadRedacted: { event, fields, mirrors, ... },
  nonce: 'nxn_<32 hex>',
  signature: { alg: 'hmac-sha256', hex },
}
```

The signature covers `canonicalize({ id, ts, source, type, payloadRedacted,
nonce })` — the unsigned fields, never the signature itself. Verify with
`verifyReceipt(receipt, receiptSecret)`; receipts also verify with the shared
kernel's `verifyWebhook`. See THREAT-MODEL.md for the note on `nonce`.

### Other exports

`createNonceStore`, `createRateLimiter`, `createReceiptFactory`,
`verifyReceipt`, `createWebhookAudit`, `createHttpAdapter`,
`createMockEmitter`, `syntheticSecret`, `syntheticWhsec`, `requestSideEffect`,
`classifySideEffect`, `normalizeEvent`, `parseStrictJson`,
`normalizeHeaders`, `detectSource`, `checkContentType`, `readRawBody`,
`checkWindow`, clocks (`systemClock`, `fixedClock`, `manualClock`), and the
`REASONS` table.

## Provider header maps and signing recipes

| Source | Signature header | Other headers | Signed content | Nonce | Timestamp |
|---|---|---|---|---|---|
| GitHub | `X-Hub-Signature-256: sha256=<hex>` | `X-GitHub-Event`, `X-GitHub-Delivery`, `X-GitHub-Hook-ID` | raw body | delivery id | none (24 h nonce retention) |
| Netlify | `X-Webhook-Signature: <JWS HS256>` | `X-Netlify-Event` (optional) | JWS over `{ iss: 'netlify', sha256: hex(body) }` | `jws:sha256(token)` | `iat`, else payload `updated_at` |
| OpenAI (mock) | `webhook-signature: v1,<base64> …` | `webhook-id`, `webhook-timestamp` | `${id}.${timestamp}.${body}` | `webhook-id` | `webhook-timestamp` (unix s) |
| nx | `X-Nx-Signature: sha256=<hex>` | `X-Nx-Timestamp`, `X-Nx-Nonce`, `X-Nx-Event`, `X-Nx-Request-Id` | `nx-v1\n${ts}\n${nonce}\n${event}\n${body}` | `X-Nx-Nonce` | `X-Nx-Timestamp` (unix s or ISO) |

Content types: JSON for all sources; GitHub may also use
`application/x-www-form-urlencoded` with a single `payload` field. Charset, if
present, must be UTF-8.

## Event types

| Receipt type | From | Action |
|---|---|---|
| `github.push` | GitHub `push` | read |
| `github.pull_request` | GitHub `pull_request` | read |
| `github.workflow_run` | GitHub `workflow_run` | read |
| `netlify.deploy_preview` | Netlify deploy, `context: deploy-preview` | preview_meta |
| `netlify.deploy` | Netlify deploy, `production` / `branch-deploy` / `branch` / `dev` | preview_meta |
| `openai.completion` | OpenAI `response.completed/failed/cancelled/incomplete` | complete |
| `nx.heartbeat` | nx `heartbeat` | read |
| `nx.deny` | nx `deny`, or any delivery carrying a side-effect request | deny |

Normalisers copy an allow-list of fields only: no e-mails, avatars, API URLs,
PR bodies, commit bodies, build logs or generated text (OpenAI output is
recorded as length + sha256).

## HTTP adapter (optional)

```js
import { createHttpAdapter } from './src/http-adapter.mjs'
const listener = createHttpAdapter({ handler, maxBodyBytes: 1 << 20 })
// The deployer — not this package — decides whether to pass `listener` to a server.
```

Routes default to `/webhooks/{github,netlify,openai,nx}` and pin
`expectedSource`. Responses are `{ status, reason, receiptId }` with
`cache-control: no-store`; HTTP codes follow docs/REASON-CODES.md. Tests drive
the listener with in-memory request/response doubles; nothing binds a port.

## Testing

```
shopt -s globstar
node --test tools/nx-bridge/webhook/**/*.test.mjs
```

Secrets in tests are derived in-process (`syntheticSecret(label)` →
`test-only-<hex>`); fixtures contain none, and a static test checks for
credential-shaped strings, network modules, `process.env`, `eval` and
`listen(` in `src/` and `fixtures/`.

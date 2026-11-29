# nx-bridge integration telemetry

Redacted metrics, traces, and exporters for GitHub, Netlify, and OpenAI
integration calls. This package lives entirely under
`tools/nx-bridge/telemetry/**` and is part of BUILD-NX lane L08.

`apiVersion`: `nx-integration/v1`  
`operational`: always `false` this wave.

The pipeline never opens a socket, never binds a port, never reads
`process.env` for tokens, and never starts a child process. HTTP only
exists behind an injected transport supplied by the caller. Tests use
the deterministic mock transport in `fixtures/transport.mjs`.

## Public API

```js
import {
  createTelemetry,
  createClock,
  renderPrometheus,
  budgetBurn,
  rate403,
  mockRatio,
  exportLive,
} from './index.mjs'

const clock = createClock({ now: 0, step: 1 })
const tel = createTelemetry({ seed: 'demo-seed', clock })

tel.record({
  source: 'github',
  action: 'read',
  status: 'ok',
  reason: 'ok',
  repo: 'antonioportfelli-boop/FRAME.9',
  durationMs: 42,
  rateLimit: { remaining: 4992, limit: 5000 },
  queueDepth: 1,
})

const snap = tel.snapshot()
const text = tel.exportPrometheus()
tel.exportJsonl()          // writes canonical lines to the injected sink
tel.exportMemory()         // keeps a frozen copy in memory
tel.exportLive()           // always fail_closed / denied_side_effect
tel.slo({ windowMs: 3_600_000 })
tel.verifyExports()        // fail_closed if a secret shape survived
```

`createTelemetry(options)` accepts:

| option | meaning |
|--------|---------|
| `seed` | Deterministic identifier seed. Same seed + same calls => byte-identical snapshots, JSONL, and Prometheus text. |
| `clock` | Injected clock (`now`, `tick`, `iso`). Defaults to a tick clock starting at 0. |
| `maxSeriesPerMetric` | Cardinality ceiling (default 256). Overflow series collapse to `__overflow__`. |
| `buckets` | Histogram bucket edges in milliseconds. |
| `jsonlSink` | Object with `write(line)` or `append(line)`. Defaults to an in-memory sink. |
| `registry`, `tracer`, `memory`, `jsonl` | Optional pre-built instruments, used by tests. |

Every public function returns a frozen integration envelope
(`operational: false`, `status`, `action`, `output`, `receipt`, `reason`,
`repro`, `digest`) or, for pure helpers, a frozen plain object. Functions
do not throw to callers on bad input.

### Recording a call

`tel.record(input)` accepts:

- `source`: `github` | `netlify` | `openai` | `nx`
- `action`: `read` | `preview_meta` | `complete` | `deny`
- `status`: `ok` | `reject` | `fail_closed`
- `reason`: a code from the table below
- `mode` (optional): `mock` | `denied` | `fail_closed` | `injected`
- `repo`, `siteId`, `model`: free-form identifiers; they are mapped to a
  catalog label or `other` and are never used as raw metric labels
- `durationMs` or `startedAt` / `endedAt` (injected clock ticks)
- `rateLimit.remaining` / `limit` or public rate-limit headers
- `queueDepth`
- `headers`: accidental capture is safe; blocked headers are dropped
- `requestId`, `parent` (trace context), `spanName`

`tel.observe(envelope, extras)` records a frozen envelope produced by the
copied kernels in `_common/`.

### Exporters

- **In-memory** — `exportMemory()`. Holds frozen, sanitized snapshots and spans.
- **Canonical JSONL** — `exportJsonl()`. One `canonicalize(...)` object per
  line, written only to an injected sink. There is no filesystem path.
- **Prometheus-like text** — `exportPrometheus()` / `renderPrometheus(snapshot)`.
  Pure function. No `listen`, no `bind`, no HTTP server.
- **Live / OTLP / HTTP / gRPC / Zipkin / bindPrometheusPort** — always
  `fail_closed` with `reason: denied_side_effect` (documented also as
  `live_export_denied`). A successful live export is impossible this wave.

Every exporter runs a last-chance sanitizer. If a secret shape would leave
the process, the field is replaced with `[REDACTED]` and
`nx_bridge_sanitizer_hits_total` is the signal to inspect (the pipeline
also exposes `verifyExports()`).

### Metrics

| name | type | labels | meaning |
|------|------|--------|---------|
| `nx_bridge_calls_total` | counter | source, action, status, reason, mode, result_class, resource | Call count |
| `nx_bridge_call_duration_ms` | histogram | source, action, status | Latency in milliseconds |
| `nx_bridge_mock_total` | counter | source | Deterministic mock calls |
| `nx_bridge_denied_total` | counter | source, reason | Denied side effects / live paths |
| `nx_bridge_fail_closed_total` | counter | source, reason | Fail-closed results |
| `nx_bridge_http_403_total` | counter | source | HTTP 403 from an injected transport |
| `nx_bridge_ratelimit_remaining` | gauge | source | Last remaining tokens |
| `nx_bridge_ratelimit_limit` | gauge | source | Last ceiling |
| `nx_bridge_queue_depth` | gauge | source | Observed queue depth |
| `nx_bridge_cardinality_overflow_total` | counter | metric, label | Series collapsed by the guard |
| `nx_bridge_export_denied_total` | counter | reason | Live exporter attempts |
| `nx_bridge_sanitizer_hits_total` | counter | — | Export-time secret-shape hits |
| `nx_bridge_spans_total` | counter | source, status | Finished spans |
| `nx_bridge_span_duration_ms` | histogram | source, status | Span duration |
| `nx_bridge_errors_total` | counter | source, reason | Classified errors |

Allowed label keys: `source`, `action`, `status`, `reason`, `mode`,
`resource`, `result_class`, `model`, `le`, `quantile`, `metric`, `label`.
Unknown keys are dropped. Forbidden keys (`authorization`, `token`,
`apiKey`, `cookie`, ...) are dropped. Repo and site identifiers are mapped
through `RESOURCE_CATALOG` or become `other`. A per-metric series budget
(default 256) collapses further unique series to `__overflow__`.

### Traces

Each recorded call opens and closes a span with:

- 32-hex `traceId` and 16-hex `spanId`, derived from `seed` + a sequence
- `parentSpanId` when a parent context is supplied
- redacted attributes
- `attributeDigest`: sha256 of the canonical redacted attribute set
- `digest`: sha256 of the canonical span identity and attribute digest

### SLO helpers

Pure functions, also available on `tel.slo()`:

- `budgetBurn({ total, errors, sloTarget, windowMs, longWindowMs })`
  — error-budget burn rate (`error_rate / (1 - target)`).
- `rate403({ total, count403 })` — HTTP 403 rate.
- `mockRatio({ total, mock, denied, failClosed, injected })` — mock share.
- `availability({ total, successes, errors, sloTarget })`
- `latencySlo({ samples, histogram, thresholdMs, quantile })`
- `errorBudgetState(...)` — remaining allowed errors.

All of the above never throw and treat non-finite input as 0.

## Reason codes

| code | class | meaning |
|------|-------|---------|
| `ok` | success | The call completed and produced a usable, redacted payload. |
| `mock` | mock | Served by the deterministic mock; no live provider was contacted. |
| `missing_token` | fail_closed | A required token was not present on the injected env object. |
| `denied_side_effect` | denied | A live or mutating method was requested and is denied this wave. |
| `malformed_input` | client_error | The request was missing required fields or had an invalid shape. |
| `transport_forbidden` | fail_closed | No injected transport was supplied; the network is never a fallback. |
| `transport_error` | fail_closed | The injected transport threw or returned an unusable result. |
| `http_401` | client_error | Injected transport reported HTTP 401. |
| `http_403` | fail_closed | Injected transport reported HTTP 403. One attempt, then fail-closed, no retry. |
| `http_404` | client_error | Injected transport reported HTTP 404. |
| `http_409` | client_error | Injected transport reported HTTP 409. |
| `http_422` | client_error | Injected transport reported HTTP 422. |
| `http_429` | client_error | Injected transport reported HTTP 429. |
| `http_unknown` | client_error | Injected transport reported an HTTP status outside the typed map. |
| `signature_invalid` | fail_closed | Webhook HMAC comparison failed or the signature header was missing. |
| `replay` | fail_closed | A webhook nonce was seen again inside the verify window. |
| `timeout` | timeout | The injected clock or timeout budget elapsed before a result arrived. |
| `timestamp_window` | timeout | Webhook timestamp was outside the allowed skew window. |
| `secret_in_prompt` | fail_closed | A prompt or payload contained a secret-shaped value and was rejected. |
| `cardinality_overflow` | client_error | A series was collapsed because the metric exceeded its series budget. |
| `unknown_source` | client_error | The source label was not in the allow-list. |
| `unknown_action` | client_error | The action label was not in the allow-list. |
| `unknown_status` | client_error | The status label was not in the allow-list. |
| `live_export_denied` | denied | A live / OTLP / HTTP exporter was requested and denied. |
| `sink_error` | fail_closed | The injected export sink failed to accept a record. |
| `clock_error` | fail_closed | The injected clock returned a non-finite time. |
| `label_rejected` | client_error | A label key or value was dropped by the allow-list or length guard. |
| `sanitizer_hit` | fail_closed | A would-be export still contained a secret shape and was scrubbed. |
| `budget_exceeded` | fail_closed | A token or tick budget was exceeded in mock accounting. |

Unknown reasons are exported as the label value `other`.

## Token and header policy

- Env names only: `GITHUB_TOKEN` / `GH_TOKEN`, `NETLIFY_AUTH_TOKEN` /
  `NETLIFY_TOKEN`, `OPENAI_API_KEY`, optional `NX_WEBHOOK_SECRET`.
- The token resolver (copied kernel) may see a raw secret. Callers and
  logs receive `{ present, name, fingerprint }` only.
- Values matching `sk-`, `ghp_`, `gho_`, `github_pat_`, `nfp_`, `nf_`, or
  `Bearer ...` are replaced with `[REDACTED]`.
- Header allow-list is limited to public rate-limit and cache headers.
  `Authorization`, `Cookie`, `X-Api-Key`, and similar never appear in
  exported series, traces, JSONL, or Prometheus text.
- `tel.verifyExports()` and the unit tests assert this on dirty fixtures.

## Shared kernels

`_common/` is a lane-local copy of the frozen BUILD-NX kernels
(integration envelope, GitHub read client, Netlify metadata client,
OpenAI mock adapter, webhook receipts, hash-chained audit log). This
lane does not import another lane's path and does not modify
`package.json`, `.github/**`, `tools/kratt-prime/**`, or sibling
`tools/nx-bridge/*` packages.

## Tests

```
node --test tools/nx-bridge/telemetry/**/*.test.mjs
git diff --check
wc -l tools/nx-bridge/telemetry/**/*.{mjs,js,ts,md}
```

Side-effect APIs (`exportLive`, Netlify deploy, GitHub write, OpenAI
`mode: 'live'`) always deny. CI on `Forge.-9` may be red at `npm ci`
because of a pre-existing invalid root `package.json`; this lane does
not change that file.

# nx-bridge / openai — security model (normative)

This document states the guarantees the adapter makes in BUILD-NX (`nx-integration/v1`,
`operational: false`) and names the test that enforces each one. A change that weakens a
guarantee must change this file and its test in the same commit.

## Assets

| Asset | Where it may exist | Where it must never appear |
|-------|--------------------|-----------------------------|
| `OPENAI_API_KEY` value | process environment only | envelopes, receipts, audit log, usage ledger, transcripts, request descriptors, test fixtures, logs |
| Receipt HMAC key (`receiptSecret`) | adapter closure (test-injected) | any output |
| User prompt text | caller memory, conversation sink | audit log, usage ledger, receipts |
| Secret-shaped text inside prompts | nowhere downstream | stored conversations, forwarded requests, error details |

## Guarantees

| # | Guarantee | Enforced by |
|---|-----------|-------------|
| G1 | No module except `src/token-resolver.mjs` reads the environment; it returns presence, env name and a 12-hex fingerprint only. | `test/property.test.mjs` (static scan), `test/transport-request.test.mjs` (resolver) |
| G2 | No module imports `node:http`, `node:https`, `node:net`, `node:tls`, `node:dgram`, `node:child_process` or `node:worker_threads`, calls `fetch`, uses `eval`/`new Function`, or writes files. | `test/property.test.mjs` (static scan) |
| G3 | `fetch` is never invoked on any adapter path, including `mode: 'live'` and `mode: 'transport'` without a transport. | `test/property.test.mjs` (no network) |
| G4 | `mode: 'live'` and every named side-effect method return `fail_closed` / `denied_side_effect`, regardless of key presence, transport injection or approval flags, and the transport receives zero calls. | `test/adapter.test.mjs` |
| G5 | A missing, empty or whitespace key selects the mock; nothing throws. | `test/property.test.mjs` |
| G6 | Requests containing secret-shaped content are rejected before budget accounting, session admission, transport calls or storage; the rejection reports kinds and JSON paths only. | `test/hygiene.test.mjs`, `test/property.test.mjs`, `test/store-ledger.test.mjs` |
| G7 | The injected transport receives a descriptor whose Authorization header is exactly `Bearer [REDACTED]` or `[ABSENT]`; any other value is refused before the call. | `test/transport-request.test.mjs`, `test/adapter.test.mjs` |
| G8 | HTTP 403 from a transport is attempted once and never retried; the adapter fails closed with `http_403`. | `test/transport-request.test.mjs`, `test/adapter.test.mjs` |
| G9 | Transport response content is redacted before it is returned; tool calls in transport responses must name a declared tool and match its schema. | `test/transport-request.test.mjs`, `test/adapter.test.mjs` |
| G10 | Audit and usage ledgers are hash-chained; tampering is detected by `verifyChain()` / `verify()`. | `test/store-ledger.test.mjs`, `test/adapter.test.mjs` |
| G11 | The same seed and canonical input produce byte-identical output and digest. | `test/property.test.mjs`, `test/mock-engine.test.mjs` |
| G12 | Every public method returns a frozen envelope with `operational: false` for arbitrary junk input. | `test/property.test.mjs` (fuzz) |

## Non-goals this wave

- Authenticating a live OpenAI session or storing a key. A live path needs an explicit owner decision,
  a reviewed transport, and changes to G4 and G7.
- Detecting every possible credential format. The scanner is pattern-based; it errs towards rejecting
  (for example any `Bearer <word>`), and unknown formats may pass.
- Content moderation. The mock does not classify harmful content.

## Reporting

Security issues follow the repository `SECURITY.md`. Do not paste keys or tokens into issues, pull
requests or chat; describe the shape instead (for example "an `sk-proj-` key in a tool description").

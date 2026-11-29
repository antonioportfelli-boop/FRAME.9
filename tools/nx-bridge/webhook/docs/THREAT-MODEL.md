# nx-bridge webhook — threat model and design notes

Scope: inbound webhook deliveries from GitHub, Netlify, the OpenAI mock and
nx agents, verified in-process by `handle(raw, headers)`. Out of scope:
transport security (TLS termination), hosting, and any outbound call — this
package makes none.

## Assets

- Integrity of receipts: a receipt must only exist for a delivery that the
  configured provider secret signed, once, recently.
- Secrets: per-source verification secrets and the receipt-signing secret.
- The audit chain: one append-only, hash-chained entry per delivery.

## Adversaries and mitigations

| Threat | Mitigation | Test |
|---|---|---|
| Forged delivery (no key) | HMAC-SHA256 over raw bytes, constant-time compare | `verify-*.test.mjs` "wrong key" |
| Signature stripped | Source attributed via hint headers or route; missing signature is `signature_invalid` (fail_closed) | "strip" cases; `expectedSource` tests |
| Signature replaced with attacker's own | Only the configured secret verifies | "replace" cases |
| Downgrade to sha1 / `alg: none` / other JWS alg | sha256 required; HS256 only; `none` is `signature_downgrade` | GitHub/Netlify downgrade cases |
| Body swapped under a valid header | MAC (GitHub, OpenAI, nx) or JWS `sha256` claim (Netlify) binds the body | "body swap" cases; splicing test |
| Header swap to refresh timestamp / mint nonce / change event | nx and OpenAI bind timestamp, nonce (and nx event) into the MAC | nx/OpenAI header-binding cases |
| Replay | Nonce store keyed by sha256(source:nonce), TTL ≥ acceptance window | replay cases; replay storm |
| Replay after nonce expiry | TTL = `windowMs + futureSkewMs`; past that the timestamp window rejects | "replay after the window closes" |
| Replay via nonce-store eviction flood | Store refuses (`nonce_store_full`) instead of evicting live nonces | nonce store "full" tests |
| Clock-skew abuse | Separate past window and future skew; injected clock | `clock-timestamp.test.mjs` property test |
| JSON parser differential (duplicate keys) | Strict parser rejects duplicates at any depth, including escaped variants | `strict-json.test.mjs`, corpus |
| Prototype pollution | `__proto__`, `constructor`, `prototype` keys rejected; properties defined with `defineProperty` | prototype-key tests |
| Header smuggling (duplicate / CRLF) | Duplicate security headers fail closed; control characters rejected | `headers.test.mjs` |
| Resource exhaustion | Per-source token buckets, byte cap before decode, depth/node limits, adapter stream cap | rate/body/depth tests |
| Side-effect injection ("please deploy") | No code path acts on events; side-effect requests answered `denied_side_effect` with an `nx.deny` receipt, `humanApproved` ignored | side-effect tests |
| Secret leakage | Secrets never in envelopes, receipts, audit, stats; only 12-char fingerprints; audit stores sha256 hex of body/signature/nonce | receipt/audit leakage tests |
| Handler crash as a bypass | Single try/catch around the pipeline returns `internal_error` (fail_closed); audit sink errors are counted, not thrown | "never throws" tests |

## Provider-specific limits

- **GitHub sends no timestamp.** Replay protection relies on the
  `X-GitHub-Delivery` id retained for `githubNonceTtlMs` (default 24 h). A
  captured delivery replayed after that retention, to a fresh process, or
  across handler instances that do not share a nonce store, would verify.
  Mitigations: share one nonce store across instances, size the TTL to the
  deployment's tolerance, or put a relay in front that adds a timestamp and
  enable `requireTimestamp.github`.
- **Netlify** tokens carry no nonce. The nonce is `jws:sha256(token)`; Netlify
  redelivery of an identical token after success is answered `replay` (409),
  which is the correct de-duplication outcome. The timestamp comes from `iat`
  when present, otherwise from the payload's `updated_at`.
- **OpenAI** follows the Standard Webhooks scheme and is exercised only
  against the deterministic mock this wave; no live endpoint is contacted.

## Determinism

Receipt ids and nonces are `sha256` derivations of `(seed, source, delivery
nonce)`; timestamps come from the injected clock. Given the same seed, clock
and inputs, envelopes are byte-identical (`handler.test.mjs` "determinism").

## Contract deviation (documented)

`INTEGRATION-API.md` describes the receipt signature as covering
`{ id, ts, source, type, payloadRedacted }`. The frozen shared kernel
(`_common/webhook-receipt.mjs`) also includes `nonce`. This package follows
the kernel so that receipts verify with the kernel's `verifyWebhook`
(tested), and because signing the nonce prevents re-issuing a receipt under a
fresh nonce. Unsigned top-level mirrors (`repo`, `ref`, `siteId`, `deployId`,
`previewUrl`, `action`, `status`, `requestId`, `seed`) are duplicated inside
`payloadRedacted.mirrors`, and `verifyReceipt` rejects any disagreement.

# nx-bridge webhook — reason codes

Every call to `handle(raw, headers)` returns exactly one `reason`. The table is
generated from the same data as `src/reasons.mjs` (`REASONS`); a test
(`test/side-effects-reasons.test.mjs`) fails if a code is added there without
being documented here.

`status` is fixed per reason. `fail_closed` means "treat as hostile or
unverifiable"; `reject` means "well-formed refusal by policy". Only `ok`
carries `status: 'ok'`. HTTP is what the optional adapter answers.

| reason | status | HTTP | meaning | typical cause |
|---|---|---|---|---|
| `ok` | ok | 200 | Delivery verified, normalised and receipted. | — |
| `malformed_input` | fail_closed | 400 | Raw body or headers not of an accepted shape. | body is a number/object; headers are a string; Content-Length mismatch; GitHub/nx event header missing |
| `missing_token` | fail_closed | 503 | No verification secret (or receipt secret) configured for the source. | `secrets.<source>` absent or shorter than 16 chars; `receiptSecret` absent; malformed `whsec_` secret |
| `signature_invalid` | fail_closed | 401 | Signature header missing, malformed, or not matching the raw body. | stripped header, attacker key, body edited, header value replaced, JWS segment damaged, wrong `iss`, body hash mismatch |
| `signature_downgrade` | fail_closed | 401 | Only a weaker scheme was offered. | GitHub `X-Hub-Signature` (sha1) without `X-Hub-Signature-256`; Netlify JWS `alg: none` |
| `header_duplicate` | fail_closed | 400 | A security header appeared more than once. | `X-Hub-Signature-256` and `x-hub-signature-256` both set; array-valued `x-nx-nonce` |
| `header_invalid` | reject | 400 | Header too long, too many headers, illegal name, or control characters. | CR/LF injection in a value; >8 KiB value; >256 headers |
| `unknown_source` | reject | 400 | No provider header family could be identified. | plain POST without any provider headers |
| `ambiguous_source` | fail_closed | 400 | Signature (or hint) headers of more than one provider. | GitHub and nx signature headers together |
| `source_mismatch` | fail_closed | 400 | Headers identify a different provider than the route expects. | nx delivery posted to `/webhooks/github` |
| `rate_limited` | reject | 429 | Per-source token bucket empty. `output.retryAfterMs` is set. | burst above `rateLimits.<source>.capacity` |
| `body_too_large` | reject | 413 | Raw body over the per-source byte cap. | `maxBodyBytes` exceeded (default 256 KiB) |
| `body_empty` | reject | 400 | Raw body was empty. | zero-length POST |
| `invalid_utf8` | reject | 400 | Body not well-formed UTF-8, starts with a BOM, or string body has lone surrogates. | latin-1 encoded sender; truncated multibyte sequence |
| `unsupported_media_type` | reject | 415 | Content-Type missing, not allowed for the source, or charset not UTF-8. | `text/plain`; form encoding to a non-GitHub source; `charset=utf-16` |
| `json_invalid` | reject | 400 | Body is not strict RFC 8259 JSON. | trailing comma, comments, NaN, two documents, lone `\ud800` escape |
| `duplicate_key` | fail_closed | 400 | A JSON object (or GitHub form body / JWS segment) repeats a key. | `{"ref":"a","ref":"b"}` — parser-differential confusion |
| `prototype_key` | fail_closed | 400 | JSON uses `__proto__`, `constructor` or `prototype` as a key. | prototype-pollution shaped payload |
| `json_too_deep` | reject | 400 | Nesting depth > 64 or more than 200 000 values. | deeply nested arrays |
| `number_unsafe` | reject | 400 | Integer outside ±(2^53−1) or non-finite number. | `9007199254740993`, `1e400` |
| `timestamp_missing` | reject | 400 | The source requires a timestamp and none (or an unparseable one) was supplied. | nx/OpenAI timestamp header missing; Netlify token without `iat` and payload without `updated_at` |
| `timestamp_window` | reject | 400 | Timestamp older than `windowMs` or further ahead than `futureSkewMs`; or Netlify `exp` passed. | captured delivery replayed later; sender clock skew |
| `replay` | fail_closed | 409 | Nonce / delivery id already seen inside its retention period. | same delivery posted twice |
| `nonce_missing` | fail_closed | 400 | The source requires a nonce and none (or a malformed one) was supplied. | missing `X-GitHub-Delivery`, `webhook-id`, `X-Nx-Nonce` |
| `nonce_store_full` | fail_closed | 503 | Nonce store at capacity with no expired entries. | flood of distinct valid deliveries; store sized too small |
| `unsupported_event` | reject | 422 | Verified delivery whose event is outside the receipt type list. | GitHub `ping`/`issues`; OpenAI `batch.completed`; unknown nx event |
| `schema_invalid` | reject | 422 | Verified payload lacks fields its normaliser requires. | push without `after`; Netlify deploy with unknown `context`; event header swapped |
| `denied_side_effect` | reject | 403 | Delivery asked for a side effect. Receipt type `nx.deny`. | nx deny event; any payload with `requestedAction`, `command`, `sideEffect` naming a denied effect, or `operational: true` |
| `internal_error` | fail_closed | 500 | Unexpected exception inside the handler; nothing accepted. | injected store/limiter threw; clock returned NaN |

## Order of evaluation

Checks run in this order, so a delivery reports the first failure it hits:

1. clock → 2. header shape → 3. duplicated security headers → 4. source
detection / route → 5. rate limit → 6. Content-Type → 7. body cap and UTF-8 →
8. Content-Length → 9. secret presence → 10. provider signature → 11. strict
JSON → 12. timestamp window → 13. nonce replay → 14. normalisation →
15. side-effect guard → 16. receipt.

Consequences worth knowing:

- Rate limiting runs **before** HMAC work, so a forged flood is cheap to refuse.
- The signature is checked over **raw bytes before parsing**, so JSON
  re-serialisation or whitespace changes always fail.
- A nonce is recorded only after signature **and** window pass, so forged or
  stale deliveries cannot burn a legitimate nonce.
- A verified delivery with an unsupported event still consumes its nonce.

## Mapping to the shared contract

`INTEGRATION-API.md` lists `missing_token`, `denied_side_effect`,
`malformed_input`, `transport_forbidden`, `http_403`, `signature_invalid`,
`replay`, `timeout`, `mock`. The webhook verifier makes no outbound calls, so
`transport_forbidden`, `http_403`, `timeout` and `mock` never occur here. The
additional codes above refine `malformed_input` and `signature_invalid` so an
operator can tell an attack from a misconfiguration without reading logs.
